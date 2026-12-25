// The pure rules of DJ Doc's chat (#2792): what is hidden from the model, which
// tools a small model is offered, which settings he can see, and how the
// conversation is handed back to him.
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createTempDir } from './test-utils/temp-dir.js';

process.env.STATE_DIR = createTempDir(path.join(tmpdir(), 'subwave-doctor-chat-policy-'));

const { redact, redactText } = await import('../src/doctor/chat/redact.js');
const { COMPACT_TOOLS, isCompactModel, planChat } = await import('../src/doctor/chat/tool-choice-policy.js');
const { SETTING_ROWS, readSetting, readSettings } = await import('../src/doctor/chat/settings-map.js');
const { LOOK_TOOLS, knowledgeFor, parsePicks, projectReport, scheduleRuns } = await import('../src/doctor/chat/look-tools.js');
const { CHAT_ACTIONS, chatAction } = await import('../src/doctor/chat/actions.js');
const { readSoFar, riskNow } = await import('../src/doctor/chat/press-policy.js');
const { historyFor, systemPrompt } = await import('../src/doctor/chat/prompt.js');
const { DEFAULTS } = await import('../src/settings/defaults.js');

const HINTS = [...CHAT_ACTIONS.map((a) => a.hint), ...LOOK_TOOLS.map((l) => l.hint)];
const plan = (question: string, page?: string, compact = true) => planChat({ compact, hints: HINTS, question, page });

test('a login inside a log line never reaches the model', () => {
  const line = 'fetch http://nav:4533/rest/stream?id=9&u=admin&t=0123abc&s=salt&c=x failed; http://bob:hunter2@host/x; Authorization: Bearer abcdefgh1234; key sk-proj-abcdefghijklmnop1234';
  const out = redactText(line);
  for (const secret of ['0123abc', 'salt', 'hunter2', 'abcdefgh1234', 'abcdefghijklmnop', 'u=admin']) assert.ok(!out.includes(secret), secret);
  assert.match(out, /id=9/);
  assert.deepEqual(redact({ a: ['x?token=abc'], n: 3, z: null }), { a: ['x?token=[hidden]'], n: 3, z: null });
});

test('a login is hidden in or out of its header, and a track id or a title never is', () => {
  const basic = Buffer.from('admin:hunter2').toString('base64');
  for (const line of [`Authorization: Basic ${basic}`, `{"authorization":"Basic ${basic}"}`, `sent basic ${basic} twice`]) assert.ok(!redactText(line).includes(basic), line);
  const swt = `swt_0123456789abcdef_${'Ab3-'.repeat(8)}`;
  for (const secret of [`sk-ant-${'a1'.repeat(10)}`, 'gsk_abcdefghij0123456789', `AIza${'Sy0'.repeat(12)}`, swt]) assert.equal(redactText(`key ${secret}.`), 'key [hidden].');
  assert.doesNotMatch(redactText('bearer abcdefghij0123456789'), /abcdef/);
  for (const kept of ['sk3FQ9aLmZ0PwT7uYbN4cE', 'pkA8dK2LmZ0PwT7uYbN4cE', 'rk00000000000000000000', 'Basic Instinct', 'Basic Pleasure Model', 'Basic Necessities', 'Bearer Of Bad News']) assert.equal(redactText(kept), kept);
});

test('what he has read decides whether an at-once action waits', () => {
  const tools = new Set(LOOK_TOOLS.map((l) => l.hint.name));
  const listeners = new Set(LOOK_TOOLS.filter((l) => l.listenerWords).map((l) => l.hint.name));
  assert.deepEqual([...listeners].sort(), ['booth_log', 'listener_requests', 'why_picked']);
  const after = (...used: string[]) => readSoFar(chatOf([msg('assistant', ...used.map((tool) => ({ type: 'look', step: 0, tool, state: 'done' })))]), listeners, tools);
  const risks = (read: ReturnType<typeof after>) => ['queue_track', 'take_note', 'skip_track'].map((n) => { const a = chatAction(n)!; return riskNow(a.risk, a.pressAfter, read); });
  assert.deepEqual(risks(after()), ['now', 'now', 'confirm']);
  assert.deepEqual(risks(after('queue_track', 'take_note')), ['now', 'now', 'confirm'], 'his own actions are not reading');
  assert.deepEqual(risks(after('search_library')), ['now', 'confirm', 'confirm']);
  assert.deepEqual(risks(after('listener_requests')), ['confirm', 'confirm', 'confirm']);
  for (const a of CHAT_ACTIONS) if (a.risk === 'now') assert.ok(a.pressAfter, `${a.hint.name} says what makes it wait`);
});

test('a small model gets a few tools that fit the question; a capable one gets them all', () => {
  assert.equal(plan('anything', undefined, false).tools.length, HINTS.length);
  const why = plan('Why did it play that song?');
  assert.equal(why.tools.length, COMPACT_TOOLS);
  assert.ok(why.tools.includes('why_picked'));
  assert.ok(why.tools.includes('health_report') && why.tools.includes('on_air') && why.tools.includes('propose_fix'));
  assert.ok(plan('hello', '/admin/shows/schedule').tools.includes('shows'), 'the open page counts');
  assert.ok(why.maxSteps < plan('x', undefined, false).maxSteps);
  assert.equal(isCompactModel('ollama:qwen3:8b', 'ollama', 16384), true);
  assert.equal(isCompactModel('ollama:qwen3:32b', 'ollama', 16384), false);
  assert.equal(isCompactModel('ollama:qwen3:32b', 'ollama', 4096), true);
  assert.equal(isCompactModel('anthropic:claude-sonnet-5', 'anthropic', undefined), false);
});

