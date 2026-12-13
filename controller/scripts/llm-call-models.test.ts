// Per-call models (schemas/llm-call-models.ts). Each kind of LLM call
// can name its own model on the primary and on the backup leg; a kind with no
// entry keeps the leg's model. Pinned here:
//   - the stored map survives a cold load on both legs, malformed entries
//     dropped, and update() refuses an unknown kind;
//   - the swap button moves each leg's map with its leg, and twice is the identity;
//   - a call runs on its kind's model, primary and backup, and the rest on
//     the leg's own model;
//   - a sticky window started by one kind's model never holds, or is cleared
//     by, a call of a kind on another model.
// Real settings, legs and failover; only the provider boundary is a callback.
//
// Run: npm test -- llm-call-models
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(path.join(tmpdir(), 'subwave-llm-call-models-'));
process.env.STATE_DIR = stateRoot;

const store = await import('../src/settings/store.js');
const settings = await import('../src/settings.js');
const { normalizeCallModels, validateCallModels, callModelFor, callRouteOf, LLM_CALL_KINDS, LLM_CALL_GROUPS } = await import('../src/schemas/llm-call-models.js');
const { tagModelLabel } = await import('../src/music/tag-library/tag-model-label.js');
const { tagModelLabels } = await import('../src/music/tag-library/tag-input.js');
const { primaryLeg, fallbackLeg } = await import('../src/llm/internal/provider/legs.js');
const { withFailover, resetFailoverStickyForTest } = await import('../src/llm/internal/core/failover.js');
const { recentCalls } = await import('../src/llm/internal/telemetry/log.js');
const { buildLlmSwapPatch } = await import('../src/settings/llm-swap.js');
const { resolveEmbeddingCfg } = await import('../src/llm/provider.js');

const base = { provider: 'locca', model: 'main-model', baseUrl: 'http://127.0.0.1:8080' };
const fallback = { enabled: true, provider: 'ollama', model: 'backup-model', baseUrl: 'http://127.0.0.1:11434' };

async function configure(llm: Record<string, unknown>) {
  writeFileSync(path.join(stateRoot, 'settings.json'), JSON.stringify({ llm }));
  store.setCache(null);
  await settings.load();
  recentCalls.length = 0;
}

async function quietly<T>(fn: () => Promise<T>): Promise<T> {
  const log = console.log;
  console.log = () => {};
  try { return await fn(); } finally { console.log = log; }
}

after(async () => {
  resetFailoverStickyForTest();
  recentCalls.length = 0;
  await removeTempDir(stateRoot);
});

test('the catalogue, the normaliser and the validator', () => {
  const ids = LLM_CALL_KINDS.map(k => k.id);
  assert.equal(new Set(ids).size, ids.length, 'no kind listed twice');
  for (const k of ['djAgentPick', 'djAgentLeaningsReview', 'generateStationId', 'generateLink', 'generateHourlyTime']) {
    assert.ok(ids.includes(k), k);
  }
  assert.deepEqual(normalizeCallModels({ djAgentPick: ' deepseek/deepseek-chat ', nope: 'x', generateLink: '', generateIntro: 3 }),
    { djAgentPick: 'deepseek/deepseek-chat' });
  assert.deepEqual(normalizeCallModels(null), {});
  assert.deepEqual(normalizeCallModels(['x']), {});
  assert.deepEqual(validateCallModels({ djAgentPick: 'a', generateLink: '  ' }, 'llm.callModels'), { djAgentPick: 'a' });
  assert.throws(() => validateCallModels({ notAKind: 'a' }, 'llm.callModels'), /unknown call kind "notAKind"/);
  assert.throws(() => validateCallModels({ djAgentPick: 1 }, 'llm.callModels'), /must be a model id/);
  assert.throws(() => validateCallModels('x', 'llm.callModels'), /must be an object/);
  assert.equal(callModelFor('main', { djAgentPick: 'tools' }, 'djAgentPick'), 'tools');
  assert.equal(callModelFor('main', { djAgentPick: 'tools' }, 'generateLink'), 'main');
  assert.equal(callModelFor('main', undefined, 'djAgentPick'), 'main');
});

