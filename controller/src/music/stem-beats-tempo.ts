/** Sample-clock planning for Stem Beats. */
const STEM_BEATS_TEMPO_PLAN_VERSION = 1 as const;
export type StemBeatsTempoMode = 'split' | 'incoming-only';

export type StemBeatsTempoPlan = {
  planVersion: typeof STEM_BEATS_TEMPO_PLAN_VERSION;
  mode: 'incoming-only' | 'split';
  outgoingBpm: number;
  incomingBpm: number;
  commonBpm: number;
  outgoingRate: number;
  incomingRate: number;
  symmetricGap: number;
};

export type StemBeatsTempoTimelineInput = {
  outgoingCueSeconds: number;
  handoverSeconds: number;
  outgoingDurationSeconds: number;
  incomingCueSeconds: number;
  incomingDurationSeconds: number;
  rampBars?: number;
  releaseBeats?: number;
  nativeTailBars?: number;
  seamGuardSeconds?: number;
  sampleRate?: number;
};

export type StemBeatsTempoTimeline = {
  planVersion: typeof STEM_BEATS_TEMPO_PLAN_VERSION;
  mode: StemBeatsTempoPlan['mode'];
  sampleRate: number;
  clipStartSeconds: number;
  clipFrames: number;
  incomingEntrySeconds: number;
  handoverOutputSeconds: number;
  outgoingEndOutputSeconds: number;
  outgoingCueSourceSeconds: number;
  outgoingRampStartSourceSeconds: number | null;
  outgoingRampEndOutputSeconds: number | null;
  incomingReleaseEndOutputSeconds: number;
  incomingEntryFrame: number;
  handoverFrame: number;
  outgoingEndFrame: number;
  rampStartFrame: number | null;
  rampEndFrame: number | null;
  releaseStartFrame: number;
  releaseEndFrame: number;
  outgoingEndSourceSeconds: number;
  incomingResumeSourceSeconds: number;
  incomingEndSourceSeconds: number;
};

// How much slower than the faster track the slower one may be. Three test pairs
// 6.8 to 7.6% apart sounded right to the operator and one 9.4% apart did not.
// One pair is thin evidence for the exact line, so raise it only on more clips.
const PAIR_GAP_LIMIT = 0.08;
// No track is played further than this from its own speed, whether the pair
// meets in the middle or the incoming one does all the moving. Stem Blend's
// stretch has the same limit (TEMPO_MATCH_MAX_SHARE).
const DECK_ADJUSTMENT_LIMIT = 0.06;

export function planStemBeatsTempo(
  outgoingBpm: number,
  incomingBpm: number,
  preferSplit = false,
): StemBeatsTempoPlan | null {
  if (![outgoingBpm, incomingBpm].every(Number.isFinite)
      || outgoingBpm <= 0 || incomingBpm <= 0) return null;

  const ratio = outgoingBpm / incomingBpm;
  const symmetricGap = Math.max(ratio, 1 / ratio) - 1;
  if (1 - Math.min(ratio, 1 / ratio) > PAIR_GAP_LIMIT + Number.EPSILON) return null;
  if (!preferSplit && Math.abs(ratio - 1) <= DECK_ADJUSTMENT_LIMIT) {
    return {
      planVersion: STEM_BEATS_TEMPO_PLAN_VERSION,
      mode: 'incoming-only',
      outgoingBpm,
      incomingBpm,
      commonBpm: outgoingBpm,
      outgoingRate: 1,
      incomingRate: ratio,
      symmetricGap,
    };
  }


  const commonBpm = Math.sqrt(outgoingBpm * incomingBpm);
  const outgoingRate = commonBpm / outgoingBpm;
  const incomingRate = commonBpm / incomingBpm;
  if (Math.max(Math.abs(outgoingRate - 1), Math.abs(incomingRate - 1))
      > DECK_ADJUSTMENT_LIMIT + Number.EPSILON) return null;

  return {
    planVersion: STEM_BEATS_TEMPO_PLAN_VERSION,
    mode: 'split',
    outgoingBpm,
    incomingBpm,
    commonBpm,
    outgoingRate,
    incomingRate,
    symmetricGap,
  };
}

/** Build a timing proposal. Frames are clip-relative; source seconds
 * remain original-file positions. The ramp spends the requested number of
 * outgoing beats moving linearly from native rate to the synchronized rate.
 */
