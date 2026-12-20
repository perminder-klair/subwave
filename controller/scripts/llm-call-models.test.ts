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
process.env.ADMIN_USER = 'stats-admin';
process.env.ADMIN_PASS = 'stats-test';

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
  // One rule, two readers: a row the validator refuses is exactly a row the
  // normaliser drops, and one it accepts reads the same through both.
  const rows: Array<[string, unknown]> = [
    ['djAgentPick', ' a '], ['djAgentPick', ''], ['djAgentPick', '   '], ['djAgentPick', 3], ['djAgentPick', null],
    ['djAgentPick', 'x'.repeat(200)], ['djAgentPick', 'x'.repeat(201)], ['nope', 'a'], ['tag-library-batch', 'a'],
  ];
  for (const [k, m] of rows) {
    let strict: Record<string, string> | null = null;
    try { strict = validateCallModels({ [k]: m }, 'llm.callModels'); } catch { /* refused */ }
    assert.deepEqual(normalizeCallModels({ [k]: m }), strict ?? {}, `${k}: ${JSON.stringify(m)}`);
  }
  assert.throws(() => validateCallModels({ djAgentPick: 'x'.repeat(201) }, 'llm.callModels'), /llm\.callModels\.djAgentPick is longer than 200 characters/);
  assert.equal(callModelFor({ djAgentPick: 'tools' }, 'djAgentPick'), 'tools');
  assert.equal(callModelFor({ djAgentPick: 'tools' }, 'generateLink'), undefined, 'no row: the leg keeps its own model');
  assert.equal(callModelFor(undefined, 'djAgentPick'), undefined);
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

test('a model\'s own outage window neither holds nor is cleared by another model\'s call', async () => {
  // A 5xx after retries is the model's (a server with that one model
  // unloaded still serves the others): its window is per model.
  resetFailoverStickyForTest(60_000, 3_600_000);
  await configure({ ...base, callRouting: true, callModels: { djAgentPick: 'tool-model' }, fallback });
  const legs: string[] = [];
  const run = (kind: string, downModel: string | null) => quietly(() => withFailover(kind, () => ({}), async (leg: any) => {
    legs.push(leg.label);
    if (downModel && leg.label === downModel) throw Object.assign(new Error('Internal Server Error'), { statusCode: 500 });
    return { value: leg.label, via: 'test' };
  }));
  // The tool model cannot serve: the pick fails over and starts the window.
  assert.equal(await run('djAgentPick', 'locca:tool-model'), 'ollama:backup-model');
  // A link on the main model, on the same server, is not held by it…
  legs.length = 0;
  assert.equal(await run('generateLink', null), 'locca:main-model');
  assert.deepEqual(legs, ['locca:main-model']);
  // …and did not clear it: the next pick goes straight to the backup.
  legs.length = 0;
  assert.equal(await run('djAgentPick', null), 'ollama:backup-model');
  assert.deepEqual(legs, ['ollama:backup-model'], 'the window still holds for the tool model');
  resetFailoverStickyForTest();
});

test('a down primary server is one outage for every model on it: picks and links alternating', async () => {
  // Unreachable is the server's, which every per-call model on it shares: the
  // first failure, whatever model it was on, sends every call to the backup.
  const refused = () => Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:8080'), { code: 'ECONNREFUSED' });
  for (const routing of [false, true]) {
    await configure({ ...base, callRouting: routing, callModels: { djAgentPick: 'tool-model' }, fallback });
    resetFailoverStickyForTest(60_000, 3_600_000);
    let primaryAttempts = 0;
    const answered: string[] = [];
    const run = (kind: string) => quietly(() => withFailover(kind, () => ({}), async (leg: any) => {
      if (leg.label.startsWith('locca:')) { primaryAttempts++; throw refused(); }
      return { value: leg.label, via: 'test' };
    }));
    for (let i = 0; i < 4; i++) {
      answered.push(await run('djAgentPick'), await run('generateLink'));
    }
    assert.equal(primaryAttempts, 1, `routing ${routing ? 'on' : 'off'}: only the first call pays for the dead server`);
    assert.deepEqual(answered, Array(8).fill('ollama:backup-model'));
  }
  resetFailoverStickyForTest();
});