async function sourceText(): Promise<string> {
  const { readFileSync, readdirSync, statSync } = await import('node:fs');
  const src = path.join(import.meta.dirname, '..', 'src');
  const files: string[] = [];
  const walk = (d: string) => { for (const f of readdirSync(d)) { const p = path.join(d, f); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith('.ts') && !p.endsWith('llm-call-models.ts')) files.push(p); } };
  walk(src);
  return files.map(f => readFileSync(f, 'utf8')).join('\n');
}

test('every catalogue kind is a kind the code really sends', async () => {
  const text = await sourceText();
  for (const k of LLM_CALL_KINDS) {
    for (const id of [k.id, ...(k.aliases ?? [])]) assert.ok(text.includes(`'${id}'`), `${id} is not sent anywhere`);
    assert.ok(k.description.length > 10, `${k.id} has a description`);
    assert.ok(LLM_CALL_GROUPS.some(g => g.id === k.group), `${k.id} is in a known area`);
  }
});

// The exhaustiveness guard: a kind the code hands an LLM call (a djText /
// djObject / djAgent kind, by the codebase's naming) that the catalogue does
// not list would silently never be routable. List it, or alias it.
test('every LLM call kind the code sends is in the catalogue', async () => {
  const text = await sourceText();
  const sent = new Set<string>();
  for (const m of text.matchAll(/\b(?:kind|telemetryKind)\s*[:=]\s*([^,;\n}]+)/g)) {
    for (const lit of m[1].matchAll(/'([A-Za-z][\w:-]*)'/g)) {
      if (/^(dj[A-Z]|generate[A-Z]|pickNextTrack$|matchRequest$|identifyRequest$|playlistCurate$|tag-library|doctor:)/.test(lit[1])) sent.add(lit[1]);
    }
  }
  assert.ok(sent.size >= 40, `found ${sent.size} kinds`);
  const missing = [...sent].filter(k => !callRouteOf(k));
  assert.deepEqual(missing, [], 'call kinds missing from schemas/llm-call-models.ts');
});

test('the map survives a cold load on both legs, and update() refuses an unknown kind', async () => {
  await configure({ ...base, callRouting: true, callModels: { djAgentPick: 'tool-model', bogus: 'x' },
    fallback: { ...fallback, callRouting: true, callModels: { generateLink: 'writer-model' } } });
  const llm = settings.get().llm as any;
  assert.deepEqual(llm.callModels, { djAgentPick: 'tool-model' });
  assert.deepEqual(llm.fallback.callModels, { generateLink: 'writer-model' });
  await configure({ ...base });
  assert.deepEqual((settings.get().llm as any).callModels, {}, 'absent reads as none');
  await settings.update({ llm: { callModels: { djAgentPick: 'tool-model' }, fallback: { callModels: { generateStationId: 'w' } } } });
  store.setCache(null);
  await settings.load();
  assert.deepEqual((settings.get().llm as any).callModels, { djAgentPick: 'tool-model' });
  assert.deepEqual((settings.get().llm as any).fallback.callModels, { generateStationId: 'w' });
  await assert.rejects(settings.update({ llm: { callModels: { nope: 'x' } } }), /unknown call kind/);
  await settings.update({ llm: { callModels: {} } });
  assert.deepEqual((settings.get().llm as any).callModels, {}, 'an empty map clears it');
});

