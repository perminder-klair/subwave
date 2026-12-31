import test from 'node:test';
import assert from 'node:assert/strict';
import { mixCaption, mixStrip, speechSec, STRIP_BARS } from './talk-desk';

const LINE = 'Good evening, you are listening to the late show with me.';

test('an empty desk draws music alone, at full height', () => {
  const s = mixStrip('   ', 'dj-speak', true);
  assert.equal(s.voice, null);
  assert.equal(s.music.length, STRIP_BARS);
  assert.ok(s.speech.every(v => v === 0));
  assert.ok(Math.min(...s.music) >= 0.38);
});

test('the voice grows with the words, at the station\'s own pace', () => {
  assert.equal(speechSec('one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twentyone twentytwo twentythree'), 10);
  const short = mixStrip('Good evening.', 'dj-speak', true);
  const long = mixStrip(LINE, 'dj-speak', true);
  assert.ok(long.speech.filter(v => v > 0).length > short.speech.filter(v => v > 0).length);
});

test('the music dips only under the voice, and lower for Solo than for Over', () => {
  const solo = mixStrip(LINE, 'dj-speak', true);
  const over = mixStrip(LINE, 'link', true);
  const quiet = mixStrip('', 'dj-speak', true);
  solo.speech.forEach((v, i) => {
    if (v > 0) assert.ok((solo.music[i] ?? 1) < (over.music[i] ?? 0));
    else assert.equal(solo.music[i], quiet.music[i]);
  });
});

test('a styled line keeps its place but draws no words, because none are written yet', () => {
  const s = mixStrip(LINE, 'dj-speak', false);
  assert.ok(s.voice);
  assert.ok(s.speech.every(v => v === 0));
  assert.doesNotMatch(mixCaption(LINE, 'dj-speak', false), /\d+ s/);
});

test('the longest line the box takes still fits the strip', () => {
  const s = mixStrip('a '.repeat(250), 'dj-speak', true);
  assert.ok(s.voice && s.voice.to < 1);
  assert.ok(s.music.every(v => v >= 0 && v <= 1) && s.speech.every(v => v >= 0 && v <= 1.01));
});

test('the caption says what the drawing shows', () => {
  assert.match(mixCaption('', 'link', true), /Nothing on the desk/);
  assert.match(mixCaption(LINE, 'dj-speak', true), /^About 5 s on air; the music drops low/);
  assert.match(mixCaption(LINE, 'link', true), /stays up/);
});
