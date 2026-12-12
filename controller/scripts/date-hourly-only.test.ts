// The full calendar date is the hourly time check's alone (broadcast/
// date-policy.ts): a Greek station aired "Δευτέρα 30 Νοεμβρίου" in 12 links
// and a handoff greeting in one day because every prompt was handed it. Every
// other spoken writer gets the weekday; a skill whose subject is the date
// keeps it; and a date stated in an aired line never comes back through
// prompt memory (broadcast/date-phrases.ts).
// Run: npm test -- date-hourly-only
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { chatCompletionResponse } from './test-utils/llm.js';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(join(tmpdir(), 'subwave-date-hourly-'));
process.env.STATE_DIR = stateRoot;

const settings = await import('../src/settings.js');
const session = await import('../src/broadcast/session.js');
const { linkPrompt, stationIdPrompt, signoffPrompt, handoffGreetingPrompt } = await import('../src/llm/internal/prompts/scripts.js');
const { generateHourlyTime, generateIntro, generateAdLib, generateSaySuggestions } = await import('../src/llm/dj.js');
const { buildSituation } = await import('../src/skills/_agent.js');
const { buildSegmentTools, fetchSegmentData, withSkillDate } = await import('../src/llm/internal/tools/segment-tools.js');
const { englishDateLine } = await import('../src/llm/internal/prompts/context.js');
const { dateDetailFor, daysAgoText, fullDateText, releaseYearAgo, skillDateDetail, skillWantsFullDate, withPublishedAgo } = await import('../src/broadcast/date-policy.js');
const { findDatePhrases, stripDateSentences } = await import('../src/broadcast/date-phrases.js');
const { HOURLY_CHECK_STRIPPED, promptMemoryEntries, promptMemoryText, promptRecapEntries } = await import('../src/broadcast/prompt-memory.js');
const { queue } = await import('../src/broadcast/queue.js');

// Monday 30 November 2026, 14:20 at the station: a fixed clock.
const moment = () => ({
  at: '2026-11-30T13:20:00.000Z',
  date: { iso: '2026-11-30', dayOfWeek: 1, dayLabel: 'Monday', dayOfMonth: 30, monthLabel: 'November', season: 'autumn' },
  clock: { hhmm: '14:20', display: '14:20', isDark: false, isWeekend: false, isLateNight: false, isCommute: false, spokenDaypart: 'in the afternoon', spokenTime: 'twenty past two', spokenTimeOptions: ['twenty past two'] },
  time: { period: 'afternoon', vibe: 'steady' },
});
const persona = (language: string) => ({ id: `p_${language || 'en'}`, name: 'Niko', language });
// The day of the month, the month or the year: a weekday-only writer is never
// handed the year either (#2503).
const FULL_DATE = /\b30\b|November|\b2026\b/;

const prompts: string[] = [];
const realFetch = globalThis.fetch;
before(async () => {
  await settings.load();
  await settings.update({ llm: {
    provider: 'openai-compatible', model: 'date-fixture', baseUrl: 'http://date-fixture.invalid/v1', fallback: { enabled: false },
  } } as never);
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const host = new URL(String(input instanceof Request ? input.url : input)).hostname;
    if (host === 'api.open-meteo.com') return Response.json({ current: { temperature_2m: 9, weather_code: 0, is_day: 1 } });
    assert.equal(host, 'date-fixture.invalid', 'no live requests');
    const body = JSON.parse(String(init?.body));
    prompts.push(body.messages.map((m: any) => m.content).join('\n'));
    return chatCompletionResponse({ id: 'chatcmpl-date', message: { role: 'assistant', content: 'A fixture line.' },
      usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 } });
  }) as typeof fetch;
});
after(async () => {
  globalThis.fetch = realFetch;
  await new Promise(resolve => setTimeout(resolve, 1_100));
  await removeTempDir(stateRoot);
});

async function promptOf(run: () => Promise<unknown>): Promise<string> {
  prompts.length = 0;
  await run();
  assert.equal(prompts.length, 1);
  return prompts[0];
}

test('the policy: the hourly check and operator prompts get the full date, every other writer the weekday', () => {
  assert.equal(dateDetailFor('hourly-check'), 'full');
  assert.equal(dateDetailFor('operator'), 'full');
  for (const writer of ['link', 'intro', 'station-id', 'handoff', 'banter', 'programme', 'adlib', '', null, undefined]) {
    assert.equal(dateDetailFor(writer), 'weekday', String(writer));
  }
});

