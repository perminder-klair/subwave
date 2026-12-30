// The run log's one wording module (music/run-log-format.ts): the shape of a
// step's lines, of the banner and of the closing block, what each step says it
// did, and that a problem names its cause and its fix without a credential.
//
// Run: npm test -- run-log-format

import assert from 'node:assert/strict';
import test from 'node:test';
import * as F from '../src/music/run-log-format.js';
import { carriesOwnMark, withoutMark } from '../src/music/tagger-progress.js';

const step = { n: 3, total: 9, title: 'Build similarity vectors with bge-m3' };

test('a step header is one block: task, where it runs, scope', () => {
  assert.deepEqual(F.headerLines({ ...step, runsOn: 'embeddings bge-m3 at embed.local:8090', scope: '29 tracks' }), [
    '▶ [3/9] Build similarity vectors with bge-m3',
    '    Runs on : embeddings bge-m3 at embed.local:8090',
    '    Scope   : 29 tracks',
  ]);
  assert.deepEqual(F.headerLines(step), ['▶ [3/9] Build similarity vectors with bge-m3'], 'nothing to say leaves the line out');
});

test('a skipped step keeps its number and says why; progress is a count, with a name for a second series', () => {
  assert.equal(F.skipLine({ ...step, reason: 'every track already has one' }), '▷ [3/9] Build similarity vectors with bge-m3 — skipped: every track already has one');
  assert.equal(F.progressLine(1500, 74_725), '  … 1,500/74,725 done');
  assert.equal(F.progressLine(25, 500, 'original years'), '  … 25/500 original years');
  assert.equal(F.progressCountLine(7_500, 'tracks read'), '  … 7,500 tracks read');
});

test('the result line carries the outcome mark, the counts and a plain duration', () => {
  const line = (outcome: F.Outcome, ms: number) => F.resultLine({ ...step, outcome, summary: '29 vectors built', ms });
  assert.equal(line('ok', 37_000), '✔ [3/9] Build similarity vectors with bge-m3 — 29 vectors built · 37 s');
  assert.equal(line('partial', 64_000), '⚠ [3/9] Build similarity vectors with bge-m3 — 29 vectors built · 1 min 4 s');
  assert.equal(line('failed', 7_260_000), '✖ [3/9] Build similarity vectors with bge-m3 — 29 vectors built · 2 h 1 min');
  assert.match(line('ok', 120_000), / · 2 min$/);
});

test('progress is due every tenth of the total and at least 15 s apart, never for the last one', () => {
  const due = (done: number, total: number | null, sinceLastMs: number, lastDone = 0) => F.progressDue({ done, total, lastDone, sinceLastMs });
  assert.equal(due(7_000, 74_725, 60_000), false, 'under a tenth');
  assert.equal(due(7_500, 74_725, 14_999), false, 'under 15 s');
  assert.equal(due(7_500, 74_725, 15_000), true);
  assert.equal(due(240, 240, 60_000, 200), false, 'the result line says the last one');
  assert.equal(due(50_000, null, 14_999), false);
  assert.equal(due(50_000, null, 15_000), true, 'no total known: time alone');
});

test('the banner numbers every step and names the machines once', () => {
  assert.deepEqual(F.bannerLines({ title: 'Tagging run', steps: ['Read the music library', 'Tag moods with qwen3'], machines: ['music server at music.local:4533', 'LLM qwen3 at llm.local:11434'] }), [
    '━━ Tagging run · 2 steps',
    '    1. Read the music library',
    '    2. Tag moods with qwen3',
    '    Machines : music server at music.local:4533 · LLM qwen3 at llm.local:11434',
  ]);
});

test('the closing block: total time, step times by name, library, warnings with their count', () => {
  const steps: Parameters<typeof F.summaryLines>[0]['steps'] = [
    { n: 1, title: 'Read the music library', ms: 64_000, outcome: 'ok' },
    { n: 2, title: 'Tag moods', ms: null, outcome: 'skipped' },
    { n: 3, title: 'Analyse the audio', ms: null, outcome: null },
  ];
  assert.deepEqual(F.summaryLines({
    totalMs: 251_000, headline: '29 tracks tagged', steps: steps.slice(0, 2), library: '74,725 tracks tagged',
    warnings: [{ line: '⚠ One.', times: 1 }, { line: '✖ Two.', times: 3 }],
  }), [
    '■ Finished in 4 min 11 s — 29 tracks tagged',
    '    Step times :',
    '      ✔ [1] Read the music library · 1 min 4 s',
    '      ▷ [2] Tag moods · skipped',
    '    Library    : 74,725 tracks tagged',
    '    Warnings   : 2',
    '      ⚠ One.',
    '      ✖ Two. (3 times)',
  ]);
  const stopped = F.summaryLines({ stopped: true, totalMs: 1_000, headline: '', steps, library: '', warnings: [] });
  assert.equal(stopped[0], '■ Stopped after 1 s');
  assert.equal(stopped.at(-1), '      ▷ [3] Analyse the audio · not reached');
  const many = F.summaryLines({ totalMs: 0, headline: '', steps: [], library: '', warnings: Array.from({ length: 23 }, (_, i) => ({ line: `⚠ ${i}`, times: 1 })) });
  assert.equal(many[1], '    Warnings   : 23');
  assert.equal(many.at(-1), '      … 3 more above');
});

