// A clock time stated in an aired line never comes back through prompt memory
// (#2763, broadcast/clock-phrases.ts). The recap of one morning held "Ten in
// the morning" and "as we approach ten"; at 10:45 an ident aired "Ten minutes
// past ten", and at 10:59 a link "as we approach ten" word for word. Every
// sentence that states a time leaves the recap, the openers lists and the
// replayed session turns, as a stated date does (date-hourly-only.test.ts),
// and the session file keeps what aired. The strip leans towards keeping a
// sentence: song titles, lengths, scores and counts survive.
// Run: npm test -- clock-phrases
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(join(tmpdir(), 'subwave-clock-phrases-'));
process.env.STATE_DIR = stateRoot;

const settings = await import('../src/settings.js');
const session = await import('../src/broadcast/session.js');
const { findClockPhrases, stripClockSentences } = await import('../src/broadcast/clock-phrases.js');
const { HOURLY_CHECK_STRIPPED, promptMemoryEntries, promptMemoryText, promptRecapEntries } = await import('../src/broadcast/prompt-memory.js');
const { recentKindFrames } = await import('../src/broadcast/kind-openers.js');
const { spokenTimePhrases } = await import('../src/time.js');
const { queue } = await import('../src/broadcast/queue.js');

before(async () => {
  await settings.load();
});
after(async () => {
  await new Promise(resolve => setTimeout(resolve, 1_100));
  await removeTempDir(stateRoot);
});

// The three lines the issue's recap carried, as they aired (10:00 is 18:00Z).
const ISSUE_TURNS = [
  { t: '2026-12-23T17:48:00.000Z', role: 'segment', kind: 'link', text: 'The morning light settles over North Van as we approach ten, and this one eases in.' },
  { t: '2026-12-23T18:00:00.000Z', role: 'segment', kind: 'hourly-check', text: 'Ten in the morning, and the day is finding its feet.' },
  { t: '2026-12-23T18:45:30.000Z', role: 'segment', kind: 'station-id', text: 'Ten minutes past ten finds us drifting on SUB/WAVE. Stay close.' },
];

test('the issue\'s clock lines leave prompt memory, and the rest of a line stays', () => {
  const entries = promptMemoryEntries(ISSUE_TURNS);
  assert.deepEqual(entries.map((e) => [e.kind, e.message]), [
    ['station-id', 'Stay close.'],
    ['hourly-check', HOURLY_CHECK_STRIPPED],
  ], 'the link was only its time, so it goes; the hourly check leaves its stand-in');
  const recap = promptRecapEntries(entries, { limit: 10, withinMinutes: 120, maxChars: 140 }, Date.parse('2026-12-23T18:51:00.000Z'));
  assert.doesNotMatch(recap.map((e) => e.message).join('\n'), /\bten\b|eleven|approach/i);
  assert.deepEqual(recentKindFrames(entries, 'station-id'), ['Stay close.'], 'no ident opens on a time it aired');
});

test('spoken times are found in every English shape the DJ uses', () => {
  for (const line of [
    'Ten minutes past ten finds us drifting.',
    'Ten past eleven drifts into the light.',
    'The light settles as we approach ten, and this one eases in.',
    'Ten in the morning, and the day is finding its feet.',
    'Half past four on a grey Tuesday.',
    'Good morning, it\'s half six on a Saturday.',
    'Half seven on a Saturday, and here is something loud.',
    'Just gone half 10, and still raining.',
    'Saturday morning, just after 10, and this is the one to move to.',
    'It is a quarter to eleven.',
    'Quarter of ten here.',
    'Five minutes after ten, and still raining.',
    'Twenty-five past nine, a slow one.',
    'It\'s ten to eleven, so here we go.',
    'Twenty after midnight.',
    'Ten o\'clock and all is well.',
    'Right on 10 o\'clock.',
    'Six-forty Pee-Emm by the station clock.',
    'It is 10 pm somewhere.',
    'We started at 9am.',
    'See you at ten p.m. sharp.',
    'Eleven at night, and the city hums.',
    'Just gone ten, and here is Nina Simone.',
    'Coming up on eleven.',
    'Nearly midnight now.',
    'It\'s gone ten.',
    'It\'s ten forty-five on a Wednesday.',
    'Ten oh five, and the kettle is on.',
    'Ten forty in the morning, or near enough.',
    'One in the morning, and still up.',
    'It\'s one at night out there.',
  ]) {
    assert.ok(findClockPhrases(line).length > 0, `found in: ${line}`);
    assert.equal(stripClockSentences(line), '', `stripped: ${line}`);
  }
});

