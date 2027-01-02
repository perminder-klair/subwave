// The stream clock (stream-clock.json, the final-mix anchor listener surfaces
// line titles up with) has one writer, started from a check the streaming
// thread makes once a frame, never from a fast periodic task.
//
// Every thread.run(every=…) wakes the whole task scheduler (five generic and two
// non-blocking threads) each time it runs, whatever it does. The 0.1 s poll that
// published this file cost 0.54 points of a core while idle and 0.26 off air on
// 2.4.6, more than the five 0.5 s handoff polls together. The frame check reads
// two refs; the writer is a task only when there is a stamp to write, and never
// while one is being written, so two writes never meet in the one temp dir.
//
// Run: `npm test -- stream-clock-publish`.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const RADIO = readFileSync(new URL('../../liquidsoap/radio.liq', import.meta.url), 'utf8');
// Code only: comments quote the old poll to say why it went.
const CODE = RADIO.split('\n').filter((l) => !l.trimStart().startsWith('#')).join('\n');

test('radio.liq: one writer publishes the stream clock, started from a frame check', () => {
  assert.equal(CODE.split('"#{state_dir}/stream-clock.json"').length - 1, 1, 'stream-clock.json has one writer');
  const start = CODE.indexOf('def publish_stream_clock() =');
  assert.ok(start >= 0, 'the writer is publish_stream_clock');
  const writer = CODE.slice(start, CODE.indexOf('\nend\n', start));
  const wrote = writer.indexOf('"#{state_dir}/stream-clock.json"');
  assert.ok(wrote >= 0, 'publish_stream_clock writes the file');
  assert.ok(writer.indexOf('stream_clock_writing := false') > wrote,
    'the in-flight flag is cleared after the write, so a second writer never starts during one');
  assert.match(CODE, /radio\.on_frame\(before=false, synchronous=true, fun \(\) -> begin\s+if not stream_clock_writing\(\) and stream_clock\(\)\.startedAtMs != written_stream_clock\(\) then\s+stream_clock_writing := true\s+thread\.run\(fast=false, publish_stream_clock\)/,
    'the streaming thread starts the writer only for an unpublished stamp and only when none is in flight');
});

test('radio.liq: no periodic task runs faster than the 0.5 s handoff polls', () => {
  const periods = [...CODE.matchAll(/thread\.run\(every=([\d.]+)/g)].map((m) => Number(m[1]));
  assert.ok(periods.length >= 5, `expected the handoff polls, found ${periods.length} periodic tasks`);
  for (const every of periods) {
    assert.ok(every >= 0.5, `thread.run(every=${every}) wakes the whole scheduler ${1 / every} times a second`);
  }
});