test('a first-answer cut on a routed model marks nothing down, by window or hold (#2621)', async () => {
  // Half a budget of silence is not a hung server: the cut moves only its own
  // call, so the next pick on that model, and a link on the leg's own model,
  // both try the primary again, and no hold is charged to either key.
  const { markFirstAnswerCut } = await import('../src/llm/internal/core/pure.js');
  const { holdsSnapshot } = await import('../src/llm/log.js');
  await configure({ ...base, callRouting: true, callModels: { djAgentPick: 'tool-model' }, fallback });
  resetFailoverStickyForTest(60_000, 3_600_000);
  const cut = () => markFirstAnswerCut(Object.assign(new Error('agent run cut: no first answer'), { name: 'AgentDeadlineError' }));
  const legs: string[] = [];
  const run = (kind: string, failOn: string | null) => quietly(() => withFailover(kind, () => ({}), async (leg: any) => {
    legs.push(leg.label);
    if (leg.label === failOn) throw cut();
    return { value: leg.label, via: 'test' };
  }));
  for (let i = 0; i < 3; i++) assert.equal(await run('djAgentPick', 'locca:tool-model'), 'ollama:backup-model');
  assert.deepEqual(legs, Array(3).fill(['locca:tool-model', 'ollama:backup-model']).flat(), 'every pick tried the primary first');
  assert.deepEqual(holdsSnapshot(), []);
  legs.length = 0;
  assert.equal(await run('generateLink', null), 'locca:main-model');
  assert.deepEqual(legs, ['locca:main-model']);
  resetFailoverStickyForTest();
});

test('a down server holds every model on it, a retired model only itself (#2616 holds)', async () => {
  // No backup, so only the cross-call holds stand between a call and the server.
  await configure({ ...base, callRouting: true, callModels: { djAgentPick: 'tool-model' } });
  resetFailoverStickyForTest();
  const calls = (kind: string, fail: (label: string) => Error | null) => quietly(() => withFailover(kind, () => ({}), async (leg: any) => {
    const err = fail(leg.label);
    if (err) throw err;
    return { value: leg.label, via: 'test' };
  })).then(v => v, (e: any) => e);
  const down = () => Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:8080'), { code: 'ECONNREFUSED' });
  let hits = 0;
  const dead = () => { hits++; return down(); };
  // Two failed calls in all, on two different models, hold the server…
  await calls('djAgentPick', dead);
  await calls('generateLink', dead);
  const held = await calls('generateStationId', dead);
  assert.equal(held?.code, 'LLM_ON_HOLD', 'a third model on the dead server is turned away without a request');
  assert.equal(hits, 2);
  assert.match(String(held.message), /^locca/);

  // A retired model holds only itself: the other model on the server still answers.
  resetFailoverStickyForTest();
  const gone = (label: string) => label === 'locca:tool-model'
    ? Object.assign(new Error('model "tool-model" not found, try pulling it first'), { statusCode: 404 })
    : null;
  assert.equal((await calls('djAgentPick', gone))?.statusCode, 404);
  assert.equal((await calls('djAgentPick', gone))?.code, 'LLM_ON_HOLD', 'the retired model is paused');
  assert.equal(await calls('generateLink', gone), 'locca:main-model', 'its server is not');

  // A rejected key is the host's: every model on it is paused at once.
  resetFailoverStickyForTest();
  const rejected = () => Object.assign(new Error('Unauthorized'), { statusCode: 401 });
  assert.equal((await calls('djAgentPick', rejected))?.statusCode, 401);
  assert.equal((await calls('generateLink', () => null))?.code, 'LLM_ON_HOLD');
  resetFailoverStickyForTest();
});

