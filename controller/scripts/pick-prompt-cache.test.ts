// The track pick's prompt prefix stays cacheable (subwave-brain issue #30).
//
// Providers cache an exact byte prefix: the system prompt, then the tool
// definitions, then the messages. The pick runs on every track, so its prefix
// is where caching pays. Pinned here:
//  - pickSystem() opens with the blocks that never change; the persona comes
//    after them, so two presenters share the whole fixed part.
//  - the speech-only rules the talk prompts carry are not in it (the picker
//    writes no listener-facing speech).
//
// STATE_DIR is redirected before the first import (dynamic imports below).

import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { removeTempDir } from './test-utils/temp-dir.js';

const root = mkdtempSync(join(tmpdir(), 'subwave-pick-cache-'));
process.env.STATE_DIR = root;
after(() => removeTempDir(root));

const settings = await import('../src/settings.js');
await settings.load();
const { pickSystem } = await import('../src/broadcast/dj-agent/schemas.js');
const dj = await import('../src/llm/dj.js');

const leanings = { host: null, guest: null, promptValue: null };
const persona = (name: string, soul: string) => ({ ...settings.getEffectivePersona(), id: name.toLowerCase(), name, soul });
const render = (p: ReturnType<typeof persona>) => pickSystem(null, true, false, leanings, p as any, null);

test('two presenters share the whole fixed part of the pick prompt', () => {
  const a = render(persona('Marlowe', 'Dry, late-night, specific.'));
  const b = render(persona('Juno', 'Bright breakfast energy.'));
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const shared = a.slice(0, i);
  assert.ok(shared.includes(dj.PICKER_CRITERIA), 'the criteria are in the shared prefix');
  assert.ok(/Finding candidates:/.test(shared), 'the discovery contract is in the shared prefix');
  assert.ok(!shared.includes('Marlowe') && !shared.includes('Juno'), 'no presenter text before the fixed blocks end');
  assert.ok(shared.length >= 3000, `the shared prefix is the bulk of the prompt (${shared.length} of ${a.length} chars)`);
  assert.match(a, /You pick the music for Marlowe, the on-air DJ for .+\. Dry, late-night, specific\./);
});

test('the picker is not sent the talk prompts\' speech-only rules', () => {
  const p = persona('Marlowe', 'Dry.');
  const s = render(p);
  assert.ok(!s.includes(settings.languageDirective(p).trim() || '\u0000'), 'no spoken-language directive');
  assert.ok(!s.includes('LOCATION GROUNDING'), 'no location grounding');
  assert.ok(!s.includes(dj.REQUESTER_NAME_CLAUSE.trim()), 'no requester-name rule');
});
