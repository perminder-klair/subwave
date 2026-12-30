import assert from 'node:assert/strict';
import test from 'node:test';
import { liveStemBeatsTiming, planStemBeatsTempo } from '../src/music/stem-beats-tempo.js';

test('split tempo accepts a gap of up to 8% of the faster track in both directions and rejects more', () => {
  for (const [outgoing, incoming] of [[120, 130], [130, 120], [92, 85.02]]) {
    const plan = planStemBeatsTempo(outgoing, incoming, true);
    assert.ok(plan);
    assert.equal(plan.mode, 'split');
    assert.ok(Math.abs(plan.outgoingRate - 1) <= 0.05);
    assert.ok(Math.abs(plan.incomingRate - 1) <= 0.05);
    assert.ok(Math.abs(outgoing * plan.outgoingRate - incoming * plan.incomingRate) < 1e-9);
  }
  for (const [outgoing, incoming] of [[120, 131], [131, 120], [86, 94.96], [0, 120], [NaN, 120]]) {
    assert.equal(planStemBeatsTempo(outgoing, incoming, true), null);
  }
});

test('a missing outgoing ramp can use the bounded incoming-only fallback', () => {
  const outgoing = { bpm: 120, sourceSeconds: 4, phraseEndSeconds: 10 };
  const incoming = { bpm: 127, sourceSeconds: 8 };
  assert.equal(liveStemBeatsTiming(outgoing, incoming, 12, 180, 'split'), null);
  const fallback = liveStemBeatsTiming(outgoing, incoming, 12, 180, 'incoming-only');
  assert.ok(fallback);
  assert.equal(fallback.tempo.outgoingRate, 1);
  assert.equal(fallback.timing.outgoingRamp, undefined);
  assert.equal(planStemBeatsTempo(120, 111)?.mode, 'split');
  assert.equal(liveStemBeatsTiming(outgoing, { bpm: 111, sourceSeconds: 8 }, 12, 180, 'incoming-only'), null);
});

test('split extraction includes the outgoing ramp and keeps release after the handover', () => {
  const fitted = liveStemBeatsTiming(
    { bpm: 120, sourceSeconds: 90, phraseEndSeconds: 110 },
    { bpm: 130, sourceSeconds: 24 }, 115, 240, 'split',
  );
  assert.ok(fitted?.timing.outgoingRamp);
  const { timing } = fitted;
  const ramp = timing.outgoingRamp!;
  assert.equal(90 * timing.sampleRate - (timing.outgoingStartSample + ramp.startFrame), 32 * 60 / 120 * timing.sampleRate);
  const releaseSeconds = 64 * 60 / (130 * (fitted.tempo.incomingRate + 1) / 2);
  assert.ok(Math.abs(timing.releaseEndFrame - timing.releaseStartFrame - releaseSeconds * timing.sampleRate) <= 1);
  assert.ok(ramp.startFrame < ramp.endFrame);
  assert.ok(ramp.endFrame < timing.handoverFrame);
  assert.ok(timing.handoverFrame < timing.outgoingEndFrame);
  assert.ok(timing.releaseStartFrame < timing.releaseEndFrame);
  assert.ok(ramp.sourceEndSample > timing.outgoingStartSample + timing.outgoingEndFrame);
  assert.ok(timing.clipFrames > timing.releaseEndFrame);
});
