// Alexa is handed only a stream mount the mixer runs. A hosted station's
// bitrate ceiling (SUBWAVE_MAX_BITRATE, setup/hosted.ts) switches the Opus or
// AAC mount off when none of its bitrates fits under it, whatever the saved
// flags say, so Alexa's checks read the saved flags through it
// (advertisedMounts), as /now-playing, the tune-in files and the Connect page
// do. A saved Opus or AAC choice the ceiling switched off reads as MP3 from
// the load on, so an unrelated save still passes the save-time check, and
// choosing that mount again is refused. Self-hosted, the answers are the saved
// flags' own, as before.
//
// A backup restore is the one save that lets such a mount fall back: a backup
// whose Alexa mount its saved flags turn on but the ceiling switches off is
// restored whole, with Alexa on MP3 and a line in the reply's `skipped` saying
// so, rather than refused. It is judged against the stream the restore leaves,
// so a backup with no stream or no alexa block is judged too. A mount the saved
// flags leave off is refused as before, hosted or not.
//
// Run: `npm test -- alexa-hosted-mounts`.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTempDir } from './test-utils/temp-dir.js';
import { listen as listenHttp } from './test-utils/http.js';

process.env.STATE_DIR = createTempDir(join(tmpdir(), 'subwave-alexa-hosted-'));
process.env.SITE_URL = 'https://radio.example';
delete process.env.SUBWAVE_HOSTED;
delete process.env.SUBWAVE_MAX_BITRATE;
// requireAdmin is a no-op with these unset, so the Alexa router mounts bare.
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASS;

const express = (await import('express')).default;
const settings = await import('../src/settings.js');
const { setCache } = await import('../src/settings/store.js');
const { alexaStreamOptions, effectiveAlexaStreamMount, isAlexaStreamMountEnabled } = await import('../src/alexa/stream.js');
const { router } = await import('../src/routes/alexa.js');
const { router: backup } = await import('../src/routes/backup.js');
const AdmZip = (await import('adm-zip')).default;
const { BACKUP_FORMAT, BACKUP_VERSION } = await import('../src/backup/zip.js');

const app = express();
app.use(router);
app.use(backup);
const { server, url: base } = await listenHttp(app);
after(() => server.close());

const MOUNTS = ['/stream.mp3', '/stream.opus', '/stream.aac'] as const;
const SKILL_ID = 'amzn1.ask.skill.00000000-0000-4000-8000-000000000000';
// Saved before any ceiling: both optional mounts on, at bitrates a low ceiling cuts.
const STREAM = { bitrate: 128, opusEnabled: true, opusBitrate: 128, aacEnabled: true, aacBitrate: 256 };

async function withCeiling<T>(kbps: string | null, fn: () => Promise<T> | T): Promise<T> {
  process.env.SUBWAVE_HOSTED = '1';
  if (kbps === null) delete process.env.SUBWAVE_MAX_BITRATE;
  else process.env.SUBWAVE_MAX_BITRATE = kbps;
  try {
    return await fn();
  } finally {
    delete process.env.SUBWAVE_HOSTED;
    delete process.env.SUBWAVE_MAX_BITRATE;
  }
}

test('self-hosted, or hosted with no ceiling, every answer is the saved flags\' own', async () => {
  const streams: unknown[] = [
    undefined, null, {}, 'stream', [],
    { opusEnabled: true }, { aacEnabled: true }, { opusEnabled: 'true', aacEnabled: 1 },
    { opusEnabled: false, aacEnabled: false }, STREAM,
  ];
  // The rule before the ceiling was read: MP3 always, else the flag itself.
  const saved = (mount: string, stream: unknown) => {
    const flags = stream as { opusEnabled?: unknown; aacEnabled?: unknown } | null | undefined;
    return mount === '/stream.mp3' || (mount === '/stream.opus' ? flags?.opusEnabled === true : flags?.aacEnabled === true);
  };
  const check = () => {
    for (const stream of streams) {
      for (const mount of MOUNTS) {
        assert.equal(isAlexaStreamMountEnabled(mount, stream as never), saved(mount, stream), `${mount} over ${JSON.stringify(stream)}`);
      }
    }
  };
  check();
  await withCeiling(null, check);
});

test('under a ceiling, a mount it switched off is not offered and reads as MP3', async () => {
  await withCeiling('96', () => {
    // Opus fits at 96; no AAC bitrate does.
    assert.equal(effectiveAlexaStreamMount('/stream.opus', STREAM), '/stream.opus');
    assert.equal(effectiveAlexaStreamMount('/stream.aac', STREAM), '/stream.mp3');
    assert.deepEqual(alexaStreamOptions(STREAM).map(o => [o.mount, o.enabled]),
      [['/stream.mp3', true], ['/stream.opus', true], ['/stream.aac', false]]);
  });
  await withCeiling('64', () => {
    assert.equal(effectiveAlexaStreamMount('/stream.opus', STREAM), '/stream.mp3');
    assert.deepEqual(alexaStreamOptions(STREAM).map(o => [o.mount, o.enabled]),
      [['/stream.mp3', true], ['/stream.opus', false], ['/stream.aac', false]]);
  });
});