test('a model-specific 403 holds only its model: a backup on the same provider and key still takes the call', async () => {
  // A moderation flag or a region-locked model says nothing about the key, so
  // a backup on the primary's own provider, server and key is still sent the
  // call, and stays usable after it. Routing off is the plain station.
  const sameHostBackup = { enabled: true, provider: 'locca', model: 'backup-model', baseUrl: base.baseUrl };
  const region = () => Object.assign(new Error('This model is not available in your region.'), { statusCode: 403 });
  const { holdsSnapshot } = await import('../src/llm/log.js');
  for (const routing of [false, true]) {
    await configure({ ...base, callRouting: routing, callModels: { djAgentPick: 'tool-model' }, fallback: sameHostBackup });
    resetFailoverStickyForTest();
    const refusedModel = routing ? 'locca:tool-model' : 'locca:main-model';
    const legs: string[] = [];
    const run = (kind: string) => quietly(() => withFailover(kind, () => ({}), async (leg: any) => {
      legs.push(leg.label);
      if (leg.label === refusedModel) throw region();
      return { value: leg.label, via: 'test' };
    }));
    const tag = `routing ${routing ? 'on' : 'off'}`;
    assert.equal(await run('djAgentPick'), 'locca:backup-model', `${tag}: the backup on the same key takes the call`);
    assert.deepEqual(legs, [refusedModel, 'locca:backup-model']);
    assert.deepEqual(holdsSnapshot().map(h => h.target), [refusedModel], `${tag}: only the refused model is held`);
    // The refused model is paused, not re-asked: the next pick goes straight to the backup.
    legs.length = 0;
    assert.equal(await run('djAgentPick'), 'locca:backup-model');
    assert.deepEqual(legs, ['locca:backup-model'], `${tag}: the held model is not called`);
    if (routing) {
      // The leg's own model on the same key is untouched.
      legs.length = 0;
      assert.equal(await run('generateLink'), 'locca:main-model');
      assert.deepEqual(legs, ['locca:main-model']);
    }
  }

  // A refusal of the key itself is the contrast: the backup on that key is held with it.
  await configure({ ...base, fallback: sameHostBackup });
  resetFailoverStickyForTest();
  const backupCalls: string[] = [];
  const rejected = await quietly(() => withFailover('generateLink', () => ({}), async (leg: any) => {
    if (leg.label === 'locca:backup-model') backupCalls.push(leg.label);
    throw Object.assign(new Error('Unauthorized'), { statusCode: 401 });
  })).then(() => null, (e: any) => e);
  assert.equal(rejected?.statusCode, 401);
  assert.deepEqual(backupCalls, [], 'a rejected key is not re-sent to another model on it');
  resetFailoverStickyForTest();
});

test('a routed model on an Auto-detect compatible leg is detected as itself, on both legs', async () => {
  // The model id is detection evidence (compat-detect.ts): a `claude-…` row
  // behind a LAN proxy is hosted while the leg's own local model is not, so the
  // row's model must reach the leg before its mode is resolved, and boot and
  // save (warmCompatDetection) must probe each row's model, not only the leg's.
  const { clearCompatDetectionCache, cachedCompatDetection } = await import('../src/llm/internal/provider/compat-detect.js');
  const { warmCompatDetection } = await import('../src/llm/internal/provider/legs.js');
  const baseUrl = 'http://127.0.0.1:1/v1';
  const leg = { provider: 'openai-compatible', compatibleMode: 'auto', model: 'qwen3:8b', baseUrl, providerBaseUrls: { 'openai-compatible': baseUrl } };
  await configure({
    ...leg, callRouting: true, callModels: { djAgentPick: 'claude-sonnet-4-5', djAgentRepick: 'claude-sonnet-4-5', generateLink: 'qwen3:8b' },
    fallback: { ...leg, enabled: true, model: 'llama3.1:8b', callRouting: true, callModels: { djAgentPick: 'gpt-5-mini' } },
  });
  // Nothing seeded: the warm-up alone is what the legs read.
  clearCompatDetectionCache();
  assert.equal(cachedCompatDetection({ baseUrl, model: 'claude-sonnet-4-5' }), null);
  const warmed = await warmCompatDetection();
  assert.deepEqual(
    warmed.map(w => [w.leg, w.model ?? '(own)', w.detection.mode]).sort(),
    [
      ['fallback', '(own)', null],
      ['fallback', 'gpt-5-mini', 'hosted'],
      ['primary', '(own)', null],
      ['primary', 'claude-sonnet-4-5', 'hosted'],
    ],
    'each leg\'s own model and each distinct routed model, once; a row on the leg\'s own model is not probed twice',
  );
  assert.equal(primaryLeg('djAgentPick').cfg.compatibleMode, 'hosted');
  assert.equal(primaryLeg('djAgentRepick').cfg.compatibleMode, 'hosted');
  assert.equal(primaryLeg('generateLink').cfg.compatibleMode, 'local', 'the leg\'s own model keeps its own mode');
  assert.equal(fallbackLeg('djAgentPick')!.cfg.compatibleMode, 'hosted');
  assert.equal(fallbackLeg('generateLink')!.cfg.compatibleMode, 'local');

  // Routing off: the table is kept but nothing in it is probed.
  await configure({ ...leg, callRouting: false, callModels: { djAgentPick: 'claude-sonnet-4-5' } });
  clearCompatDetectionCache();
  assert.deepEqual((await warmCompatDetection()).map(w => w.model ?? '(own)'), ['(own)']);
  clearCompatDetectionCache();
});

