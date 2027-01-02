// The run log's lines in the Library page's log box (lib/runLogLine.ts): a line
// of the controller's run log carries its own mark, so the box adds no emoji for
// its kind, and a plain event still gets one.
//
// Run: `npm test -- lib/runLogLine`.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { carriesOwnMark, isRunLogHeading } from './runLogLine';

test('a run-log line carries its own mark or indentation', () => {
  for (const line of [
    '━━ Tagging run · 9 steps',
    '▶ [3/9] Build similarity vectors with bge-m3',
    '    Runs on : embeddings bge-m3 at embed.local:8090',
    '  … 25/29 done',
    '✔ [3/9] Build similarity vectors with bge-m3 — 29 vectors built · 37 s',
    '⚠ [4/9] Tag moods with qwen3 — 27 tagged, 2 failed · 3 LLM calls · 1 min 4 s',
    '✖ The library could not be read.',
    '▷ [5/9] Spread moods to similar tracks — skipped: no new track is left without moods',
    '■ Finished in 4 min 11 s',
  ]) assert.equal(carriesOwnMark(line), true, line);
  assert.equal(carriesOwnMark('Audio engine: sidecar'), false, 'a plain event keeps its kind emoji');
});

test('headers and the opening and closing lines are headings; detail is not', () => {
  assert.equal(isRunLogHeading('▶ [3/9] Read the music library'), true);
  assert.equal(isRunLogHeading('━━ Tagging run · 9 steps'), true);
  assert.equal(isRunLogHeading('■ Finished in 4 min 11 s'), true);
  assert.equal(isRunLogHeading('    Runs on : music server'), false);
  assert.equal(isRunLogHeading('✔ [3/9] done'), false);
});

test('the controller recognises the same lines', () => {
  const re = (path: string) => /const OWN_MARK_RE = (.*);/.exec(readFileSync(new URL(path, import.meta.url), 'utf8'))?.[1];
  assert.ok(re('./runLogLine.ts'));
  assert.equal(re('./runLogLine.ts'), re('../../controller/src/music/tagger-progress.ts'));
});