test('a link prompt names the weekday, never the day, month or year', () => {
  const english = linkPrompt({ context: moment(), persona: persona('English'), clockIsAirTime: true });
  assert.match(english, /^- Day: Monday\.$/m);
  assert.doesNotMatch(english, FULL_DATE);
});

test('idents, sign-offs and handoff greetings get the weekday alone', () => {
  for (const language of ['English', 'Greek']) {
    const speaker = persona(language);
    const other = { ...persona(language), id: 'p_other', name: 'Mara' };
    for (const prompt of [
      stationIdPrompt({ context: moment(), persona: speaker }),
      signoffPrompt({ personaOut: speaker, personaIn: other, context: moment() }),
      handoffGreetingPrompt({ personaIn: speaker, personaOut: other, context: moment() }),
    ]) {
      assert.match(prompt, /Day: Monday \(autumn\)/);
      assert.doesNotMatch(prompt, FULL_DATE, prompt);
    }
  }
});

test('a song intro and an ad-lib get the weekday alone', async () => {
  const track = { title: 'Harbour Lights', artist: 'The Invented Band' };
  const intro = await promptOf(() => generateIntro({ track, context: moment(), persona: persona('Greek') }));
  assert.match(intro, /Day: Monday \(autumn\)/);
  assert.doesNotMatch(intro, FULL_DATE);
  const adlib = await promptOf(() => generateAdLib({ instruction: 'say hello to the night shift', context: moment() }));
  assert.match(adlib, /Day: Monday \(autumn\)/);
  assert.doesNotMatch(adlib, FULL_DATE);
});

test('the hourly time check prompt carries the full date, the station year included (#2503)', async () => {
  const hourly = await promptOf(() => generateHourlyTime({ context: moment(), persona: persona('English') }));
  assert.match(hourly, /^Day: Monday, 30 November 2026 \(autumn\)$/m);
});

test('the prompt line and a skill\'s today are one full-date string', () => {
  assert.equal(fullDateText(moment().date), 'Monday, 30 November 2026');
  assert.equal(englishDateLine(moment().date, 'full'), `Day: ${fullDateText(moment().date)} (autumn)`);
  assert.equal(withSkillDate({ kind: 'curiosity', config: {} }, moment(), { items: [] }).today, fullDateText(moment().date));
  // Missing the day or month: no full date, and the line falls back to the weekday.
  const { dayOfMonth: _d, ...noDay } = moment().date;
  assert.equal(fullDateText(noDay), null);
  assert.equal(englishDateLine(noDay, 'full'), 'Day: Monday (autumn)');
  assert.equal('today' in withSkillDate({ kind: 'curiosity', config: {} }, { date: noDay }, { items: [] }), false);
});

test('the full date line takes the year from the station-zone day, and a context without one keeps day and month', () => {
  // 31 December at the station while the host clock is already in the new year.
  const eve = { ...moment().date, iso: '2026-12-31', dayLabel: 'Thursday', dayOfMonth: 31, monthLabel: 'December', season: 'winter' };
  assert.equal(englishDateLine(eve, 'full'), 'Day: Thursday, 31 December 2026 (winter)');
  const { iso: _none, ...noIso } = moment().date;
  assert.equal(englishDateLine(noIso, 'full'), 'Day: Monday, 30 November (autumn)');
  assert.equal(englishDateLine(moment().date, 'weekday'), 'Day: Monday (autumn)');
});

test('the operator\'s say suggestions, never spoken, keep the full date', async () => {
  // The fixture's reply is not the suggestions' JSON (a recovery call follows):
  // only the first prompt matters.
  prompts.length = 0;
  await generateSaySuggestions(moment()).catch(() => []);
  const say = prompts[0];
  assert.match(say, /Day: Monday, 30 November 2026 \(autumn\)/);
});

