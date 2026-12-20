import assert from 'node:assert/strict';
import test from 'node:test';
import { liveStemBeatsTiming, planStemBeatsTempo } from '../src/music/stem-beats-tempo.js';

test('split tempo accepts 120 and 134 in both directions and rejects gaps over the limit', () => {
  for (const [outgoing, incoming] of [[120, 134], [134, 120]]) {
    const plan = planStemBeatsTempo(outgoing, incoming, true);
    assert.ok(plan);
    assert.equal(plan.mode, 'split');
    assert.ok(Math.abs(plan.outgoingRate - 1) <= 0.06);
    assert.ok(Math.abs(plan.incomingRate - 1) <= 0.06);
    assert.ok(Math.abs(outgoing * plan.outgoingRate - incoming * plan.incomingRate) < 1e-9);
  }
  for (const [outgoing, incoming] of [[120, 135], [135, 120], [0, 120], [NaN, 120]]) {
    assert.equal(planStemBeatsTempo(outgoing, incoming, true), null);
  }
});

test('a missing outgoing ramp can use the bounded incoming-only fallback', () => {
  const outgoing = { bpm: 120, sourceSeconds: 4, phraseEndSeconds: 10 };
  const incoming = { bpm: 128, sourceSeconds: 8 };
  assert.equal(liveStemBeatsTiming(outgoing, incoming, 12, 180, 'split'), null);
  const fallback = liveStemBeatsTiming(outgoing, incoming, 12, 180, 'incoming-only');
  assert.ok(fallback);
  assert.equal(fallback.tempo.outgoingRate, 1);
  assert.equal(fallback.timing.outgoingRamp, undefined);
  assert.equal(planStemBeatsTempo(120, 110)?.mode, 'split');
  assert.equal(liveStemBeatsTiming(outgoing, { bpm: 110, sourceSeconds: 8 }, 12, 180, 'incoming-only'), null);
});

test('split extraction includes the outgoing ramp and keeps release after the handover', () => {
  const fitted = liveStemBeatsTiming(
    { bpm: 120, sourceSeconds: 90, phraseEndSeconds: 110 },
    { bpm: 134, sourceSeconds: 24 }, 115, 240, 'split',
  );
  assert.ok(fitted?.timing.outgoingRamp);
  const { timing } = fitted;
  const ramp = timing.outgoingRamp!;
  assert.equal(90 * timing.sampleRate - (timing.outgoingStartSample + ramp.startFrame), 32 * 60 / 120 * timing.sampleRate);
  const releaseSeconds = 64 * 60 / (134 * (fitted.tempo.incomingRate + 1) / 2);
  assert.ok(Math.abs(timing.releaseEndFrame - timing.releaseStartFrame - releaseSeconds * timing.sampleRate) <= 1);
  assert.ok(ramp.startFrame < ramp.endFrame);
  assert.ok(ramp.endFrame < timing.handoverFrame);
  assert.ok(timing.handoverFrame < timing.outgoingEndFrame);
  assert.ok(timing.releaseStartFrame < timing.releaseEndFrame);
  assert.ok(ramp.sourceEndSample > timing.outgoingStartSample + timing.outgoingEndFrame);
  assert.ok(timing.clipFrames > timing.releaseEndFrame);
});
