// The admin seam read (GET /dj/seam): what the controller armed for each seam,
// the shape defined once in schemas/transitions.ts (`seamReadSchema`).
//
// A console reads it once a second while a seam is near, so it answers from the
// queue's memory: the items' own stamped flags, the label the queue already
// keeps for the seam on air, the queue's own running-order clock, and the four
// marker files the mixer writes (each a few dozen bytes). The voice marker's
// clip and the pause-and-talk silence are measured once per file and
// remembered (clipSec): a cloud engine's mp3 is measured by reading the whole
// file, which a once-a-second poll must not repeat. A bed's length is the one
// the controller cut it to, which the mixer copies into its marker. It never
// searches the library and never asks the mixer over telnet: BPM and key come
// from the stamp the queue took from the library when the track was queued
// (QueueItem.libraryMix).
//
// Every label comes from the queue's own precedence (queue/pure.ts
// nextTransitionLabel, and seamRecordAtPlay for the seam on air) and every drop
// label from MIX_DROP_REASON_LABELS; this module only projects. A field the
// controller has not stamped is absent, never zeroed.

import { readFileSync } from 'node:fs';
import { config } from '../config.js';
import { MIX_DROP_REASON_LABELS, parseClipQa, type FadeState, type SeamItem, type SeamMarkers, type SeamRead } from '../schemas/transitions.js';
import { TRANSITION_EFFECTS, type TransitionEffect } from '../settings/vocab.js';
import { nextTransitionLabel } from './queue/pure.js';
import { measuredClipDurationMs } from './queue/voice-io.js';
import { parseVoiceMarker } from './queue/voice-marker.js';
import type { QueueItem } from './queue/types.js';
import { askedBySide, pendingLapse, standingAsk } from './seam-ask-policy.js';

export interface SeamReadInput {
  nowMs: number;
  current: QueueItem | null;
  /** effectiveStartedAtMs(current): the on-air start past any idle pause,
   *  and past a jingle ahead of it, capped at now. */
  currentStartedAtMs: number | null;
  /** heardAtMs(current): when it was first heard after a between-tracks
   *  jingle (#2519), uncapped; null when nothing delayed it. */
  currentHeardAtMs?: number | null;
  /** The label recorded for the seam into `current` when it started, or
   *  undefined when the queue has none (a restart since it started). */
  currentSeamLabel: string | null | undefined;
  upcoming: QueueItem[];
  /** queue.upcomingTiming(), index-aligned with `upcoming`. */
  timing: { durationSec: number | null; airsInSec: number | null }[];
  currentDurationSec: number | null;
  /** How long it is on air where stem clips add to that (queue/pure.ts
   *  onAirSecWith), or null. */
  currentOnAirSec?: number | null;
  crossfadeSec: number | null;
  enabledEffects: readonly TransitionEffect[];
  markers: SeamMarkers;
  /** Fade out now (S7): the length a fade would run on this station. */
  fadeOutSec?: number;
  /** The fade running now (queue.fadeOnAir), or null. */
  fade?: FadeState | null;
  /** Index-aligned with `upcoming`: an operator ask can still land on the row
   *  (the drain has not reached it), `entry` when only an entry ask can (a row
   *  reopened by a queue edit, seam-ask-policy.ts entryReopened). Absent: none
   *  is marked. */
  takesAsk?: (boolean | 'entry')[];
}

const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const yes = (v: unknown): true | undefined => (v === true ? true : undefined);
const tenth = (v: number | null | undefined) => (v == null ? undefined : Math.round(v * 10) / 10);

// BPM and key: the track's own analysis when it carries any, else the
// library's, stamped on the item when it was queued (QueueItem.libraryMix,
// #2584). The same precedence as queue.mixAnalysisFor, read from memory.
function bpmAndKey(item: QueueItem): { bpm?: number; musicalKey?: string } {
  const t = item.track;
  const own = t.bpm != null || t.musicalKey != null;
  const bpm = own ? t.bpm : item.libraryMix?.bpm;
  const musicalKey = own ? t.musicalKey : item.libraryMix?.musicalKey;
  return { bpm: num(bpm), musicalKey: str(musicalKey) };
}