test('no line shows more of an address than its host, wherever the address came from', () => {
  assert.equal(F.hostOf('http://dj:hunter2@music.local:4533/rest?auth=abc'), 'music.local:4533');
  assert.equal(F.hostOf('music.local:4533'), null, 'not a URL: nothing shown, rather than guessed at');
  assert.equal(F.hostOf(''), null);
  // What fetch throws for a URL with a password in it.
  const error = 'Request cannot be constructed from a URL that includes credentials: http://dj:hunter2@llm.local:8080/v1/chat?key=abc';
  for (const line of [
    F.problemLine('error', error), F.detailLine(error), F.skipLine({ ...step, reason: error }),
    F.resultLine({ ...step, outcome: 'failed', summary: error, ms: 0 }), ...F.headerLines({ ...step, runsOn: error, scope: error }).slice(1),
    F.musicServerProblem('music server', 0, error), F.embeddingProblem('embeddings', error), F.embeddingPreflightProblem('embeddings', error),
  ]) {
    assert.doesNotMatch(line, /hunter2|dj:|key=|\/v1/, line);
    assert.match(line, /llm\.local:8080/, line);
  }
});

test('a problem is one line, and names a fix', () => {
  assert.equal(F.problemLine('warning', 'first\n  second'), '⚠ first second');
  assert.equal(F.shorten('x'.repeat(300)).length, 160);
  assert.match(F.musicServerProblem('music server at music.local:4533', 43, 'fetch failed'),
    /^The library could not be read from the music server at music\.local:4533 \(fetch failed\) after 43 tracks, so nothing was removed\. Check that .* then start the run again\.$/);
  assert.match(F.embeddingPreflightProblem('embeddings x', null), /none is set up\. Turn embeddings on/);
  assert.match(F.embeddingPreflightProblem('embeddings bge-m3 at embed.local', 'boom'), /embeddings bge-m3 at embed\.local did not give a usable answer \(boom\)\. Check that/);
});

test('fetching details: named by its switches, scoped by what is owed, and a refused key is not a count of none', () => {
  assert.equal(F.enrichTitle({ lastfm: true, lyrics: true, years: true, discogs: false }), 'Fetch Last.fm tags, lyrics and original release years');
  assert.equal(F.enrichTitle({ lastfm: false, lyrics: false, years: false, discogs: false }), 'Fetch track details');
  assert.equal(F.enrichScope({ lastfm: true, lyrics: true, tracks: 29, trackTags: 0, years: 1, discogs: null, pool: 74_725 }),
    '29 tracks for Last.fm tags and lyrics, 1 track for an original release year, out of 74,725 in the library');
  const none = { asked: 0, found: 0, discogs: 0, notFound: 0, errors: 0 };
  assert.equal(F.enrichSummary({ lastfm: { found: 11, of: 29, refused: false }, lyrics: { found: 0, of: 29 }, years: { ...none, asked: 5, found: 2, notFound: 1, errors: 2 }, discogs: { matched: 1, albums: 2 } }),
    'Last.fm tags for 11 of 29 tracks, lyrics for 0 of 29 tracks, original years for 2 of 5 tracks, 2 lookups failed (tried again after 1 hour, 1 day, then every 7 days), Discogs genres and styles for 1 of 2 albums');
  assert.equal(F.enrichSummary({ lastfm: { found: 0, of: 29, refused: true }, lyrics: null, years: none, discogs: null }), 'Last.fm tags skipped (the API key was refused)');
  assert.deepEqual(F.yearsResult({ asked: 5, found: 2, discogs: 1, notFound: 3, errors: 0 }), { summary: '2 of 5 found (1 from Discogs), 3 not found', outcome: 'ok' });
  assert.equal(F.yearsResult({ asked: 5, found: 0, discogs: 0, notFound: 0, errors: 5 }).outcome, 'failed');
});