function buildStemBeatsTempoTimeline(
  plan: StemBeatsTempoPlan,
  input: StemBeatsTempoTimelineInput,
): StemBeatsTempoTimeline | null {
  const rampBars = input.rampBars ?? 8;
  const releaseBeats = input.releaseBeats ?? 64;
  const nativeTailBars = input.nativeTailBars ?? 4;
  const seamGuardSeconds = input.seamGuardSeconds ?? 0.3;
  const sampleRate = input.sampleRate ?? 44_100;
  const values = [input.outgoingCueSeconds, input.handoverSeconds,
    input.outgoingDurationSeconds, input.incomingCueSeconds,
    input.incomingDurationSeconds, rampBars, releaseBeats,
    nativeTailBars, seamGuardSeconds, sampleRate];
  if (!values.every(Number.isFinite) || input.outgoingCueSeconds < 0
      || input.handoverSeconds < input.outgoingCueSeconds
      || input.handoverSeconds > input.outgoingDurationSeconds
      || input.incomingCueSeconds < 0 || input.incomingCueSeconds >= input.incomingDurationSeconds
      || input.outgoingDurationSeconds <= 0 || input.incomingDurationSeconds <= 0
      || rampBars < 0 || releaseBeats < 0 || nativeTailBars <= 0
      || seamGuardSeconds < 0 || sampleRate <= 0) return null;

  let rampStartSource: number | null = null;
  let rampEndOutput: number | null = null;
  let handoverOutput: number;
  let outgoingEndOutput: number;
  let incomingEntry: number;
  if (plan.mode === 'split' && plan.outgoingRate !== 1 && rampBars > 0) {
    const rampSourceSeconds = rampBars * 4 * 60 / plan.outgoingBpm;
    const rampOutputSeconds = rampBars * 4 * 60
      / (plan.outgoingBpm * (1 + plan.outgoingRate) / 2);
    rampStartSource = input.outgoingCueSeconds - rampSourceSeconds;
    if (rampStartSource < 0) return null;
    rampEndOutput = rampStartSource + rampOutputSeconds;
    handoverOutput = rampEndOutput
      + (input.handoverSeconds - input.outgoingCueSeconds) / plan.outgoingRate;
    outgoingEndOutput = rampEndOutput
      + (input.outgoingDurationSeconds - input.outgoingCueSeconds) / plan.outgoingRate;
    incomingEntry = handoverOutput - input.incomingCueSeconds / plan.incomingRate;
  } else {
    handoverOutput = input.handoverSeconds;
    outgoingEndOutput = input.outgoingDurationSeconds;
    incomingEntry = handoverOutput - input.incomingCueSeconds / plan.incomingRate;
  }

  const releaseDuration = plan.incomingRate === 1 || releaseBeats === 0 ? 0
    : releaseBeats * 60 / (plan.incomingBpm * (plan.incomingRate + 1) / 2);
  const releaseStartOutput = outgoingEndOutput;
  const releaseEndOutput = releaseStartOutput + releaseDuration;
  const incomingResumeSource = (releaseStartOutput - incomingEntry) * plan.incomingRate
    + releaseDuration * (plan.incomingRate + 1) / 2;
  const incomingEndSource = incomingResumeSource + nativeTailBars * 4 * 60 / plan.incomingBpm;
  if (incomingEntry < 0 || incomingEndSource > input.incomingDurationSeconds) return null;

  const outgoingStartOutput = rampStartSource ?? input.outgoingCueSeconds;
  const clipStartSeconds = Math.max(0, Math.min(outgoingStartOutput, incomingEntry) - seamGuardSeconds);
  const clipEndSeconds = releaseEndOutput + nativeTailBars * 4 * 60 / plan.incomingBpm;
  const frame = (seconds: number): number => Math.round((seconds - clipStartSeconds) * sampleRate);
  const clipFrames = Math.round((clipEndSeconds - clipStartSeconds) * sampleRate);
  if (clipFrames <= 0 || clipFrames > 120 * sampleRate) return null;
  const rampStartFrame = rampStartSource === null ? null : frame(rampStartSource);
  const rampEndFrame = rampEndOutput === null ? null : frame(rampEndOutput);
  return {
    planVersion: STEM_BEATS_TEMPO_PLAN_VERSION,
    mode: plan.mode,
    sampleRate,
    clipStartSeconds,
    clipFrames,
    incomingEntrySeconds: incomingEntry,
    handoverOutputSeconds: handoverOutput,
    outgoingEndOutputSeconds: outgoingEndOutput,
    outgoingCueSourceSeconds: input.outgoingCueSeconds,
    outgoingRampStartSourceSeconds: rampStartSource,
    outgoingRampEndOutputSeconds: rampEndOutput,
    incomingReleaseEndOutputSeconds: releaseEndOutput,
    incomingEntryFrame: frame(incomingEntry),
    handoverFrame: frame(handoverOutput),
    outgoingEndFrame: frame(outgoingEndOutput),
    rampStartFrame,
    rampEndFrame,
    releaseStartFrame: frame(releaseStartOutput),
    releaseEndFrame: frame(releaseEndOutput),
    outgoingEndSourceSeconds: input.outgoingDurationSeconds,
    incomingResumeSourceSeconds: incomingResumeSource,
    incomingEndSourceSeconds: incomingEndSource,
  };
}

