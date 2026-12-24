// Both Ogg mounts (/stream.opus and /stream.flac) emit native chained Ogg
// tags via send_icy_metadata=false, while /stream.mp3 and /stream.aac keep
// Liquidsoap's default ICY metadata. Legacy stream.oggIcyMetadata keys in
// settings.json or patches are ignored and stripped without writing a handoff file.
// Run: npm test -- ogg-metadata
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runMiddleware } from './test-utils/middleware.js';
import { coldLoadSettings } from './test-utils/settings.js';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(path.join(tmpdir(), 'subwave-ogg-metadata-'));
process.env.STATE_DIR = stateRoot;

const { validateSettingsBody } = await import('../src/middleware/validate.js');
const { streamPatchSchema } = await import('../src/schemas/settings.js');
const { DEFAULTS } = await import('../src/settings/defaults.js');
const { writeLiquidsoapSettings } = await import('../src/settings/liquidsoap.js');
const { validateSettingsPatch } = await import('../src/settings/patch-registry.js');
const { setCache } = await import('../src/settings/store.js');
const settings = await import('../src/settings.js');

const LEGACY_HANDOFF_PATH = path.join(stateRoot, 'liquidsoap_ogg_icy_metadata.txt');
const SETTINGS_PATH = path.join(stateRoot, 'settings.json');
const RADIO_PATH = new URL('../../liquidsoap/radio.liq', import.meta.url);
const RADIO_SOURCE = readFileSync(RADIO_PATH, 'utf8');

test.after(async () => {
  await removeTempDir(stateRoot);
});

function stripComments(source: string): string {
  return source.replace(
    /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|#<[\s\S]*?(>#|$)|#[^\n]*/g,
    (match) => (match.startsWith('"') || match.startsWith("'") ? match : ' '),
  );
}

function closeOf(code: string, open: number): number {
  const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
  const stack: string[] = [];
  for (let i = open; i < code.length; i++) {
    const c = code[i];
    if (c === '"' || c === "'") {
      const quote = c;
      i++;
      while (i < code.length) {
        if (code[i] === '\\') i += 2;
        else if (code[i] === quote) break;
        else i++;
      }
      assert.ok(i < code.length, 'unterminated string');
    } else if (pairs[c]) {
      stack.push(pairs[c]);
    } else if (c === stack[stack.length - 1]) {
      stack.pop();
      if (stack.length === 0) return i + 1;
    }
  }
  assert.fail(`unbalanced bracket at ${open}`);
}

function icecastOutputs(code: string): Map<string, string> {
  const outputs = new Map<string, string>();
  for (const match of code.matchAll(/\boutput\.icecast\s*\(/g)) {
    const open = match.index + match[0].length - 1;
    const call = code.slice(match.index, closeOf(code, open));
    const idMatch = /\bid\s*=\s*"([^"]+)"/.exec(call);
    assert.ok(idMatch, `output.icecast missing id: ${call.slice(0, 80)}`);
    assert.equal(outputs.has(idMatch[1]), false, `duplicate output id "${idMatch[1]}"`);
    outputs.set(idMatch[1], call);
  }
  return outputs;
}

function assertNativeOggOutputs(source: string) {
  const code = stripComments(source);
  const outputs = icecastOutputs(code);

  for (const id of ['stream_opus', 'stream_flac'] as const) {
    const call = outputs.get(id);
    assert.ok(call, `${id} output must exist`);
    const icyArgs = [...call.matchAll(/\bsend_icy_metadata\b/g)];
    assert.equal(icyArgs.length, 1, `${id} must set send_icy_metadata once`);
    assert.match(call, /\bsend_icy_metadata\s*=\s*false(?=[,\s)])/, `${id} must disable ICY metadata`);
  }

  for (const id of ['stream_mp3', 'stream_aac'] as const) {
    const call = outputs.get(id);
    assert.ok(call, `${id} output must exist`);
    assert.doesNotMatch(call, /\bsend_icy_metadata\b/, `${id} must keep default ICY behavior`);
  }

  assert.doesNotMatch(code, /\b(?:ogg_icy_metadata|opus_icy_metadata)\b|liquidsoap_ogg_icy_metadata\.txt/);
}