// `prev` is the track an upcoming item follows, which decides whether its
// entry ask still stands; undefined for the item on air, whose ask is history.
// A sent row's ask is read as stored too: its stamps are in the mixer, and a
// lapse its `armed` contradicts would misreport the seam (#2518).
function projectItem(item: QueueItem, durationSec: number | null, prev?: QueueItem | null): Omit<SeamItem, 'seamIn'> {
  const t = item.track;
  const sent = item.sent === true;
  const ask = t.transitionAsk;
  const waiting = prev !== undefined && !sent;
  const prevId = prev?.track?.id ?? null;
  const operatorAsk = waiting ? standingAsk(t.operatorAsk, prevId) : t.operatorAsk;
  const operatorAskLapsed = (waiting ? pendingLapse(t.operatorAsk, prevId) : null) ?? t.operatorAskLapsed;
  return {
    id: t.id ?? null,
    title: t.title ?? null,
    artist: t.artist ?? null,
    ...bpmAndKey(item),
    headBpm: item.libraryMix?.headBpm,
    tailBpm: num(item.libraryMix?.tailBpm),
    gainDb: num(t.gainDb),
    durationSec: tenth(durationSec),
    sent,
    armed: sent
      ? Object.fromEntries(TRANSITION_EFFECTS.map(k => [k, t[k] === true])) as Record<TransitionEffect, boolean>
      : null,
    washoutAuto: yes(t.washoutAuto),
    washoutDelaySec: num(t.washoutDelay),
    chopPeriodSec: num(t.chopPeriod),
    loopBarSec: num(t.loopBar),
    crossSec: num(t.crossSec),
    showFade: yes(t.showFade),
    stemSeam: yes(item.stemSeam),
    stemBlend: item.stemBlend && item.stemBlend.kind !== 'stem-beats' ? true : undefined,
    stemBeats: item.stemBlend?.kind === 'stem-beats' ? true : undefined,
    // Re-read leniently: a saved queue can carry anything here.
    clipQa: item.stemBlend ? parseClipQa(item.stemBlend.qa) : undefined,
    transitionAsk: ask,
    // Per side: an operator ask outranks the DJ's on its own side only
    // (seam-ask-policy.ts askedBySide). applyMixTransition records the DJ's
    // ask only on an AI pick (aiPicked).
    askedBy: askedBySide(operatorAsk, !!ask && item.aiPicked === true) ?? undefined,
    operatorAsk: operatorAsk ? { ...operatorAsk } : undefined,
    operatorAskLapsed: operatorAskLapsed ? { ...operatorAskLapsed } : undefined,
    mixDrops: (t.mixDrops ?? []).map(d => ({
      effect: d.effect,
      reason: d.reason,
      label: MIX_DROP_REASON_LABELS[d.reason] ?? d.reason,
      ...(d.auto ? { auto: true as const } : {}),
    })),
    bedded: yes(item.bedded),
    bedEntrySec: num(item.bedEntrySec),
    bedDelaySec: num(item.bedDelaySec),
    pauseDelaySec: num(item.pauseDelaySec),
    cueInSec: num(item.cueInSec),
    cueOutSec: num(item.cueOutSec),
  };
}

