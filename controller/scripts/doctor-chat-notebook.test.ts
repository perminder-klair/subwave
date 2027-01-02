// DJ Doc's notebook, and when he taps the glass (#2792).
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(path.join(tmpdir(), 'subwave-doctor-notebook-'));
process.env.STATE_DIR = stateRoot;
const file = path.join(stateRoot, 'doctor-notebook.json');

const book = await import('../src/doctor/chat/notebook.js');
const { DOCTOR_NOTES_MAX, doctorNoteSchema } = await import('../src/schemas/doctor-chat.js');
const { systemPrompt } = await import('../src/doctor/chat/prompt.js');
const { glassNote } = await import('../src/doctor/chat/glass-policy.js');
const { planChat } = await import('../src/doctor/chat/tool-choice-policy.js');

test('notes last a restart, are not written twice, and can be edited and deleted', async () => {
  const a = await book.addNote({ text: 'Sunday mornings stay quiet.', by: 'doc' });
  assert.equal((await book.addNote({ text: 'sunday  mornings stay quiet.', by: 'doc' })).id, a.id);
  await book.addNote({ text: 'The mixer runs on a Pi.', by: 'operator' });
  book.reloadNotebookForTest();
  assert.equal((await book.listNotes()).length, 2);
  assert.equal((await book.editNote(a.id, { text: 'Sundays stay quiet.', by: 'operator' }))?.by, 'operator');
  assert.equal((await book.listNotes())[0].text, 'Sundays stay quiet.', 'newest first');
  assert.equal(await book.deleteNote(a.id), true);
  assert.equal(await book.deleteNote(a.id), false);
  assert.equal(await book.editNote(a.id, { text: 'x', by: 'operator' }), null);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).length, 1);
});

test('a key told to him is not kept, and a full notebook says so', async () => {
  const n = await book.addNote({ text: 'Navidrome is http://nav/rest/ping?u=admin&t=deadbeef', by: 'doc' });
  assert.doesNotMatch(n.text, /deadbeef/);
  for (let i = (await book.listNotes()).length; i < DOCTOR_NOTES_MAX; i++) await book.addNote({ text: `note ${i}`, by: 'operator' });
  await assert.rejects(book.addNote({ text: 'one more', by: 'doc' }), /full/);
  assert.equal(doctorNoteSchema.safeParse({ text: '   ' }).success, false);
});

test('an unreadable notebook is set aside, never written over', async () => {
  writeFileSync(file, '{ torn');
  book.reloadNotebookForTest();
  assert.deepEqual(await book.listNotes(), []);
  await book.addNote({ text: 'fresh', by: 'doc' });
  const aside = readdirSync(stateRoot).filter((f) => f.startsWith('doctor-notebook.json.'));
  assert.equal(aside.length, 1);
  assert.equal(readFileSync(path.join(stateRoot, aside[0]), 'utf8'), '{ torn');
});

test('the notebook reaches his prompt, the newest first when room is short', () => {
  const chat = { id: 'x', title: '', createdAt: '', updatedAt: '', messages: [] };
  const ctx = { station: 'S', clock: 'now', timezone: 'UTC', compact: true, model: 'm' };
  const notes = Array.from({ length: 10 }, (_, i) => ({ id: String(i), text: `${i} ${'x'.repeat(300)}`, by: 'doc' as const, at: '' }));
  const prompt = systemPrompt(ctx, chat, notes);
  assert.match(prompt, /- 0 x/);
  assert.doesNotMatch(prompt, /- 9 x/);
  assert.doesNotMatch(systemPrompt(ctx, chat), /notebook, facts/);
});

test('he is told what his earlier answers were built on', () => {
  const look = (tool: string, state: 'done' | 'failed') => ({ type: 'look' as const, step: 0, id: tool, tool, label: '', act: 'mix' as const, state });
  const said = (id: string, parts: any[]) => ({ id, role: 'assistant' as const, at: '', status: 'done' as const, parts });
  const chat = { id: 'x', title: '', createdAt: '', updatedAt: '', messages: [
    said('1', [look('health_report', 'done'), look('shows', 'failed')]), said('2', []),
  ] };
  const prompt = systemPrompt({ station: 'S', clock: 'now', timezone: 'UTC', compact: false, model: 'm' }, chat);
  assert.match(prompt, /- answer 1: health_report\n- answer 2: no tools/);
});

const quiet = { now: 10_000_000, starve: { starved: false, since: null }, libraryLostAt: null, holds: [], budget: { mode: 'normal', day: '2026-12-25' }, report: null };

test('he taps only for something broken, and the worst first', () => {
  assert.equal(glassNote(quiet), null);
  const refused = { target: 'openai:x', kind: 'refused' as const, since: 1 };
  assert.match(glassNote({ ...quiet, holds: [refused] })!.id, /^refused-/);
  assert.match(glassNote({ ...quiet, holds: [refused], starve: { starved: true, since: 1 } })!.id, /^starved-/);
  assert.match(glassNote({ ...quiet, budget: { mode: 'hard', day: '2026-12-25' } })!.id, /^budget-2026/);
  assert.equal(glassNote({ ...quiet, budget: { mode: 'soft', day: '2026-12-25' } }), null);
});

test('a blip and an old report are not worth a tap', () => {
  assert.equal(glassNote({ ...quiet, starve: { starved: true, since: quiet.now - 5_000 } }), null);
  assert.equal(glassNote({ ...quiet, holds: [{ target: 'x', kind: 'failing', since: quiet.now - 60_000 }] }), null);
  const now = Date.parse('2026-12-25T12:00:00Z');
  assert.match(glassNote({ ...quiet, now, report: { t: '2026-12-25T04:17:00Z', fail: 2 } })!.text, /2 things broken/);
  assert.equal(glassNote({ ...quiet, now, report: { t: '2026-12-23T04:17:00Z', fail: 2 } }), null);
  assert.equal(glassNote({ ...quiet, now, report: { t: '2026-12-25T04:17:00Z', fail: 0 } }), null);
});

test('the same trouble keeps its id, so waving it away lasts', () => {
  const s = { ...quiet, starve: { starved: true, since: 1 } };
  assert.equal(glassNote(s)!.id, glassNote({ ...s, now: s.now + 600_000 })!.id);
  assert.notEqual(glassNote(s)!.id, glassNote({ ...s, starve: { starved: true, since: 2 } })!.id);
});

test('a small model offered an action is offered the look-up it needs', () => {
  const hints = [
    { name: 'a', core: true, words: [], pages: [] }, { name: 'b', core: true, words: [], pages: [] }, { name: 'c', core: true, words: [], pages: [] },
    { name: 'queue', needs: 'search', words: ['queue'], pages: [] }, { name: 'search', words: [], pages: [] }, { name: 'other', words: [], pages: [] },
  ];
  assert.deepEqual(planChat({ compact: true, hints, question: 'queue some dub' }).tools.sort(), ['a', 'b', 'c', 'queue', 'search']);
});