test('a skill whose subject is the date keeps it; any other skill and the director get the weekday', () => {
  const curiosity = { kind: 'curiosity', config: {} };
  const anniversary = { kind: 'album-anniversary', config: {} };
  const news = { kind: 'news', config: {} };
  assert.ok(skillWantsFullDate(curiosity));
  assert.ok(skillWantsFullDate(anniversary));
  assert.ok(!skillWantsFullDate(news));
  // The operator's frontmatter line wins either way.
  assert.ok(skillWantsFullDate({ kind: 'holidays', config: { fullDate: 'true' } }));
  assert.ok(!skillWantsFullDate({ kind: 'curiosity', config: { fullDate: 'false' } }));

  const fields = ['date', 'time'];
  const exempt = buildSituation(moment(), { contextFields: fields, date: skillDateDetail(curiosity) });
  assert.match(exempt, /Day: Monday, 30 November 2026 \(autumn\)/);
  const plain = buildSituation(moment(), { contextFields: fields, date: skillDateDetail(news) });
  assert.match(plain, /Day: Monday \(autumn\)/);
  assert.doesNotMatch(plain, FULL_DATE);
  const director = buildSituation(moment(), { contextFields: fields });
  assert.doesNotMatch(director, FULL_DATE);
});

test('a date-subject skill\'s tool data carries the date for the director; other skills\' data is untouched', () => {
  const items = { available: true, items: [{ year: 1950, text: 'An invented event.' }] };
  const dated = withSkillDate({ kind: 'curiosity', config: {} }, moment(), items);
  assert.equal(dated.today, 'Monday, 30 November 2026');
  assert.deepEqual(dated.items, [{ year: 1950, text: 'An invented event.', yearsAgo: 76 }]);
  assert.deepEqual(items.items, [{ year: 1950, text: 'An invented event.' }], 'the tool\'s own result is not mutated');
  assert.equal(withSkillDate({ kind: 'news', config: {} }, moment(), items), items);
  const failed = { error: 'timeout' };
  assert.equal(withSkillDate({ kind: 'curiosity', config: {} }, moment(), failed), failed);
});

test('the director\'s tool call hands a date-subject skill\'s result the date', async () => {
  const cap = (kind: string) => ({ kind, toolName: `${kind}_tool`, toolDesc: kind, config: {}, toolFn: async () => ({ available: true, items: [{ year: 1950 }] }) });
  const seen: Record<string, any> = {};
  const tools = buildSegmentTools(moment(), {}, [cap('curiosity'), cap('news')], { onResult: (kind, data) => { seen[kind] = data; } });
  await tools.curiosity_tool.execute({}, {} as never);
  await tools.news_tool.execute({}, {} as never);
  assert.equal(seen.curiosity.today, 'Monday, 30 November 2026');
  assert.equal(seen.curiosity.items[0].yearsAgo, 76);
  assert.equal('today' in seen.news, false);
});

test('a recent "on this day" item is placed in the past, never the future (#2503)', () => {
  const winter = { ...moment(), date: { ...moment().date, iso: '2026-12-07', dayLabel: 'Monday', dayOfMonth: 7, monthLabel: 'December', season: 'winter' } };
  const data = { available: true, items: [{ year: 2025, text: 'A championship is won.' }, { year: 2027, text: 'A typo.' }, { year: 'n/a', text: 'No year.' }] };
  const dated = withSkillDate({ kind: 'curiosity', config: {} }, winter, data);
  assert.equal(dated.today, 'Monday, 7 December 2026');
  assert.equal(dated.items[0].yearsAgo, 1);
  // A year after the station's, or no year at all, gets no count.
  assert.equal('yearsAgo' in dated.items[1], false);
  assert.equal('yearsAgo' in dated.items[2], false);
});

