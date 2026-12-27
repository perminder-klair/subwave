import '../../../scripts/test-utils/css-modules';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useForm } from 'react-hook-form';
import { TRANSITION_EFFECTS } from '../../../lib/schemas.generated';
import { STEM_NAMES } from '../mixing-desk/stem-preview';
import { PersonaBehaviorCard } from './PersonaBehaviorCard';
import { PersonaDeskCard } from './PersonaDeskCard';
import { personaFromSettings } from './helpers';
import {
  DESK_BINS, DESK_SEC, LEAD_SEC, MOVES, SEAM_SEC,
  deskFrequency, deskNotes, deskWave, dryLevel, seamAt, sendLevel,
} from './desk-demo';
import type { Persona, PersonasFormValues } from './types';

function render(patch: Partial<Persona>, effects?: Record<string, boolean>, card: 'desk' | 'behaviour' = 'desk') {
  const persona = { ...personaFromSettings({ id: 'p_test', name: 'Test DJ', soul: 'Plain.' }, []), ...patch };
  function Form() {
    const form = useForm<PersonasFormValues>({ defaultValues: { personas: [persona], djPrompts: [] } });
    return card === 'desk'
      ? createElement(PersonaDeskCard, { index: 0, control: form.control, effects })
      : createElement(PersonaBehaviorCard, { index: 0, control: form.control });
  }
  return renderToStaticMarkup(createElement(Form));
}

test('every move the DJ can make is in the demo, once, after the plain crossfade', () => {
  assert.equal(MOVES[0]!.id, 'plain');
  assert.deepEqual(MOVES.slice(1).map(m => m.id).sort(), [...TRANSITION_EFFECTS].sort());
});

test('every move hands song A over to song B', () => {
  for (const { id } of MOVES) {
    assert.equal(dryLevel(id, 'a', 0), 1, `${id}: A starts up`);
    assert.equal(dryLevel(id, 'b', LEAD_SEC / 2), 0, `${id}: B waits for the seam`);
    assert.equal(dryLevel(id, 'a', LEAD_SEC + SEAM_SEC), 0, `${id}: A is gone after it`);
    assert.equal(dryLevel(id, 'b', DESK_SEC), 1, `${id}: B ends up`);
    for (let t = 0; t <= DESK_SEC; t += 0.01) {
      for (const level of [dryLevel(id, 'a', t), dryLevel(id, 'b', t), sendLevel(id, t)]) {
        assert.ok(level >= 0 && level <= 1, `${id} at ${t}: ${level}`);
      }
    }
  }
  assert.equal(seamAt(0), 0);
  assert.equal(seamAt(DESK_SEC), 1);
});

test('each move draws song A differently from a plain crossfade', () => {
  const plain = deskWave('plain', 'a');
  assert.equal(plain.length, DESK_BINS);
  for (const { id } of MOVES.slice(1)) {
    const wave = deskWave(id, 'a');
    const gap = Math.max(...wave.map((v, i) => Math.abs(v - plain[i]!)));
    assert.ok(gap > 0.1, `${id} looks like a plain crossfade (${gap})`);
  }
});

test('the washout still sounds after the song has gone', () => {
  const after = Math.ceil((LEAD_SEC + SEAM_SEC * 0.45) / DESK_SEC * DESK_BINS);
  assert.equal(dryLevel('washout', 'a', LEAD_SEC + SEAM_SEC * 0.45), 0);
  assert.ok(Math.max(...deskWave('washout', 'a').slice(after, after + 20)) > 0.1);
});

test('the exit loop repeats the last bar instead of playing on', () => {
  for (const stem of STEM_NAMES) {
    const notes = deskNotes('loop', 'a', stem);
    const bar = (from: number) => notes.filter(n => n.at >= from && n.at < from + LEAD_SEC).map(n => [n.at - from, n.midi]);
    assert.ok(bar(0).length > 0);
    assert.deepEqual(bar(LEAD_SEC), bar(0));
    assert.deepEqual(bar(LEAD_SEC * 2), bar(0));
  }
});

test('DJ mode talks one step more, never out of silent and never past the top', () => {
  assert.equal(deskFrequency('silent', true), 'silent');
  assert.equal(deskFrequency('quiet', true), 'moderate');
  assert.equal(deskFrequency('moderate', true), 'chatty');
  assert.equal(deskFrequency('aggressive', true), 'aggressive');
  assert.equal(deskFrequency('moderate', false), 'moderate');
});

test('the card says which way the switch is and opens on what it gives', () => {
  const off = render({ djMode: false });
  assert.match(off, /DJ mode is off/);
  assert.match(off, /role="switch"[^>]*aria-checked="false"[^>]*aria-label="DJ mode"|aria-label="DJ mode"[^>]*aria-checked="false"/);
  assert.match(off, /Hear the plain crossfade/);
  const on = render({ djMode: true });
  assert.match(on, /DJ mode is on/);
  assert.match(on, /Hear the sweep/);
});

test('a move the station switched off is marked, and not the one it opens on', () => {
  const html = render({ djMode: true }, { sweep: false });
  assert.equal(html.match(/Off here/g)?.length, 1);
  assert.match(html, /Hear the blend/);
});

test('the talk line names the step it really takes', () => {
  assert.match(render({ frequency: 'moderate' }), /Set to Moderate, it talks as often as Chatty/);
  assert.match(render({ frequency: 'aggressive' }), /already the top/);
  assert.match(render({ frequency: 'silent' }), /DJ mode never overrides that/);
});

test('the talk frequency fader says when DJ mode moves it', () => {
  assert.match(render({ djMode: true, frequency: 'quiet' }, undefined, 'behaviour'), /one step more: <span[^>]*>Moderate/);
  assert.doesNotMatch(render({ djMode: false, frequency: 'quiet' }, undefined, 'behaviour'), /one step more/);
  assert.doesNotMatch(render({ djMode: true, frequency: 'silent' }, undefined, 'behaviour'), /one step more/);
});