export function buildSeamRead(input: SeamReadInput): SeamRead {
  const { current, upcoming, timing, nowMs } = input;
  const enabled = new Set(input.enabledEffects);
  return {
    asOf: nowMs,
    airsAtIs: 'fade-start',
    airsAtFrom: 'heard',
    asksAhead: true,
    crossfadeSec: input.crossfadeSec ?? undefined,
    switchedOff: TRANSITION_EFFECTS.filter(k => !enabled.has(k)),
    current: current
      ? {
          ...projectItem(current, input.currentDurationSec),
          startedAt: input.currentStartedAtMs ?? undefined,
          ...(input.currentOnAirSec != null ? { onAirSec: tenth(input.currentOnAirSec) } : {}),
          ...(input.currentHeardAtMs != null ? { heardAt: Math.round(input.currentHeardAtMs) } : {}),
          seamIn: { label: input.currentSeamLabel ?? null, source: 'recorded' },
        }
      : null,
    upcoming: upcoming.map((item, n) => {
      const prev = n === 0 ? current : upcoming[n - 1];
      const airsInSec = timing[n]?.airsInSec;
      return {
        ...projectItem(item, timing[n]?.durationSec ?? null, prev),
        ...(input.takesAsk?.[n] ? { takesAsk: true as const } : {}),
        ...(input.takesAsk?.[n] === 'entry' ? { takesAskSide: 'entry' as const } : {}),
        airsAt: airsInSec == null ? undefined : Math.round(nowMs + airsInSec * 1000),
        seamIn: { label: nextTransitionLabel(prev, item), source: 'armed' },
      };
    }),
    markers: input.markers,
    ...(input.fadeOutSec != null ? { fadeOut: { durationSec: input.fadeOutSec } } : {}),
    ...(input.fade ? { fade: { ...input.fade } } : {}),
  };
}

// ----------------------------------------------------------------- markers

// Liquidsoap's time() is unix SECONDS (float), like every marker in state/.
const stampMs = (v: unknown): number | undefined => {
  const sec = Number(v);
  return Number.isFinite(sec) && sec > 0 ? Math.round(sec * 1000) : undefined;
};
const basename = (v: unknown) => str(v)?.split('/').pop() || undefined;

function readJson(file: string): Record<string, unknown> | null {
  try {
    const m = JSON.parse(readFileSync(file, 'utf8'));
    return m && typeof m === 'object' ? m : null;
  } catch {
    return null; // absent (nothing of this kind has aired) or half-written
  }
}

// A rendered clip's measured length in seconds, from its own header. A clip
// (a spoken line, a pause-and-talk silence) never changes once written, and its
// marker keeps naming the last one after it ends, so the answer for the latest
// path of each kind is remembered: one entry per kind, replaced when its marker
// names a new file. An unreadable clip is remembered as unmeasured.
type ClipKind = 'voice' | 'pauseTalk';
const clipLen = new Map<ClipKind, { path: string; sec: number | undefined }>();

function clipSec(kind: ClipKind, path: unknown): number | undefined {
  if (typeof path !== 'string' || !path) return undefined;
  let hit = clipLen.get(kind);
  if (hit?.path !== path) {
    const ms = measuredClipDurationMs(path);
    hit = { path, sec: ms && ms > 0 ? tenth(ms / 1000) : undefined };
    clipLen.set(kind, hit);
  }
  return hit.sec;
}

// The mixer writes an unannotated length as 0 and an unannotated fade as -1
// (radio.liq's bed branch), so a length must be positive and a fade may be 0.
const positive = (v: unknown): number | undefined => {
  const n = num(v);
  return n != null && n > 0 ? n : undefined;
};
const nonNegative = (v: unknown): number | undefined => {
  const n = num(v);
  return n != null && n >= 0 ? n : undefined;
};

// The spoken clips that aired lately, oldest first. voice-playing.json names
// only the mixer's latest clip, so each line of a multi-voice exchange replaces
// the one before it there, and a console that reads every few seconds would
// draw one speaker of three. The queue records each clip as its air time is
// measured (onSpoken); a clip whose air time is unknown is not recorded, and
// the list starts empty after a restart, when `voice` still names the latest.
// readSeamMarkers drops the clips that have aged out as it reads, so the list
// stays bounded by time as well as by SPOKEN_MAX.
const SPOKEN_KEEP_MS = 120_000;
const SPOKEN_MAX = 24;
type SpokenClip = NonNullable<SeamMarkers['voices']>[number];
const spokenClips: SpokenClip[] = [];