test('the swap button moves each leg\'s per-call models with its leg', async () => {
  await configure({ ...base, callRouting: true, callModels: { djAgentPick: 'tool-model' },
    fallback: { ...fallback, callModels: { generateLink: 'writer-model' } } });
  await settings.update(buildLlmSwapPatch(settings.get(), resolveEmbeddingCfg()));
  let llm = settings.get().llm as any;
  assert.equal(llm.model, 'backup-model');
  assert.deepEqual(llm.callModels, { generateLink: 'writer-model' });
  assert.deepEqual(llm.fallback.callModels, { djAgentPick: 'tool-model' });
  assert.equal(llm.callRouting, false, 'the switch moves with its leg');
  assert.equal(llm.fallback.callRouting, true);
  await settings.update(buildLlmSwapPatch(settings.get(), resolveEmbeddingCfg()));
  llm = settings.get().llm as any;
  assert.deepEqual(llm.callModels, { djAgentPick: 'tool-model' });
  assert.deepEqual(llm.fallback.callModels, { generateLink: 'writer-model' });
});

test('a call runs on its kind\'s model, the rest on the leg\'s own', async () => {
  resetFailoverStickyForTest();
  await configure({ ...base, callRouting: true, callModels: { djAgentPick: 'tool-model' },
    fallback: { ...fallback, callRouting: true, callModels: { djAgentPick: 'backup-tools' } } });
  assert.equal(primaryLeg('djAgentPick').label, 'locca:tool-model');
  assert.equal(primaryLeg('generateLink').label, 'locca:main-model');
  assert.equal(primaryLeg().label, 'locca:main-model');
  assert.equal(fallbackLeg('djAgentPick')!.label, 'ollama:backup-tools');
  assert.equal(fallbackLeg('generateLink')!.label, 'ollama:backup-model');
  const seen: string[] = [];
  const run = (kind: string, fail = false) => quietly(() => withFailover(kind, () => ({}), async (leg: any) => {
    seen.push(leg.label);
    if (fail && leg.label.startsWith('locca:')) throw Object.assign(new Error('model has been retired'), { statusCode: 404, data: { error: { code: 'model_not_found' } } });
    return { value: leg.label, via: 'test' };
  }));
  assert.equal(await run('djAgentPick'), 'locca:tool-model');
  assert.equal(await run('generateLink'), 'locca:main-model');
  assert.equal(await run('djAgentPick', true), 'ollama:backup-tools', 'the backup runs its own per-call model');
  assert.equal(await run('generateLink', true), 'ollama:backup-model');
  assert.deepEqual(recentCalls.filter(c => c.ok).map(c => `${c.kind} ${c.model}`).sort(), [
    'djAgentPick locca:tool-model', 'djAgentPick ollama:backup-tools', 'generateLink locca:main-model', 'generateLink ollama:backup-model',
  ]);
});

test('aliases ride their row, and each leg\'s switch gates its own table', async () => {
  assert.equal(callRouteOf('tag-library-batch'), 'tag-library');
  assert.equal(callRouteOf('somethingElse'), undefined);
  await configure({ ...base, callRouting: true, callModels: { 'tag-library': 'tagger-model', djAgentPick: 'tool-model' },
    fallback: { ...fallback, callRouting: true, callModels: { 'tag-library': 'backup-tagger' } } });
  assert.equal(primaryLeg('tag-library-batch').label, 'locca:tagger-model');
  assert.equal(tagModelLabel(), 'locca:tagger-model', 'a Retag is stamped with the tagging model');
  assert.deepEqual(tagModelLabels(), ['locca:tagger-model', 'ollama:backup-tagger']);
  // Main off: the main leg runs its own model, the backup keeps routing.
  await settings.update({ llm: { callRouting: false } });
  assert.equal(primaryLeg('djAgentPick').label, 'locca:main-model');
  assert.equal(tagModelLabel(), 'locca:main-model');
  assert.equal(fallbackLeg('tag-library')!.label, 'ollama:backup-tagger');
  assert.deepEqual((settings.get().llm as any).callModels, { 'tag-library': 'tagger-model', djAgentPick: 'tool-model' }, 'the table is kept');
  // Backup off too.
  await settings.update({ llm: { fallback: { callRouting: false } } });
  assert.equal(fallbackLeg('tag-library')!.label, 'ollama:backup-model');
  store.setCache(null);
  await settings.load();
  assert.equal((settings.get().llm as any).callRouting, false, 'survives a cold load');
  assert.equal((settings.get().llm as any).fallback.callRouting, false);
  await assert.rejects(settings.update({ llm: { callRouting: 'yes' } }), /llm\.callRouting must be a boolean/);
  await assert.rejects(settings.update({ llm: { fallback: { callRouting: 1 } } }), /callRouting must be a boolean/);
  await settings.update({ llm: { callRouting: true } });
  assert.equal(primaryLeg('djAgentPick').label, 'locca:tool-model');
});