test('every wording the hourly check is dictated is found, at every minute of the day', () => {
  for (let minute = 0; minute < 1440; minute++) {
    for (const phrase of spokenTimePhrases(Math.floor(minute / 60), minute % 60)) {
      const line = `It's ${phrase} on the station.`;
      assert.equal(stripClockSentences(line), '', `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')} ${line}`);
    }
  }
});

test('a digit time is found in any language, and its sentence goes', () => {
  assert.equal(stripClockSentences('Il est 10:45, bonjour à tous. On continue.'), 'On continue.');
  assert.equal(stripClockSentences('Son las 22:30 en la radio. Seguimos.'), 'Seguimos.');
  assert.equal(stripClockSentences('Είναι 09:05 το πρωί. Πάμε.'), 'Πάμε.');
  assert.equal(stripClockSentences('Es ist 7:15 Uhr. Weiter geht\'s.'), 'Weiter geht\'s.');
  assert.equal(stripClockSentences('It\'s 10:45am. Here is Nina.'), 'Here is Nina.');
  // A spoken time in another language is not looked for.
  assert.equal(stripClockSentences('Il est dix heures et quart. On continue.'), 'Il est dix heures et quart. On continue.');
});

test('lengths, scores, ratios, counts, odds and titles keep their sentence', () => {
  for (const line of [
    // Lengths and places in a track.
    'This one runs 7:45, so settle in.',
    'The first half ten years ago, the second half last week.',
    'The other half six and seven never made the record.',
    'Nearly 10,000 of you, and counting.',
    'Approaching 1.5 million plays.',
    'Half three-minute pop, half noise.',
    'Just after 10 years away.',
    'It clocks in at 12:30 and earns every second.',
    'A 4:30 slow-burner from 1971.',
    'About 2:30 in, the drums arrive.',
    'Listen for the 3:20 mark.',
    'Here is 1:02:30 of uninterrupted Eno.',
    'The last 2:30 of this one is pure ambience.',
    // Scores and ratios.
    'They won it 3:1 last night.',
    'Shot in 16:9 widescreen.',
    'They lost ten to eleven, sadly.',
    // Counts.
    'Top ten tracks of the year.',
    'We are approaching ten thousand listeners.',
    'Somewhere between five to ten minutes of drone.',
    'It went from five to ten in a week.',
    'Just after ten years away, they came back.',
    'A ten-minute epic.',
    'Five to ten tracks a night.',
    'Ten to one says you know this one.',
    // A thing, not one o'clock.
    'This is the one in the morning I always reach for.',
    'A quiet one in the morning light.',
    'The slow one at night is the best.',
    // Titles: quoted, or with a capitalised word after the first.
    'Bastille, with Quarter Past Midnight.',
    'Alan Jackson\'s Five O\'Clock Somewhere.',
    'Next, "ten past ten" by the Slow Show.',
    'Here is Iron Maiden and 2 Minutes To Midnight.',
    'Jay-Z\'s "4:44".',
    // The part of the day alone is allowed.
    'Good morning, it is the top of the hour.',
    'Something for this afternoon.',
    'Late at night, the city hums.',
    'Here in the evening.',
  ]) {
    assert.deepEqual(findClockPhrases(line), [], `kept: ${line}`);
    assert.equal(stripClockSentences(line), line, `kept: ${line}`);
  }
});

// A lead or "twenty to" followed by more words is how a model speaks a link
// prompt's own forecast ("approaching 11am"), so the hour counts when one of
// on, with, in or at follows, and only a count's idiom keeps it a count.
test('an hour after a lead or "twenty to" counts with more words after it, and a stated time always goes', () => {
  for (const line of [
    'Just gone ten with Nina Simone.',
    'Approaching eleven on SUB/WAVE.',
    'Coming up on eleven in North Van.',
    'Coming up on eleven in a minute.',
    'Just after ten on a grey morning.',
    'Twenty to eleven on SUB/WAVE.',
    'Twenty to midnight at the station.',
    'It is now ten fifty.',
    'Ten thirty, and here is Air.',
    'Good morning, ten thirty, and here we go.',
    '10:45 on SUB/WAVE.',
    'It\'s 10:45 from all of us.',
    'See you at 10 am Pacific.',
    'Ten am on the dot.',
    'It is 2 am, and quiet.',
  ]) {
    assert.equal(stripClockSentences(line), '', `stripped: ${line}`);
  }
});