test('album-anniversary keeps its own years and gets no second count; a tool\'s own today and count are kept', () => {
  // A seeded copy counting from the host clock (UTC already in 2027, the
  // station still on 31 December 2026): its `years` is the count, and a
  // `yearsAgo` from the station year beside it would disagree.
  const eve = { ...moment(), date: { ...moment().date, iso: '2026-12-31', dayLabel: 'Thursday', dayOfMonth: 31, monthLabel: 'December', season: 'winter' } };
  const anniversary = withSkillDate({ kind: 'album-anniversary', config: {} }, eve, { available: true, album: 'A', artist: 'B', years: 25, releasedYear: 2002 });
  assert.equal('yearsAgo' in anniversary, false);
  assert.equal(anniversary.years, 25);
  assert.equal(anniversary.today, 'Thursday, 31 December 2026');
  // A result with a release year and no count of its own gets one.
  const bare = withSkillDate({ kind: 'album-anniversary', config: {} }, moment(), { available: true, releasedYear: 2001 });
  assert.equal(bare.yearsAgo, 25);
  const own = withSkillDate({ kind: 'curiosity', config: {} }, moment(), { today: '2026-11-30', items: [{ year: 2000, yearsAgo: 26 }] });
  assert.equal(own.today, '2026-11-30');
  assert.equal(own.items[0].yearsAgo, 26);
  // Another skill whose data has years is not counted.
  const news = { available: true, items: [{ year: 2000 }] };
  assert.equal(withSkillDate({ kind: 'news', config: {} }, moment(), news), news);
  // An operator's fullDate skill gets the dated `today` but no per-kind count.
  const custom = withSkillDate({ kind: 'holidays', config: { fullDate: 'true' } }, moment(), { items: [{ year: 2000 }] });
  assert.equal(custom.today, 'Monday, 30 November 2026');
  assert.equal('yearsAgo' in custom.items[0], false);
});

test('the direct (pool) path hands a date-subject skill\'s result the date too (#2503)', async () => {
  const cap = (kind: string) => ({ kind, toolName: `${kind}_tool`, toolDesc: kind, config: {}, toolFn: async () => ({ available: true, items: [{ year: 2025 }] }) });
  const curiosity = await fetchSegmentData(cap('curiosity'), moment(), {});
  assert.equal(curiosity.today, 'Monday, 30 November 2026');
  assert.equal(curiosity.items[0].yearsAgo, 1);
  const news = await fetchSegmentData(cap('news'), moment(), {});
  assert.equal('today' in news, false);
  const failing = { kind: 'curiosity', config: {}, toolFn: async () => { throw new Error('boom'); } };
  assert.deepEqual(await fetchSegmentData(failing, moment(), {}), { error: 'boom' });
});

test('a feed item keeps its published day and gains how long ago it was, from the station day (#2513)', () => {
  const headlines = {
    headlines: [
      { title: 'Today', published: '2026-11-30' },
      { title: 'Yesterday', published: '2026-11-29' },
      { title: 'Across a month', published: '2026-10-31' },
      { title: 'Across a year', published: '2025-11-30' },
      { title: 'Ahead of our clock', published: '2026-12-01' },
      { title: 'A moment, not a day', published: '2026-11-29T10:00:00Z' },
      { title: 'Undated' },
      { title: 'Its own', published: '2026-11-01', publishedAgo: 'a while back' },
    ],
  };
  const dated = withSkillDate({ kind: 'news', config: {} }, moment(), headlines);
  assert.deepEqual(dated.headlines.map((h: { publishedAgo?: string }) => h.publishedAgo ?? null), [
    'today', '1 day ago', '30 days ago', '365 days ago', null, null, null, 'a while back',
  ]);
  assert.equal(dated.headlines[1].published, '2026-11-29', 'the absolute day stays beside it');
  assert.equal('today' in dated, false, 'a weekday-only skill is still handed no year');
  assert.equal('publishedAgo' in headlines.headlines[0], false, 'the tool\'s own result is not mutated');
  // No station day, no count; and data without headlines is returned as it came.
  assert.equal(withPublishedAgo(headlines, undefined), headlines);
  const plain = { available: true, items: [{ published: '2026-11-29' }] };
  assert.equal(withSkillDate({ kind: 'news', config: {} }, moment(), plain), plain);
  assert.equal(daysAgoText('2026-03-01', '2026-03-02'), '1 day ago', 'across a month end');
  assert.equal(daysAgoText('2024-02-28', '2024-03-01'), '2 days ago', 'across a leap day');
});

test('both tool paths hand a feed skill its relative days, and the director never the year (#2513)', async () => {
  const cap = { kind: 'news', toolName: 'news_tool', toolDesc: 'news', config: {}, toolFn: async () => ({ headlines: [{ title: 'A', detail: null, published: '2026-11-29' }] }) };
  const seen: Record<string, { headlines: Array<{ publishedAgo?: string }> }> = {};
  const tools = buildSegmentTools(moment(), {}, [cap], { onResult: (kind, data) => { seen[kind] = data; } });
  await tools.news_tool.execute({}, {} as never);
  assert.equal(seen.news.headlines[0].publishedAgo, '1 day ago');
  assert.equal('today' in seen.news, false);
  const direct = await fetchSegmentData(cap, moment(), {});
  assert.equal(direct.headlines[0].publishedAgo, '1 day ago');
});