test('every tagging writer stamps with the tagging row\'s model, never the leg\'s', async () => {
  // The bulk run once stamped its propagated rows, and judged staleness, with
  // the leg's model while its answers carried the routed one: with routing on,
  // a "Re-tag stale moods" run would have re-tagged every row the tagging
  // model wrote. The embedding model's own activeModelLabel() is not this.
  const { readFileSync, readdirSync } = await import('node:fs');
  const src = path.join(import.meta.dirname, '..', 'src');
  const dir = path.join(src, 'music', 'tag-library');
  const files = [path.join(src, 'music', 'tag-library.ts'), path.join(src, 'routes', 'library', 'maintenance.ts'),
    ...readdirSync(dir).filter(f => f.endsWith('.ts') && f !== 'tag-model-label.ts').map(f => path.join(dir, f))];
  for (const f of files) {
    const legReads = readFileSync(f, 'utf8').split('\n')
      .filter(l => /(?<![\w.])activeModelLabel\(\)|llmProvider\.activeModelLabel\(\)/.test(l) && !/^\s*(\/\/|\*)/.test(l));
    assert.deepEqual(legReads, [], `${path.relative(src, f)} reads the leg's model; use tagModelLabel()`);
  }
});

test('a table with its switch off, or absent, is today\'s leg', async () => {
  await configure({ ...base, callModels: { djAgentPick: 'tool-model' }, fallback: { ...fallback, callModels: { djAgentPick: 'x' } } });
  assert.equal((settings.get().llm as any).callRouting, false, 'off by default');
  assert.equal(primaryLeg('djAgentPick').label, 'locca:main-model');
  assert.equal(fallbackLeg('djAgentPick')!.label, 'ollama:backup-model');
});

test('with no maps a call\'s leg is exactly today\'s', async () => {
  await configure({ ...base, fallback });
  for (const k of LLM_CALL_KINDS) {
    assert.equal(primaryLeg(k.id).label, primaryLeg().label);
    assert.equal(fallbackLeg(k.id)!.label, fallbackLeg()!.label);
  }
});

test('a sticky window on one kind\'s model neither holds nor is cleared by another kind\'s call', async () => {
  resetFailoverStickyForTest(60_000, 3_600_000);
  await configure({ ...base, callRouting: true, callModels: { djAgentPick: 'tool-model' }, fallback });
  const legs: string[] = [];
  const run = (kind: string, downModel: string | null) => quietly(() => withFailover(kind, () => ({}), async (leg: any) => {
    legs.push(leg.label);
    if (downModel && leg.label === downModel) throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:8080'), { code: 'ECONNREFUSED' });
    return { value: leg.label, via: 'test' };
  }));
  // The tool model's server is unreachable: the pick fails over and starts the window.
  assert.equal(await run('djAgentPick', 'locca:tool-model'), 'ollama:backup-model');
  // A link on the main model is not held by it…
  legs.length = 0;
  assert.equal(await run('generateLink', null), 'locca:main-model');
  assert.deepEqual(legs, ['locca:main-model']);
  // …and did not clear it: the next pick goes straight to the backup.
  legs.length = 0;
  assert.equal(await run('djAgentPick', null), 'ollama:backup-model');
  assert.deepEqual(legs, ['ollama:backup-model'], 'the window still holds for the tool model');
  resetFailoverStickyForTest();
});
