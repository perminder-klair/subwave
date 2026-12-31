// DJ Doc's speech bubble. It is written by rule so it still talks when the LLM
// is what's down; these pin which line wins and that it counts properly.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { doctorLine, onTheMeter, pokeLine, type DoctorTalk } from './doctor-lines';
import { EXPECTED_SECTIONS, fixFirstPart, rigStates } from './doctor-rig';
import type { DoctorReport, DoctorStatus } from './doctor-queries';

function report(over: Record<string, DoctorStatus[]> = {}): DoctorReport {
  const sections = EXPECTED_SECTIONS.map(name => ({
    name,
    findings: (over[name] ?? ['ok' as const]).map((status, i) => ({ label: `${name} ${i}`, status })),
  }));
  const counts = { ok: 0, warn: 0, fail: 0, skip: 0 };
  for (const s of sections) for (const f of s.findings) counts[f.status]++;
  return { t: '2026-12-22T12:00:00.000Z', sections, counts };
}

function talk(rep: DoctorReport | null, over: Partial<DoctorTalk> = {}): DoctorTalk {
  const states = rigStates(rep, over.running ?? false);
  return {
    running: false, reviewing: false, fixing: false, failed: false,
    report: rep, review: null, states, first: fixFirstPart(rep, null, states), pointed: null, ...over,
  };
}

test('before any check it asks to be started', () => {
  assert.match(doctorLine(talk(null)), /Let's go/);
});

test('the verdict counts what was found and names where to start', () => {
  assert.equal(doctorLine(talk(report())), 'Clean mix. Nothing to fix.');
  assert.equal(doctorLine(talk(report({ Broadcast: ['fail'] }))), 'Found 1 failure. Start with the mix.');
  assert.equal(doctorLine(talk(report({ 'Music library': ['warn', 'warn'] }))), 'Nothing broken, 2 warnings. Start with the crate.');
});

test('mid-run it talks about the part on the meter, whatever is pointed at', () => {
  const partial: DoctorReport = { ...report(), sections: report().sections.slice(0, 2) };
  const t = talk(partial, { running: true, pointed: 'voice' });
  assert.equal(onTheMeter(t.states), 'mix');
  assert.match(doctorLine(t), /mix/);
});

test('pointing at a part reads that part out', () => {
  const t = report({ Broadcast: ['fail', 'warn', 'warn'], 'Voice (TTS)': ['skip'] });
  assert.equal(doctorLine(talk(t, { pointed: 'mix' })), 'The mix: 1 failure and 2 warnings. Click for the details.');
  assert.equal(doctorLine(talk(t, { pointed: 'brain' })), 'The brain sounds clean.');
  assert.match(doctorLine(talk(t, { pointed: 'voice' })), /skipped/);
  assert.match(doctorLine(talk(null, { pointed: 'voice' })), /haven't checked/);
});

test('work and a failed run come before pointing', () => {
  assert.match(doctorLine(talk(report(), { reviewing: true, pointed: 'mix' })), /Writing it up/);
  assert.match(doctorLine(talk(null, { failed: true, pointed: 'mix' })), /another go/);
});

test('pokes take turns, then it has had enough', () => {
  assert.notEqual(pokeLine('record', 1), pokeLine('record', 2));
  assert.equal(pokeLine('record', 1), pokeLine('record', 4));
  assert.match(pokeLine('face', 6), /seeing two/);
});