test('a release year counts from the station year (#2513)', () => {
  assert.equal(releaseYearAgo(2026, 2026), 'this year');
  assert.equal(releaseYearAgo(2025, 2026), 'last year');
  assert.equal(releaseYearAgo('1964', 2026), '62 years ago');
  assert.equal(releaseYearAgo(2027, 2026), null, 'after the station year');
  assert.equal(releaseYearAgo(2025, null), null, 'no station year');
});

test('the album-anniversary tool counts from the station year, not the host clock', async () => {
  const { default: checkAlbumAnniversary } = await import('../src/skills/builtins/album-anniversary/tool.mjs');
  const services = { nowPlaying: () => ({ album: 'A', artist: 'B', year: 2001 }) };
  const at = (iso: string) => ({ date: { iso } });
  assert.equal((await checkAlbumAnniversary(at('2026-12-31'), {}, services)).years, 25);
  assert.equal((await checkAlbumAnniversary(at('2027-01-01'), {}, services)).available, false);
});

test('stated dates are found in every supported shape and language, and nothing else is', () => {
  for (const line of [
    'Monday, 30 November, and the harbour is calm.',
    'It is November 30th on the dial.',
    'Here we are on the 30th of November.',
    'The thirtieth of November, a grey one.',
    'Δευτέρα 30 Νοεμβρίου, καλησπέρα.',
    'Σήμερα 30 του Νοέμβρη.',
    'Στις 3 Απρίλη παίζουμε.',
    'Это было 30-го, в ноябре 2 раза.',
    'Było to 3 w listopadzie.',
    'Feb 3 was a good night.',
    'On Dec. 3rd we play live.',
    'See you 3 Nov at the club.',
    "It's 30.11. today.",
    'Νοέμβριος 30, απόγευμα.',
    'Nous sommes le 30 novembre.',
    'Heute ist der 30. November.',
    'Hoy es 30 de noviembre.',
    'Oggi è il 30 novembre.',
    'Сегодня 30 ноября.',
    'Dzisiaj jest 30 listopada.',
    'Today is 30/11/2026.',
    'Stamp: 2026-11-30.',
    '今日は11月30日です。',
    '오늘은 11월 30일입니다.',
  ]) assert.ok(findDatePhrases(line).length > 0, line);
  for (const line of [
    'A grey November evening on the coast.',
    'Monday afternoon and the kettle is on.',
    'It may be 5 degrees out there.',
    'Back in 1999 this one went everywhere.',
    'Δευτέρα απόγευμα, με καφέ.',
    'Top 40 hits all afternoon.',
    'At 10:30 in November we close the doors.',
    // English words that start like a month name, beside a number.
    "We're marching 2 by 2 into the night.",
    "Here's Augustana with 3 minutes of joy.",
    "Number 1 in Marchesi's list.",
    // Polish month stems against Spanish and Italian words.
    'Estamos listos para 3 canciones.',
    'Top 1 de la lista.',
    // An abbreviation only right beside a day, and a dotted pair only mid-sentence.
    'Thanks Jan, 2 more coming.',
    "It's 12.5. Light rain later.",
    'Track 7 from her July album.',
  ]) assert.deepEqual(findDatePhrases(line), [], line);
});