test('a count, a rank, a tempo, a credited digit title and another language\'s "am" keep their sentence', () => {
  for (const line of [
    // A count's idiom after the hour.
    'Nearly ten in a row now.',
    'Five to ten at a time.',
    'Almost eleven in all.',
    'Nearly ten in a week.',
    // A digit title, back-announced or introduced and credited to a name.
    'That was 4:44 from Jay-Z.',
    'Up next, 11:11 by Rufus Wainwright.',
    // A rank.
    'Top ten in the evening chart.',
    'No. 3 in the morning charts.',
    '#1 in the evening chart.',
    // A tempo.
    'Here it is at three fifty BPM.',
    'It\'s one twenty BPM.',
    // A bare "am" that is a word: German, the AM band, the verb.
    'Platz 1 am Freitag.',
    'Die Top 10 am Abend.',
    'Two AM tracks to come.',
    'Which one am I?',
    // Minutes that run on into a count.
    'Ten thirty-second spots, all day.',
  ]) {
    assert.deepEqual(findClockPhrases(line), [], `kept: ${line}`);
    assert.equal(stripClockSentences(line), line, `kept: ${line}`);
  }
});

// The cases the header lists as ambiguous, decided as it says.
test('what stays ambiguous is decided as clock-phrases.ts says', () => {
  for (const line of [
    'That was 4:44.',
    'Up next, 11:11.',
    '10:15 Saturday Night by The Cure.',
    'Nearly ten in the queue.',
    'Five to ten on the list.',
    'One twenty, please.',
    'Nine eleven, and after.',
  ]) {
    assert.equal(stripClockSentences(line), '', `read as a time: ${line}`);
  }
  for (const line of [
    'That was 10:45 from SUB/WAVE.',
    'Ten to eleven drifts on.',
    'It\'s ten, and the rain keeps on.',
    'Doors 10 am Monday.',
  ]) {
    assert.equal(stripClockSentences(line), line, `read as not a time: ${line}`);
  }
  assert.equal(stripClockSentences('Doors at 10 am Monday.'), '', 'a clock word before a separate "am" makes it the clock');
});

test('a line wrapped in quotes is still the DJ telling the time', () => {
  assert.equal(stripClockSentences('"Ten past ten, and here we go."'), '');
});

test('only the sentence holding the time goes, and abbreviation dots are not sentence ends', () => {
  assert.equal(stripClockSentences('Lovely stuff. It is ten p.m. here in the city. Stay close.'), 'Lovely stuff. Stay close.');
  assert.equal(stripClockSentences('Mary J. Blige now. Half past nine, give or take.'), 'Mary J. Blige now.');
  assert.equal(stripClockSentences('No time here at all.'), 'No time here at all.');
});

test('promptMemoryText strips a date and a time in one line', () => {
  assert.equal(promptMemoryText('Monday, 30 November. Ten past two. Here comes the rain.'), 'Here comes the rain.');
});

test('the recap, both openers lists and the replayed turns withhold a stated time, and the session keeps the words', () => {
  session.start({ at: '2026-12-23T18:00:00.000Z', dominantMood: 'calm', listeners: 1, weather: null, festival: null } as never);
  session.appendTurn({ role: 'event', kind: 'pick', text: 'Pick the next track.' });
  session.appendTurn({ role: 'segment', kind: 'hourly-check', text: 'Ten in the morning, and the day is finding its feet.' });
  session.appendTurn({ role: 'segment', kind: 'station-id', text: 'Ten minutes past ten finds us drifting on SUB/WAVE.' });
  session.appendTurn({ role: 'segment', kind: 'link', text: 'As we approach ten, this one eases in. Here is something warm.' });

  const recap = queue.getDjRecap({ limit: 10, withinMinutes: 120, maxChars: 400 }) ?? '';
  assert.match(recap, /\[hourly\]: "\(the top-of-the-hour time check aired here/);
  assert.match(recap, /\[link\]: "Here is something warm\."/);
  assert.doesNotMatch(recap, /Ten in the morning|minutes past ten|approach ten/);
  assert.deepEqual(queue.getRecentOpeners(), ['Here is something warm.']);
  assert.deepEqual(queue.getRecentKindOpeners('station-id'), []);

  const window = session.windowMessages().map((m) => m.content).join('\n');
  assert.ok(window.includes('Here is something warm.'));
  assert.doesNotMatch(window, /Ten in the morning|minutes past ten|approach ten/);
  const aired = session.getSession()!.messages.map((m) => m.text);
  assert.ok(aired.includes('Ten minutes past ten finds us drifting on SUB/WAVE.'), 'the session file keeps what aired');
});
