// Durable pause-voice delivery protocol. Each file represents one crash point:
// before publication, after say.txt publication, after mixer queue acceptance,
// and after the first spoken sample. The strongest observed phase always wins.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { removeTempDir } from './test-utils/temp-dir.js';

const stateRoot = mkdtempSync(join(tmpdir(), 'subwave-pause-delivery-'));
process.env.STATE_DIR = stateRoot;

const { config } = await import('../src/config.js');
const {
  inspectPauseVoiceDelivery,
  parsePauseVoiceAccepted,
  pauseExchangeOwnedThrough,
  pauseHandoffPending,
  pauseLineDeliveryIds,
  pauseLineStartedAt,
  parsePauseVoiceStarted,
} = await import('../src/broadcast/queue/pause-voice-delivery.js');
const { voiceUri } = await import('../src/broadcast/queue/voice-io.js');

const deliveryId = '0123456789abcdef';
const wav = join(stateRoot, 'voice.wav');

function clearProtocolFiles() {
  for (const path of [
    config.liquidsoap.sayFile,
    config.liquidsoap.voicePlayingFile,
    config.liquidsoap.pauseVoiceAcceptedFile,
    config.liquidsoap.pauseVoiceStartedFile,
  ]) rmSync(path, { force: true });
}

test('the durable phases distinguish every controller crash boundary', () => {
  clearProtocolFiles();
  assert.deepEqual(inspectPauseVoiceDelivery(deliveryId), { phase: 'unpublished' });

  writeFileSync(config.liquidsoap.sayFile, voiceUri(wav, 0, deliveryId, deliveryId));
  assert.deepEqual(inspectPauseVoiceDelivery(deliveryId), { phase: 'published' });

  rmSync(config.liquidsoap.sayFile);
  writeFileSync(config.liquidsoap.pauseVoiceAcceptedFile, JSON.stringify({
    deliveryId, acceptedAt: 1_770_000_001.25,
  }));
  assert.deepEqual(inspectPauseVoiceDelivery(deliveryId), {
    phase: 'accepted', acceptedAt: 1_770_000_001_250,
  });

  writeFileSync(config.liquidsoap.pauseVoiceStartedFile, JSON.stringify({
    deliveryId, startedAt: 1_770_000_002.5,
  }));
  assert.deepEqual(inspectPauseVoiceDelivery(deliveryId), {
    phase: 'started', startedAt: 1_770_000_002_500,
  });
});

test('the generic voice marker is the older-mixer start acknowledgement', () => {
  clearProtocolFiles();
  writeFileSync(config.liquidsoap.voicePlayingFile, JSON.stringify({
    voiceId: deliveryId, channel: 'say', filename: wav, startedAt: 1_770_000_003,
  }));
  assert.deepEqual(inspectPauseVoiceDelivery(deliveryId), {
    phase: 'started', startedAt: 1_770_000_003_000,
  });
});

test('marker parsers fail closed on a missing delivery or unusable clock', () => {
  assert.equal(parsePauseVoiceAccepted('{bad'), null);
  assert.equal(parsePauseVoiceAccepted(JSON.stringify({ deliveryId: '', acceptedAt: 1 })), null);
  assert.equal(parsePauseVoiceStarted(JSON.stringify({ deliveryId, startedAt: 0 })), null);
});

// #2435: an exchange's lines share the four files, which each hold only the
// latest id. Order is what makes a line's phase readable after a later line
// overwrote it.
test('an exchange line keeps the bare pause id first and suffixes the rest', () => {
  assert.deepEqual(pauseLineDeliveryIds(deliveryId, 3), [deliveryId, `${deliveryId}-1`, `${deliveryId}-2`]);
  assert.deepEqual(pauseLineDeliveryIds(deliveryId, 1), [deliveryId], 'a one-line break publishes what it always did');
});

test('a later line\'s trace proves the mixer owns every line before it', () => {
  const ids = pauseLineDeliveryIds(deliveryId, 3);
  clearProtocolFiles();
  assert.equal(pauseExchangeOwnedThrough(ids), -1);
  assert.equal(pauseHandoffPending(ids), false);

  writeFileSync(config.liquidsoap.sayFile, voiceUri(wav, 0, ids[0], ids[0]));
  assert.equal(pauseExchangeOwnedThrough(ids), 0, 'published');
  assert.equal(pauseHandoffPending(ids), true);

  rmSync(config.liquidsoap.sayFile);
  writeFileSync(config.liquidsoap.pauseVoiceStartedFile, JSON.stringify({ deliveryId: ids[0], startedAt: 1_770_000_001 }));
  writeFileSync(config.liquidsoap.pauseVoiceAcceptedFile, JSON.stringify({ deliveryId: ids[1], acceptedAt: 1_770_000_002 }));
  assert.equal(pauseExchangeOwnedThrough(ids), 1, 'line 2 accepted: lines 1 and 2 are the mixer\'s');
  assert.equal(pauseLineStartedAt(ids, 0), 1_770_000_001_000);
  assert.equal(pauseLineStartedAt(ids, 1), null, 'accepted is not started');

  writeFileSync(config.liquidsoap.pauseVoiceStartedFile, JSON.stringify({ deliveryId: ids[2], startedAt: 1_770_000_009 }));
  assert.equal(pauseExchangeOwnedThrough(ids), 2);
  assert.equal(pauseLineStartedAt(ids, 1), 1_770_000_009_000,
    'an overwritten start is proven by the later line, bounded by its stamp');
  assert.equal(pauseLineStartedAt(ids, 0), 1_770_000_009_000);
});

test.after(() => removeTempDir(stateRoot));
