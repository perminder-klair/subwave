// The run log's reporter (music/run-log.ts): each line goes out once, as the event
// sentinel under the controller and as the plain line from a shell; a step keeps
// the number the banner gave it; a problem is said once; a run that ends early
// says where and why, its cause the last error event.
//
// Run: npm test -- run-log-reporter

import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { EVENT_PREFIX } from '../src/music/tagger-progress.js';
import { MANAGED_ENV } from '../src/music/tagger-lock.js';
import { note, progress, resetRunLog, setRunLogSink } from '../src/music/run-log.js';

afterEach(() => setRunLogSink(null));

// What the console sink prints.
function printed(managed: boolean, fn: () => void): string[] {
  const lines: string[] = [];
  const { log } = console;
  const before = process.env[MANAGED_ENV];
  if (managed) process.env[MANAGED_ENV] = '1';
  else delete process.env[MANAGED_ENV];
  console.log = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); };
  try { fn(); } finally {
    console.log = log;
    if (before === undefined) delete process.env[MANAGED_ENV];
    else process.env[MANAGED_ENV] = before;
  }
  return lines;
}

// A run on a clock of its own, its lines captured.
function run() {
  const out: Array<{ kind: string; text: string; opts: object }> = [];
  setRunLogSink((kind, text, opts) => { out.push({ kind, text, opts }); });
  const r = resetRunLog();
  let t = Date.now();
  r.now = () => t;
  return { r, out, texts: () => out.map(l => l.text), tick: (ms: number) => { t += ms; } };
}

const oneStep = () => {
  const r = resetRunLog();
  r.plan('Tagging run', [{ id: 'walk', title: 'Read the music library' }], []);
  r.step('walk').start({ runsOn: 'music server at music.local' }).done({ summary: '3 tracks read' });
};

test('under the controller every line is one event sentinel, its indentation kept; from a shell, one plain line', () => {
  const managed = printed(true, oneStep);
  for (const l of managed) assert.ok(l.startsWith(EVENT_PREFIX), `a plain line leaked: ${l}`);
  const texts = managed.map(l => JSON.parse(l.slice(EVENT_PREFIX.length)).text as string);
  assert.deepEqual(texts.slice(0, 4), ['━━ Tagging run · 1 step', '    1. Read the music library', '▶ [1/1] Read the music library', '    Runs on : music server at music.local']);
  assert.match(texts[4], /^✔ \[1\/1\] Read the music library — 3 tracks read · 0 s$/);
  assert.equal(JSON.parse(managed[4].slice(EVENT_PREFIX.length)).kind, 'success');
  assert.deepEqual(printed(false, oneStep), texts);
});

test('every planned step keeps its number, run or skipped, and is said to start once', () => {
  const { r, out, texts } = run();
  r.plan('Tagging run', [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }, { id: 'c', title: 'C' }], []);
  r.step('a').start().start().done({ summary: 'fine' });
  r.step('b').start().skip('nothing to do');
  r.step('c').done({ summary: 'none', outcome: 'failed' });
  r.finish({ headline: '', library: '' });
  const t = texts();
  assert.deepEqual(t.filter(l => /^\S+ \[/.test(l)), ['▶ [1/3] A', '✔ [1/3] A — fine · 0 s', '▶ [2/3] B', '▷ [2/3] B — skipped: nothing to do', '▶ [3/3] C', '✖ [3/3] C — none · 0 s']);
  assert.equal(out.find(l => l.text.startsWith('✖'))!.kind, 'error');
  assert.deepEqual(t.slice(-3), ['      ✔ [1] A · 0 s', '      ▷ [2] B · skipped', '      ✖ [3] C · 0 s']);
  assert.equal(r.open, false);
});

test('a problem is said once and counted; a hold always goes out, with its fields', () => {
  const { r, out, texts } = run();
  r.step('x').start();
  r.problem('error', 'It broke.');
  r.problem('error', 'It broke.');
  const hold = { hold: true, replaced: { bySize: 1, byChangeTime: 2 } };
  r.problem('warning', 'On hold.', hold);
  r.problem('warning', 'On hold.', hold);
  assert.equal(texts().filter(l => l === '✖ It broke.').length, 1);
  const held = out.filter(l => l.text === '⚠ On hold.');
  assert.equal(held.length, 2);
  assert.deepEqual(held[0], { kind: 'warning', text: '⚠ On hold.', opts: hold });
  r.finish({ headline: '', library: '' });
  assert.ok(texts().includes('      ✖ It broke. (2 times)'), texts().join('\n'));
  assert.equal(out.filter(l => 'hold' in l.opts).length, 2, 'the summary does not hold a second time');
});

test('a run that ends early closes its step, names the ones it never reached, and its cause is the last error', () => {
  const { r, out, texts } = run();
  r.plan('Tagging run', [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }], []);
  r.step('a').start();
  assert.equal(r.open, true);
  r.stopped('The music server is gone.');
  r.stopped('A second call says nothing.');
  assert.deepEqual(texts().slice(4), [
    '✖ [1/2] A — stopped before the end · 0 s', '✖ The music server is gone.', '■ Stopped after 0 s',
    '    Step times :', '      ✖ [1] A · 0 s', '      ▷ [2] B · not reached', '    Warnings   : 1', '      ✖ The music server is gone.',
  ]);
  assert.equal(out.filter(l => l.kind === 'error').at(-1)!.text, '✖ The music server is gone.');
});

test('before the banner there is only the cause; a stop asked for is not an error', () => {
  const early = run();
  early.r.stopped('No embedding provider.');
  assert.deepEqual(early.texts(), ['✖ No embedding provider.']);
  const asked = run();
  asked.r.step('a', 'A').start();
  asked.r.stopped('Stopped.', 'warning');
  assert.deepEqual(asked.out.filter(l => l.kind === 'error'), []);
});

test('detail lines need no step; tuning lines need --verbose', async () => {
  const { debug } = await import('../src/music/run-log.js');
  const { texts } = run();
  note('a detail');
  debug('knnK=10');
  assert.deepEqual(texts(), ['    a detail']);
  resetRunLog(true);
  debug('knnK=10');
  assert.deepEqual(texts(), ['    a detail', '    knnK=10']);
});

test('a step prints about ten progress lines at most, whoever calls', () => {
  const { r, texts, tick } = run();
  r.step('walk').start();
  for (let n = 500; n <= 74_725; n += 500) { tick(470); r.step('walk').progressCount(n, 'tracks read', 74_725); }
  r.step('walk').done({ summary: '' });
  const walk = texts().filter(l => l.startsWith('  …')).length;
  assert.ok(walk >= 2 && walk <= 10, String(walk));
  r.step('tags').start();
  for (let n = 1; n <= 240; n++) { tick(2_300); progress(n, 240); }
  const tags = texts().filter(l => l.startsWith('  …')).length - walk;
  assert.ok(tags >= 8 && tags <= 10, String(tags));
});

test('a step that counts a second thing starts its count again', () => {
  const { r, texts, tick } = run();
  const s = r.step('details').start();
  tick(20_000);
  s.progress(900, 1_000);
  tick(20_000);
  s.progress(100, 500, 'original years');
  assert.deepEqual(texts().slice(1), ['  … 900/1,000 done', '  … 100/500 original years']);
});
