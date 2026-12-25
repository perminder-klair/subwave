// DJ Doc's chat, the pure half: reading the stream, and the figure acting out
// what the message says he is doing.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { DoctorChatMessage, DoctorChatPart } from '../../../lib/schemas.generated';
import { docActing, openersFor } from './acting';
import { appendText, chatStreamReader } from './chat-events';

const message = (parts: DoctorChatPart[], over: Partial<DoctorChatMessage> = {}): DoctorChatMessage => ({
  id: 'm1', role: 'assistant', at: '2026-12-24T10:00:00Z', status: 'running', parts, ...over,
});
const rest = { mood: 'content' as const, line: 'Levels are clean.' };
const card = (state: 'proposed' | 'running' | 'done' | 'failed'): DoctorChatPart => ({ type: 'action', step: 0, action: {
  id: 'a1', name: 'propose_fix', title: 'Restart the mixer', detail: '', risk: 'confirm', state, params: {}, at: '', expiresAt: '',
} });

test('events split across chunks are read once each, and keep-alives are skipped', () => {
  const read = chatStreamReader();
  assert.deepEqual(read(': still here\n\nevent: text\nda'), []);
  const got = read('ta: {"messageId":"m1","step":0,"append":"hi"}\n\nevent: end\ndata: {}\n\nevent: message\ndata: {bad\n\n');
  assert.deepEqual(got.map((e) => e.event), ['text', 'end']);
});

test('text lands on its own step, and never on another answer', () => {
  const m = message([{ type: 'text', step: 0, text: 'one' }, { type: 'text', step: 1, text: 'two' }]);
  const next = appendText(m, { messageId: 'm1', step: 1, append: '!' });
  assert.deepEqual(next?.parts.map((p) => (p.type === 'text' ? p.text : '')), ['one', 'two!']);
  assert.equal(appendText(m, { messageId: 'other', step: 1, append: '!' }), m);
  assert.equal(appendText(null, { messageId: 'm1', step: 1, append: '!' }), null);
});

test('he turns to what he is doing, and to the card that waits for a press', () => {
  const looking: DoctorChatPart = { type: 'look', step: 0, id: 'l1', tool: 'search_library', label: 'Digging through the crates', act: 'crate', state: 'running' };
  assert.deepEqual(docActing(message([looking]), rest), { mood: 'curious', lookAt: '[data-doc-look="l1"]', doing: 'digging through the crates' });
  assert.equal(docActing(message([{ ...looking, state: 'done' }, { type: 'text', step: 1, text: 'x' }]), rest).mood, 'onair');
  assert.equal(docActing(message([looking], { waiting: true }), rest).mood, 'sleepy');
  assert.equal(docActing(message([card('proposed')], { status: 'done' }), rest).lookAt, '[data-doc-look="a1"]');
  assert.equal(docActing(message([card('done')], { status: 'done' }), rest).mood, 'happy');
  assert.equal(docActing(message([], { status: 'failed' }), rest).mood, 'dizzy');
  assert.deepEqual(docActing(null, rest), { mood: 'content', lookAt: null, doing: rest.line });
});

test('he offers questions that fit the page', () => {
  assert.notDeepEqual(openersFor('/admin/shows/schedule'), openersFor('/admin/debug'));
  assert.ok(openersFor('/admin/nowhere').length > 0);
});