// Match Python round() at exact half samples.
function roundStemBeatsSample(samples: number): number {
  const lower = Math.floor(samples);
  return samples - lower === .5 ? lower + lower % 2 : Math.round(samples);
}

/** The live splice retains its four-second lead guard and a native bar at the end. */
export function liveStemBeatsTiming(
  outgoing: { bpm: number; sourceSeconds: number; phraseEndSeconds?: number },
  incoming: { bpm: number; sourceSeconds: number },
  outDuration: number, inDuration: number, mode: StemBeatsTempoMode,
) {
  const tempo = planStemBeatsTempo(outgoing.bpm, incoming.bpm, mode === 'split');
  if (!tempo || tempo.mode !== mode) return null;
  if (mode === 'incoming-only' && Math.abs(tempo.incomingRate - 1) < .0001) tempo.incomingRate = 1;
  const period = 60 / tempo.commonBpm;
  if (incoming.sourceSeconds / tempo.incomingRate < 4 * period) return null;
  const plan = buildStemBeatsTempoTimeline(tempo, {
    outgoingCueSeconds:outgoing.sourceSeconds, handoverSeconds:outgoing.phraseEndSeconds ?? outgoing.sourceSeconds,
    incomingCueSeconds:incoming.sourceSeconds, outgoingDurationSeconds:outDuration, incomingDurationSeconds:inDuration,
    rampBars:8, releaseBeats:64, nativeTailBars:1, seamGuardSeconds:4,
  });
  if (!plan) return null;
  const sampleRate = 44100;
  const sample = (seconds: number) => roundStemBeatsSample(seconds * sampleRate);
  const outgoingStartSample = sample(plan.clipStartSeconds);
  const incomingEntryFrame = sample(plan.incomingEntrySeconds) - outgoingStartSample;
  const outgoingEndFrame = sample(plan.outgoingEndOutputSeconds) - outgoingStartSample;
  const handoverFrame = sample(plan.handoverOutputSeconds) - outgoingStartSample;
  const releaseEndFrame = sample(plan.incomingReleaseEndOutputSeconds) - outgoingStartSample;
  const nativeFrames = sample(4 * 60 / incoming.bpm);
  const incomingResumeSample = roundStemBeatsSample(tempo.incomingRate * (outgoingEndFrame - incomingEntryFrame)
    + (tempo.incomingRate + 1) * .5 * (releaseEndFrame - outgoingEndFrame) + nativeFrames);
  if (incomingEntryFrame < sampleRate || incomingResumeSample >= sample(inDuration)
      || incomingResumeSample > 120 * sampleRate || releaseEndFrame + nativeFrames > 120 * sampleRate
      || sample(outDuration) - outgoingStartSample > 120 * sampleRate) return null;
  const start = plan.outgoingRampStartSourceSeconds;
  const end = plan.outgoingRampEndOutputSeconds;
  return {
    tempo, rampStartSeconds:start,
    timing: { sampleRate, outgoingStartSample, incomingEntryFrame, outgoingEndFrame, handoverFrame,
      incomingRate:tempo.incomingRate, releaseCurve:'linear-rate' as const, releaseStartFrame:outgoingEndFrame,
      releaseEndFrame, clipFrames:releaseEndFrame + nativeFrames, incomingResumeSample, tempoPeriodSeconds:period,
      ...(start !== null && end !== null ? { outgoingRamp: {
        startFrame:sample(start)-outgoingStartSample, endFrame:sample(end)-outgoingStartSample,
        rate:tempo.outgoingRate, sourceEndSample:sample(outDuration),
      } } : {}),
    },
  };
}