test('prompt memory withholds date-stating sentences, and keeps the rest of the line', () => {
  assert.equal(stripDateSentences('Δευτέρα 30 Νοεμβρίου, καλησπέρα. Πάμε με κάτι ζεστό.'), 'Πάμε με κάτι ζεστό.');
  assert.equal(stripDateSentences('Monday, 30 November on Harbour Radio. Here comes the rain.'), 'Here comes the rain.');
  assert.equal(stripDateSentences('No date here at all.'), 'No date here at all.');
  assert.equal(stripDateSentences('Four p.m. here on the 30th of November. Stay close.'), 'Stay close.', 'an abbreviation dot is not a sentence end');
  assert.equal(promptMemoryText('It is 30 November. Stay close.'), 'Stay close.');
  assert.equal(stripDateSentences('On Dec. 3rd we play live. Yes.'), 'Yes.', 'an abbreviation before its day is not a sentence end');
  assert.equal(stripDateSentences('Heute ist der 30. November. Gut.'), 'Gut.', 'a German ordinal day is not a sentence end');
  assert.equal(stripDateSentences("It's 30.11. today. Great."), 'Great.');
  // A capital letter ends a sentence after a word ("Plan B."), not in a run of initials.
  assert.equal(stripDateSentences('That was Plan B. Next up, on the 30th of November, more. Bye.'), 'That was Plan B. Bye.');
  assert.equal(stripDateSentences('Lovely. J. S. Bach wrote this on 30 November. Next.'), 'Lovely. Next.');
  assert.equal(stripDateSentences('Lovely. B. B. King on 30 November. Next.'), 'Lovely. Next.');
  assert.equal(stripDateSentences('Lovely, by J. Cole on 30 November. Next.'), 'Next.');

  const now = Date.parse('2026-11-30T13:20:00.000Z');
  const turns = [
    { t: '2026-11-30T13:10:00.000Z', role: 'segment', kind: 'link', text: 'Monday, the 30th of November.' },
    { t: '2026-11-30T13:15:00.000Z', role: 'segment', kind: 'link', text: 'Δευτέρα 30 Νοεμβρίου στο λιμάνι. Ένα τραγούδι για τη βροχή.' },
  ];
  const entries = promptMemoryEntries(turns);
  assert.deepEqual(entries.map((e) => e.message), ['Ένα τραγούδι για τη βροχή.'], 'a line that only stated the date is gone');
  const recap = promptRecapEntries(entries, { limit: 6, withinMinutes: 60, maxChars: 400 }, now);
  assert.deepEqual(recap.map((e) => e.message), ['Ένα τραγούδι για τη βροχή.']);
});

test('an hourly check that only stated the date leaves a stand-in in the recap, never in the openers', () => {
  const now = Date.parse('2026-11-30T13:20:00.000Z');
  const turns = [
    { t: '2026-11-30T13:00:00.000Z', role: 'segment', kind: 'hourly-check', text: 'Two o\'clock, Monday 30 November.' },
    { t: '2026-11-30T13:05:00.000Z', role: 'segment', kind: 'link', text: 'Monday, the 30th of November.' },
  ];
  const entries = promptMemoryEntries(turns);
  assert.deepEqual(entries.map((e) => [e.kind, e.message, e.standIn]), [['hourly-check', HOURLY_CHECK_STRIPPED, true]], 'a link of only dates still goes');
  const recap = promptRecapEntries(entries, { limit: 6, withinMinutes: 60, maxChars: 400 }, now);
  assert.deepEqual(recap.map((e) => e.message), [HOURLY_CHECK_STRIPPED]);

  session.start({ ...moment(), dominantMood: 'calm', listeners: 1, weather: null, festival: null } as never);
  session.appendTurn({ role: 'segment', kind: 'hourly-check', text: 'Two o\'clock, Monday 30 November.' });
  session.appendTurn({ role: 'segment', kind: 'link', text: 'Here comes the rain again.' });
  assert.match(queue.getDjRecap({ limit: 6, withinMinutes: 60, maxChars: 400 }) ?? '', /\[hourly\]: "\(the top-of-the-hour time check aired here/);
  assert.deepEqual(queue.getRecentOpeners(), ['Here comes the rain again.']);
  assert.doesNotMatch(session.windowMessages().map((m) => m.content).join('\n'), /time check aired/, 'the stand-in is a recap line, never a replayed turn');
});

test('the replayed session turns withhold a stated date too, and the session keeps the words', () => {
  session.start({ ...moment(), dominantMood: 'calm', listeners: 1, weather: null, festival: null } as never);
  session.appendTurn({ role: 'event', kind: 'pick', text: 'Pick the next track.' });
  session.appendTurn({ role: 'segment', kind: 'hourly-check', text: 'Twenty past two, Monday 30 November.' });
  session.appendTurn({ role: 'segment', kind: 'link', text: 'It is the 30th of November. Here is something warm.' });
  const window = session.windowMessages().map((m) => m.content).join('\n');
  assert.ok(window.includes('Here is something warm.'));
  assert.doesNotMatch(window, /November/);
  assert.ok(session.getSession()!.messages.some((m) => m.text === 'Twenty past two, Monday 30 November.'), 'the session file keeps what aired');
});