test('every setting he can see is a real one, and none can hold a secret', () => {
  for (const row of SETTING_ROWS) {
    assert.notEqual(readSetting(DEFAULTS, row.key), undefined, `${row.key} is not in the defaults`);
    assert.doesNotMatch(row.key, /key|password|secret|token(?!Cap|s\b)|Url|URL|\.url|header|params|soul|prompt|username/, row.key);
  }
  assert.equal(new Set(SETTING_ROWS.map((r) => r.key)).size, SETTING_ROWS.length);
  const stored = { ...DEFAULTS, llm: { ...DEFAULTS.llm, apiKey: 'sk-leak' }, privacy: { password: 'hunter2' } };
  assert.doesNotMatch(JSON.stringify(readSettings(stored)), /sk-leak|hunter2/);
  assert.deepEqual(readSettings(DEFAULTS, 'crossfade').map((r) => r.key).sort(), ['crossfadeDuration', 'transitions.equalPowerCrossfade']);
  assert.equal(readSettings(DEFAULTS, 'zzz').length, readSettings(DEFAULTS).length, 'no match shows everything');
});

test('pick notes are read newest first, and an unknown track has none', () => {
  const log = [
    '2026-12-20T10:00:00.000Z\tagent\tMassive Attack — Teardrop\tSlow opener after the news',
    'half a line',
    '2026-12-20T10:05:00.000Z\tpool\tPortishead — Roads\tkeeps the mood',
    '',
  ].join('\n');
  assert.deepEqual(parsePicks(log).map((p) => p.track), ['Portishead — Roads', 'Massive Attack — Teardrop']);
  assert.equal(parsePicks(log, 'teardrop')[0].reason, 'Slow opener after the news');
  assert.deepEqual(parsePicks(log, 'bjork'), []);
});

test('the health report keeps active problems, failures first, with their fix', () => {
  const { data, card } = projectReport({
    t: '2026-12-20T10:00:00.000Z', counts: { ok: 1, warn: 1, fail: 1, skip: 0 },
    sections: [{ name: 'Mixer', findings: [
      { label: 'mounts', status: 'ok' }, { label: 'jingles', status: 'warn', detail: 'none' },
      { label: 'old one', status: 'warn', dismissed: true },
      { label: 'mixer', status: 'fail', detail: 'offline', fix: { id: 'restart-mixer', label: 'Restart mixer' } },
    ] }],
  });
  const { problems, fine } = data as any;
  assert.deepEqual(problems.map((p: any) => [p.label, p.fixId]), [['mixer', 'restart-mixer'], ['jingles', undefined]]);
  assert.deepEqual(fine, ['Mixer: mounts']);
  assert.equal(card?.kind === 'health' && card.findings.length, 2);
});

test('a schedule day reads as runs, and a deleted show leaves no run', () => {
  const day = [...Array(6).fill('a'), ...Array(3).fill(null), ...Array(2).fill('gone'), ...Array(13).fill('b')];
  assert.deepEqual(scheduleRuns(day, (id) => ({ a: 'Night', b: 'Day' } as Record<string, string>)[id]), ['00:00–06:00 Night', '11:00–24:00 Day']);
  assert.ok(knowledgeFor('daily token budget')[0].title.startsWith('Daily token budget'));
});

const chatOf = (messages: any[]) => ({ id: 'abcdefgh', title: 't', createdAt: '', updatedAt: '', messages }) as any;
const msg = (role: string, ...parts: any[]) => ({ id: 'm', role, at: '', status: 'done', parts });
const say = (text: string) => ({ type: 'text', step: 0, text });

test('the conversation goes back as turns, newest kept, never two of a role in a row', () => {
  const chat = chatOf([
    msg('user', say('one')), msg('assistant'), msg('user', say('two')), msg('assistant', say('b'), { type: 'look' }, say('c')), msg('user', say('three')),
  ]);
  assert.deepEqual(historyFor(chat, 1000), [
    { role: 'user', content: 'one\n\ntwo' }, { role: 'assistant', content: 'b\n\nc' }, { role: 'user', content: 'three' },
  ]);
  assert.deepEqual(historyFor(chat, 9), [{ role: 'user', content: 'three' }], 'an answer with no question before it is dropped');
  assert.deepEqual(historyFor(chat, 1), [{ role: 'user', content: 'three' }], 'the question always fits');
});

test('he is told what became of his cards', () => {
  const chat = chatOf([msg('assistant', { type: 'action', step: 0, action: { title: 'Restart the mixer', state: 'dismissed' } })]);
  const system = systemPrompt({ station: 'Test FM', clock: 'Thu 21:04', timezone: 'Europe/London', page: '/admin/dash', compact: false, model: 'ollama:x' }, chat);
  assert.match(system, /Restart the mixer: turned down by the operator/);
  assert.match(system, /\/admin\/dash/);
});