test('a saved AAC choice the ceiling switched off loads as MP3; an unrelated save passes and choosing AAC again is refused', async () => {
  await settings.load();
  await settings.update({ stream: STREAM, alexa: { enabled: true, skillId: SKILL_ID, streamMount: '/stream.aac' } });
  assert.equal(settings.get().alexa.streamMount, '/stream.aac', 'saved self-hosted, where the mixer runs it');

  await withCeiling('96', async () => {
    setCache(null);
    await settings.load();
    assert.equal(settings.get().alexa.streamMount, '/stream.mp3');

    const connection = await (await fetch(`${base}/alexa/connection`)).json() as {
      streamMount: string; streamUrl: string; streamOptions: Array<{ mount: string; enabled: boolean }>;
    };
    assert.equal(connection.streamMount, '/stream.mp3');
    assert.equal(connection.streamUrl, 'https://radio.example/stream.mp3');
    assert.equal(connection.streamOptions.find(o => o.mount === '/stream.aac')?.enabled, false);

    await settings.update({ station: 'Renamed under the ceiling' });
    assert.equal(settings.get().station, 'Renamed under the ceiling');
    await assert.rejects(
      () => settings.update({ alexa: { streamMount: '/stream.aac' } }),
      /enable the selected Alexa stream mount before using it/,
    );
    // Opus still fits under this ceiling, so it can be chosen.
    await settings.update({ alexa: { streamMount: '/stream.opus' } });
    assert.equal(settings.get().alexa.streamMount, '/stream.opus');
  });
});

// Self-hosted, Alexa on AAC, where the mixer runs it: the station a restore lands on.
async function stationOnAac() {
  setCache(null);
  await settings.load();
  await settings.update({
    station: 'Before the restore',
    stream: STREAM,
    alexa: { enabled: true, skillId: SKILL_ID, streamMount: '/stream.aac' },
  });
}

function backupOf(settingsJson: Record<string, unknown>): Uint8Array {
  const zip = new AdmZip();
  zip.addFile('manifest.json', Buffer.from(JSON.stringify({ format: BACKUP_FORMAT, version: BACKUP_VERSION })));
  zip.addFile('settings.json', Buffer.from(JSON.stringify(settingsJson)));
  return new Uint8Array(zip.toBuffer());
}

async function restore(settingsJson: Record<string, unknown>) {
  const res = await fetch(`${base}/backup/import`, { method: 'POST', body: backupOf(settingsJson) });
  return { status: res.status, body: await res.json() as { error?: string; restored?: string[]; skipped?: string[] } };
}

const savedAlexaMount = () =>
  JSON.parse(readFileSync(join(process.env.STATE_DIR!, 'settings.json'), 'utf8')).alexa.streamMount;
const alexaLines = (skipped: string[] = []) => skipped.filter(line => /alexa/i.test(line));

test('a restore whose Alexa mount the ceiling switches off restores everything else, with Alexa on MP3', async () => {
  await stationOnAac();
  await withCeiling('96', async () => {
    const { status, body } = await restore({
      station: 'From the backup',
      stream: STREAM,
      alexa: { enabled: true, skillId: SKILL_ID, streamMount: '/stream.aac' },
    });
    assert.equal(status, 200, JSON.stringify(body));
    assert.ok(body.restored?.includes('settings.json'), JSON.stringify(body));
    const lines = alexaLines(body.skipped);
    assert.equal(lines.length, 1, JSON.stringify(body.skipped));
    assert.match(lines[0], /\/stream\.aac.*ceiling.*\/stream\.mp3/);
    assert.equal(settings.get().station, 'From the backup');
    assert.equal(settings.get().alexa.enabled, true);
    assert.equal(settings.get().alexa.streamMount, '/stream.mp3');
    assert.equal(savedAlexaMount(), '/stream.mp3', 'the real apply saved what the dry run passed');
    assert.equal(settings.get().stream.aacEnabled, true, 'the saved flags are restored as they were');
    // Only a restore falls back: picking the mount in the admin is still refused.
    await assert.rejects(
      () => settings.update({ alexa: { streamMount: '/stream.aac' } }),
      /enable the selected Alexa stream mount before using it/,
    );
  });
});

test('a backup with no stream block is judged against the station\'s own stream', async () => {
  await stationOnAac();
  await withCeiling('96', async () => {
    const { status, body } = await restore({ alexa: { enabled: true, skillId: SKILL_ID, streamMount: '/stream.aac' } });
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(alexaLines(body.skipped).length, 1, JSON.stringify(body.skipped));
    assert.equal(settings.get().alexa.streamMount, '/stream.mp3');
  });
});

test('a backup with no alexa block judges the station\'s own Alexa mount against the stream it restores', async () => {
  // The cache still holds AAC, loaded where the mixer ran it.
  await stationOnAac();
  await withCeiling('96', async () => {
    const { status, body } = await restore({ station: 'Stream only', stream: { aacEnabled: true } });
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(alexaLines(body.skipped).length, 1, JSON.stringify(body.skipped));
    assert.equal(settings.get().station, 'Stream only');
    assert.equal(settings.get().alexa.streamMount, '/stream.mp3');
  });
});

test('self-hosted, a backup whose Alexa mount is not enabled is refused as before, and nothing is restored', async () => {
  await stationOnAac();
  const { status, body } = await restore({
    station: 'Refused',
    stream: { aacEnabled: false },
    alexa: { enabled: true, skillId: SKILL_ID, streamMount: '/stream.aac' },
  });
  assert.equal(status, 400, JSON.stringify(body));
  assert.match(body.error ?? '', /enable the selected Alexa stream mount before using it/);
  assert.equal(settings.get().station, 'Before the restore');
  assert.equal(settings.get().alexa.streamMount, '/stream.aac');
});

test('under a ceiling, a backup whose saved flags leave its Alexa mount off is refused too', async () => {
  await stationOnAac();
  await withCeiling('96', async () => {
    const { status, body } = await restore({
      station: 'Refused',
      stream: { aacEnabled: false },
      alexa: { enabled: true, skillId: SKILL_ID, streamMount: '/stream.aac' },
    });
    assert.equal(status, 400, JSON.stringify(body));
    assert.match(body.error ?? '', /enable the selected Alexa stream mount before using it/);
    assert.equal(settings.get().station, 'Before the restore');
  });
});