test('Doctor and /stats name the model the picks run on', async () => {
  const { pickModelLabel } = await import('../src/llm/provider.js');
  const { checkLlm } = await import('../src/doctor/checks-services.js');
  const modelClass = async () => (await quietly(() => checkLlm(settings.get()))).filter(f => f.label === 'model class');

  // The leg's own model is fine; the agentic picks run on a small one.
  await configure({ ...base, trackSelection: 'agentic', callRouting: true, callModels: { djAgentPick: 'llama3.2:3b', djShortlistPick: 'qwen2.5-coder:7b' } });
  assert.equal(pickModelLabel(), 'locca:llama3.2:3b');
  let [f] = await modelClass();
  assert.match(f?.detail ?? '', /~3B model with Agentic Tools selected \(locca:llama3\.2:3b/);

  // On Track Shortlist the pick is djShortlistPick, here a code model.
  await configure({ ...base, trackSelection: 'shortlist', callRouting: true, callModels: { djAgentPick: 'llama3.2:3b', djShortlistPick: 'qwen2.5-coder:7b' } });
  assert.equal(pickModelLabel(), 'locca:qwen2.5-coder:7b');
  [f] = await modelClass();
  assert.equal(f?.detail, 'locca:qwen2.5-coder:7b looks code-specialised');

  // A code model on the leg's own model is still flagged when the picks are elsewhere.
  await configure({ ...base, model: 'deepseek-coder:33b', trackSelection: 'agentic', callRouting: true, callModels: { djAgentPick: 'qwen3:32b' } });
  [f] = await modelClass();
  assert.equal(f?.detail, 'locca:deepseek-coder:33b looks code-specialised');

  // Routing off: the leg's own model, as before.
  await configure({ ...base, trackSelection: 'agentic', callModels: { djAgentPick: 'llama3.2:3b' } });
  assert.equal(pickModelLabel(), 'locca:main-model');
  assert.deepEqual(await modelClass(), []);

  // /stats: activeModel is the picks' model, legModel the leg's when it differs.
  const { default: express } = await import('express');
  const { listen } = await import('./test-utils/http.js');
  const { router } = await import('../src/routes/stats.js');
  const app = express();
  app.use(router);
  const srv = await listen(app);
  try {
    const stats = async () => ((await (await fetch(`${srv.url}/stats`, {
      headers: { Authorization: `Basic ${Buffer.from('stats-admin:stats-test').toString('base64')}` },
    })).json()) as { llm: { activeModel: string; legModel?: string } }).llm;
    let llm = await stats();
    assert.equal(llm.activeModel, 'locca:main-model');
    assert.equal(llm.legModel, undefined, 'routing off: one model');
    await configure({ ...base, trackSelection: 'agentic', callRouting: true, callModels: { djAgentPick: 'llama3.2:3b' } });
    llm = await stats();
    assert.equal(llm.activeModel, 'locca:llama3.2:3b');
    assert.equal(llm.legModel, 'locca:main-model');
  } finally {
    srv.close();
  }
});