test('tagging: tracks the LLM was never asked about are left, not failed', () => {
  const r = (o: Partial<Parameters<typeof F.tagResult>[0]>) => F.tagResult({ asked: 10, tagged: 0, untaggable: 0, failed: 0, calls: 1, ...o });
  assert.deepEqual(r({ tagged: 9, untaggable: 1 }), { summary: '9 tagged, 0 failed, 1 the model could not tell · 1 LLM call', outcome: 'ok' });
  assert.deepEqual(r({ tagged: 4, failed: 2, calls: 3 }), { summary: '4 tagged, 2 failed, 4 left for the next run · 3 LLM calls', outcome: 'partial' });
  assert.equal(r({ calls: 0 }).outcome, 'failed', 'an LLM that is down tagged nothing');
  assert.equal(F.tagScope({ asked: 5, newTracks: 5 }), '5 tracks to ask the LLM about');
  assert.match(F.tagScope({ asked: 5, newTracks: 40 }), /, chosen from 40 new ones/);
  assert.equal(F.spreadSummary({ considered: 12, spread: 5, byLlm: 3, rounds: 2 }), '5 of 12 tracks got moods from similar tracks, 3 from asking the LLM again (2 rounds), 4 still without');
});

test('the audio analysis is one result over its passes', () => {
  const none = { analyzed: 0, failed: 0, scope: 0 };
  assert.deepEqual(F.analysisResult(none), { summary: 'every track is already measured', outcome: 'ok' });
  assert.deepEqual(F.analysisResult({ analyzed: 28, failed: 1, scope: 29, wholeFile: { analyzed: 40, failed: 0, scope: 40 }, tailRetake: { analyzed: 2, failed: 0, scope: 2 } }), {
    summary: '28 tracks analysed, 1 failed, loudness and silence at both ends: 40 done, 0 failed, endings measured again: 2 done, 0 failed', outcome: 'partial',
  });
  assert.equal(F.analysisResult({ analyzed: 0, failed: 3, scope: 3 }).outcome, 'failed');
});

test('energies: only the switches that are on are named', () => {
  assert.equal(F.energySummary({ scope: 40, corrected: 6, agreed: 30, undecided: 4 }), 'copied from similar tracks: 6 of 40 corrected, 30 confirmed, 4 kept (the audio is not clear-cut)');
  assert.equal(F.energySummary({ scope: 0, corrected: 0, agreed: 0, undecided: 0, fillScope: 0, filled: { high: 0, medium: 0, low: 0 }, overruleScope: 9, overruled: 2 }),
    'none copied from similar tracks to check; none missing; from the LLM: 2 of 9 changed where the audio clearly says otherwise');
});

test('replaced files: one line, whatever the walk found', () => {
  const read = { complete: true, futureDated: 0 };
  const line = (o: Partial<F.ReplacedCheck>) => F.replacedFilesLine({ walkedNothing: false, changeTimes: read, cleared: 0, accepted: 0, held: 0, ...o });
  assert.equal(line({}), 'Replaced files: none');
  assert.equal(line({ walkedNothing: true }), 'Replaced files: not checked (no track was read)');
  assert.equal(line({ cleared: 9, stems: { removed: 8, failed: 1 }, accepted: 5 }),
    'Replaced files: 9 found, their audio analysis is due again (8 stem sets dropped, 1 stem folder could not be removed); 5 accepted as they are, their audio analysis is kept');
  assert.equal(line({ held: 1_201 }), 'Replaced files: 1,201 found, on hold until you answer (see the warning)');
  assert.match(line({ changeTimes: null }), /^Replaced files: none · compared by file size only, because the change times could not be read/);
  assert.match(line({ changeTimes: { complete: false, futureDated: 2 } }), /only partly read, so the next run reads it again · 2 files dated in the future skipped/);
});

test('the library line counts the LLM once, whichever step asked it', () => {
  assert.equal(F.librarySummary({ tagged: 149, moods: 17, genres: 1, embedded: 149, bySource: { llm: 69, propagated: 4, 'uncertain-llm': 76, manual: 0 } }),
    '149 tracks tagged (145 by the LLM, 4 from similar tracks) · 149 with similarity vectors · 17 moods · 1 genre');
});

test('every shape starts with a run-log mark or indentation, and the mark comes off alone', () => {
  for (const line of [
    ...F.headerLines({ ...step, runsOn: 'y', scope: 'z' }), F.skipLine({ ...step, reason: 'y' }), F.progressLine(1, 2), F.detailLine('x'),
    F.resultLine({ ...step, outcome: 'ok', summary: 'y', ms: 0 }), F.problemLine('error', 'x'), F.problemLine('warning', 'x'),
    ...F.bannerLines({ title: 'x', steps: ['a'], machines: ['m'] }),
    ...F.summaryLines({ totalMs: 0, headline: '', steps: [], library: 'l', warnings: [{ line: '⚠ w', times: 1 }] }),
  ]) assert.ok(carriesOwnMark(line), line);
  assert.equal(carriesOwnMark('Audio engine: sidecar'), false);
  assert.equal(withoutMark(F.problemLine('warning', '12 tracks are on hold')), '12 tracks are on hold');
  assert.equal(withoutMark('Removal is on hold'), 'Removal is on hold');
});