test('both Ogg mounts use native chained metadata while MP3 and AAC stay unchanged', () => {
  assertNativeOggOutputs(RADIO_SOURCE);
});

test('output parser rejects commented-out or trailing send_icy_metadata overrides', () => {
  const commentedOut = RADIO_SOURCE.replace('send_icy_metadata=false,', '# send_icy_metadata=false,');
  assert.notEqual(commentedOut, RADIO_SOURCE);
  assert.throws(() => assertNativeOggOutputs(commentedOut), assert.AssertionError);

  const trailingTrue = RADIO_SOURCE.replace('mount="/stream.opus",', 'mount="/stream.opus", send_icy_metadata=true,');
  assert.notEqual(trailingTrue, RADIO_SOURCE);
  assert.throws(() => assertNativeOggOutputs(trailingTrue), assert.AssertionError);
});

test('DEFAULTS.stream omits oggIcyMetadata and cold-load drops legacy values without a handoff file', async () => {
  assert.equal('oggIcyMetadata' in DEFAULTS.stream, false);

  for (const stored of [true, false, undefined, 'stale'] as const) {
    const stream = stored === undefined ? {} : { oggIcyMetadata: stored };
    const loaded = await coldLoadSettings({ stream });
    assert.equal('oggIcyMetadata' in loaded.stream, false);

    await writeLiquidsoapSettings(loaded);
    assert.equal(existsSync(LEGACY_HANDOFF_PATH), false);

    await settings.ensureLiquidsoapSettingsFile();
    assert.equal(existsSync(LEGACY_HANDOFF_PATH), false);
  }
});

test('legacy stream.oggIcyMetadata patches pass route validation, prepareUpdate, and update cleanly', async () => {
  assert.equal(validateSettingsPatch({ stream: { oggIcyMetadata: true } }), null);
  assert.equal(validateSettingsPatch({ stream: { oggIcyMetadata: 'stale', opusEnabled: true } }), null);

  const mw = runMiddleware(validateSettingsBody(), {
    body: { stream: { oggIcyMetadata: 'stale', opusEnabled: true } },
  });
  assert.equal(mw.nextCalled, true);
  assert.equal(mw.body, null);

  const parsed = streamPatchSchema.safeParse({ oggIcyMetadata: true });
  assert.equal(parsed.success, true);
  assert.equal('oggIcyMetadata' in parsed.data, false);

  await coldLoadSettings({ stream: { oggIcyMetadata: true } });

  const dryRun = await settings.prepareUpdate({
    stream: { oggIcyMetadata: true } as Record<string, unknown>,
  });
  assert.equal(dryRun.requiresRestart, false);
  assert.equal('oggIcyMetadata' in dryRun.saved.stream, false);

  const legacyOnly = await settings.update({
    stream: { oggIcyMetadata: true } as Record<string, unknown>,
  });
  assert.equal(legacyOnly.requiresRestart, false);
  assert.equal('oggIcyMetadata' in legacyOnly.saved.stream, false);
  const persistedAfterLegacy = JSON.parse(readFileSync(SETTINGS_PATH, 'utf8')) as {
    stream: Record<string, unknown>;
  };
  assert.equal('oggIcyMetadata' in persistedAfterLegacy.stream, false);

  const mixed = await settings.update({
    stream: { oggIcyMetadata: 'stale', opusEnabled: true } as Record<string, unknown>,
  });
  assert.equal(mixed.requiresRestart, true);
  assert.equal(mixed.saved.stream.opusEnabled, true);
  assert.equal('oggIcyMetadata' in mixed.saved.stream, false);

  const persistedAfterMixed = JSON.parse(readFileSync(SETTINGS_PATH, 'utf8')) as {
    stream: Record<string, unknown>;
  };
  assert.equal(persistedAfterMixed.stream.opusEnabled, true);
  assert.equal('oggIcyMetadata' in persistedAfterMixed.stream, false);

  setCache(null);
  await settings.load();
  assert.equal('oggIcyMetadata' in settings.get().stream, false);
  assert.equal(existsSync(LEGACY_HANDOFF_PATH), false);
});