export function noteSpokenClip(clip: {
  voiceId: string;
  airedAt: number | null;
  channel: 'say' | 'intro';
  kind: string;
  personaName?: string | null;
  durationMs: number;
}): void {
  if (clip.airedAt == null || spokenClips.some(c => c.voiceId === clip.voiceId)) return;
  spokenClips.push({
    startedAt: clip.airedAt,
    voiceId: clip.voiceId,
    channel: clip.channel,
    kind: clip.kind,
    ...(clip.personaName ? { personaName: clip.personaName } : {}),
    ...(Number.isFinite(clip.durationMs) && clip.durationMs > 0 ? { durationSec: tenth(clip.durationMs / 1000) } : {}),
  });
  // Lines are recorded as they air, but two awaits can settle out of order.
  spokenClips.sort((a, b) => a.startedAt - b.startedAt);
  if (spokenClips.length > SPOKEN_MAX) spokenClips.splice(0, spokenClips.length - SPOKEN_MAX);
}

/** The operator stopped this clip `heardMs` in (#2759). */
export function cutSpokenClip(voiceId: string, heardMs: number): void {
  const clip = spokenClips.find(c => c.voiceId === voiceId);
  if (clip) clip.durationSec = tenth(heardMs / 1000);
}

// Test seam: forget every recorded clip.
export function resetSpokenClips(): void {
  spokenClips.length = 0;
}

// The latest start of each marker the mixer writes. A file that is absent,
// unreadable or carries no usable stamp leaves its kind absent.
export function readSeamMarkers(nowMs: number = Date.now()): SeamMarkers {
  const out: SeamMarkers = {};

  // By its end, not its start: a long line stays while it plays.
  const fresh = spokenClips.filter(c => c.startedAt + (c.durationSec ?? 0) * 1000 > nowMs - SPOKEN_KEEP_MS);
  if (fresh.length !== spokenClips.length) spokenClips.splice(0, spokenClips.length, ...fresh);
  if (fresh.length) out.voices = fresh.map(c => ({ ...c }));

  const j = readJson(config.liquidsoap.jinglePlayingFile);
  const jAt = stampMs(j?.startedAt);
  if (j && jAt) {
    const dur = num(j.durationSec);
    const queued = num(j.queuedSec);
    out.jingle = {
      startedAt: jAt,
      filename: basename(j.filename),
      // 0 is the mixer's "unmeasured" (radio.liq jingle_duration).
      durationSec: dur && dur > 0 ? dur : undefined,
      queuedSec: queued && queued > 0 ? queued : undefined,
      placement: j.placement === 'over' ? 'over' : 'between',
    };
  }

  const b = readJson(config.liquidsoap.bedPlayingFile);
  const bAt = stampMs(b?.startedAt);
  if (b && bAt) {
    out.bed = {
      startedAt: bAt,
      filename: basename(b.filename),
      // The length the controller cut it to (bedUri's subwave_bed_*), not
      // the file's: on air from startedAt for durationSec. Absent from a
      // mixer that does not copy them.
      durationSec: positive(b.durationSec),
      crossSec: nonNegative(b.crossSec),
      entrySec: nonNegative(b.entrySec),
    };
  }

  try {
    const v = parseVoiceMarker(readFileSync(config.liquidsoap.voicePlayingFile, 'utf8'));
    if (v) {
      out.voice = {
        startedAt: v.airedAt,
        voiceId: v.voiceId,
        channel: v.channel ?? undefined,
        filename: basename(v.filename),
        // Measured from the clip's own header (the path the mixer was handed
        // is one the controller wrote); absent when it can't be read, never
        // a guess: a consumer drawing the clip's length falls back itself.
        durationSec: clipSec('voice', v.filename),
      };
    }
  } catch {
    // no voice has aired, or a mixer that writes no voice marker
  }

  const p = readJson(config.liquidsoap.pauseTalkPlayingFile);
  const pAt = stampMs(p?.startedAt);
  if (p && pAt) {
    out.pauseTalk = {
      startedAt: pAt,
      pauseId: str(p.pauseId),
      filename: basename(p.filename),
      // The silence WAV the controller wrote (audio/wav-silence.ts), read
      // from its header; it is kept an hour, past any seam it belongs to.
      durationSec: clipSec('pauseTalk', p.filename),
    };
  }

  return out;
}
