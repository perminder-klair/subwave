// The AI SDK's own console copy of each call's warnings stays off, while the
// warnings still reach our LLM telemetry (the call record and events.jsonl).
// Run: `npm test -- ai-sdk-warnings`.
//
// The model calls run the real primitives (`djText`, `djObject`) through the
// real AI SDK `generateText`; only the model's `doGenerate` is replaced, so the
// SDK's own `logWarnings` runs exactly as it does in production.
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import type { MockLanguageModelV3 } from 'ai/test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(path.join(tmpdir(), 'subwave-ai-sdk-warnings-'));
process.env.STATE_DIR = stateRoot;
after(() => removeTempDir(stateRoot));

const store = await import('../src/settings/store.js');
const settings = await import('../src/settings.js');
const { primaryLeg } = await import('../src/llm/internal/provider/legs.js');
const { djObject, djText } = await import('../src/llm/sdk.js');
const { recentCalls } = await import('../src/llm/log.js');
const { resetFailoverStickyForTest } = await import('../src/llm/internal/core/failover.js');

const COMPAT_DETAILS = 'JSON response schema is injected into the system message.';

function configure(t: TestContext) {
  const defaults = settings.getDefaults();
  store.setCache({ ...defaults, llm: {
    ...defaults.llm, provider: 'openai', model: 'warning-model',
    fallback: { ...defaults.llm.fallback, enabled: false },
  } });
  recentCalls.length = 0;
  resetFailoverStickyForTest();
  t.after(() => resetFailoverStickyForTest());
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected provider traffic'); });
  return primaryLeg();
}

function answerWithWarning(text: string): Awaited<ReturnType<MockLanguageModelV3['doGenerate']>> {
  return {
    content: [{ type: 'text', text }],
    finishReason: { unified: 'stop', raw: 'stop' },
    usage: {
      inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 1, text: 1, reasoning: 0 },
    },
    // The shape @ai-sdk/deepseek returns when it falls back to a system-message schema.
    warnings: [{ type: 'compatibility', feature: 'responseFormat JSON schema', details: COMPAT_DETAILS }],
  };
}

// Everything the SDK's default logger can print through: process.emitWarning
// (Node's `(node:pid) Warning: …` line on stderr), console.warn (its fallback)
// and the process 'warning' event the stderr line is printed from.
function watchConsoleWarnings(t: TestContext) {
  const seen: string[] = [];
  t.mock.method(process, 'emitWarning', (w: unknown) => { seen.push(`emitWarning: ${String(w)}`); });
  t.mock.method(console, 'warn', (...args: unknown[]) => { seen.push(`console.warn: ${args.join(' ')}`); });
  const onWarning = (w: Error) => { seen.push(`warning event: ${w.message}`); };
  process.on('warning', onWarning);
  t.after(() => { process.off('warning', onWarning); });
  return seen;
}

async function eventsMentioning(needle: string): Promise<any[]> {
  const file = path.join(stateRoot, 'logs', `events-${new Date().toISOString().slice(0, 10)}.jsonl`);
  // logEvent appends asynchronously: wait for the line rather than racing it.
  for (let i = 0; i < 50; i++) {
    if (existsSync(file)) {
      const hits = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
        .filter((e) => e.type === 'llm' && JSON.stringify(e.warnings ?? null).includes(needle));
      if (hits.length) return hits;
    }
    await sleep(20);
  }
  return [];
}

test('loading the LLM layer turns the AI SDK console warning logger off', () => {
  assert.equal((globalThis as any).AI_SDK_LOG_WARNINGS, false);
});

for (const kind of ['djObject', 'djText'] as const) {
  test(`${kind}: a call warning is recorded in our telemetry and never printed by the SDK`, async (t) => {
    const leg = configure(t);
    for (const model of new Set([leg.model, leg.noThinkModel])) {
      t.mock.method(model, 'doGenerate', async () => answerWithWarning(kind === 'djObject' ? '{"name":"quiet"}' : 'quiet'));
    }
    const seen = watchConsoleWarnings(t);

    const result = kind === 'djObject'
      ? await djObject({ prompt: 'Choose a name', schema: z.object({ name: z.string() }) })
      : await djText({ prompt: 'Say a word' });
    // Let a nextTick-deferred 'warning' event (how Node prints emitWarning) fire.
    await sleep(10);

    assert.deepEqual(kind === 'djObject' ? result : String(result).trim(), kind === 'djObject' ? { name: 'quiet' } : 'quiet');
    assert.deepEqual(seen, [], 'the AI SDK printed a warning to the console');
    const call = recentCalls.find((c) => c.ok);
    assert.ok(call, 'the successful call is recorded');
    assert.ok(call.warnings?.some((w: string) => w.includes(COMPAT_DETAILS)), `call record warnings: ${JSON.stringify(call.warnings)}`);
    assert.ok((await eventsMentioning(COMPAT_DETAILS)).length > 0, 'the llm event in events.jsonl carries the warning');
  });
}

// The flag is a global, read by the SDK at each call, so it must be set in
// every process that calls the SDK (the server, the tagging child, CLI
// scripts). Each module that calls an AI SDK runtime function has to reach the
// module that sets it through its own static imports.
test('every module that calls the AI SDK loads the module that silences its console logger', () => {
  const src = path.resolve(import.meta.dirname, '../src');
  const target = path.join(src, 'llm/internal/telemetry/sdk-warnings.ts');
  const CALLS = /\b(generateText|generateObject|streamText|streamObject|embed|embedMany|generateSpeech|ToolLoopAgent)\b/;
  const importsOf = (file: string): string[] => {
    const text = readFileSync(file, 'utf8');
    const out: string[] = [];
    for (const m of text.matchAll(/^\s*(?:import|export)\s+(?!type\b)(?:[^'";]*?\s+from\s+)?['"](\.[^'"]+)['"]/gm)) {
      out.push(path.resolve(path.dirname(file), m[1].replace(/\.js$/, '.ts')));
    }
    return out;
  };
  const reaches = (file: string, seen = new Set<string>()): boolean => {
    if (file === target) return true;
    if (seen.has(file) || !existsSync(file)) return false;
    seen.add(file);
    return importsOf(file).some((f) => reaches(f, seen));
  };
  const callers: string[] = [];
  const allFiles: string[] = [];
  const walk = (dir: string) => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (p.endsWith('.ts')) {
        allFiles.push(p);
        const text = readFileSync(p, 'utf8');
        const fromAi = [...text.matchAll(/^\s*import\s+(?!type\b)\{([^}]*)\}\s+from\s+'ai'/gm)].map((m) => m[1]).join(',');
        if (CALLS.test(fromAi)) callers.push(p);
      }
    }
  };
  walk(src);
  assert.ok(callers.length >= 5, `found the SDK callers (${callers.length})`);
  // A helper that only runs inside its importers' calls (object-via-tool,
  // handed a model the registry built) is covered when every importer is.
  const importers = (file: string) => allFiles.filter((f) => importsOf(f).includes(file));
  const covered = (file: string, depth = 0): boolean => {
    if (reaches(file)) return true;
    const by = importers(file);
    return depth < 3 && by.length > 0 && by.every((f) => covered(f, depth + 1));
  };
  const missing = callers.filter((f) => !covered(f)).map((f) => path.relative(src, f));
  assert.deepEqual(missing, []);
});
