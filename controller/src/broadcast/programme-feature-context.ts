// Internal programme context. Only its sanitized `episode.brief` view crosses
// into a model prompt; queue and picker observations are never source evidence.

import type { QueueApi, QueueItem, Track } from './queue.js';
import type { SessionContext } from './session.js';
import * as session from './session.js';
import { currentPlacement } from './placed-line.js';
import { episodeBriefForPrompt, type EpisodeBrief, type EpisodeBriefPromptView } from './episode-brief.js';

const TEXT_MAX = 600;

export interface ProgrammeFeatureEvidence {
  mode: 'local-programme-evidence';
  groundingRules: string[];
  tracks: {
    current: ReturnType<typeof trackFacts> | null;
    previous: ReturnType<typeof trackFacts> | null;
    next: ReturnType<typeof trackFacts> | null;
  };
  queue: {
    depth: number;
    nextOrigin: 'listener-request' | 'operator' | 'ai' | 'unknown' | null;
  };
  picker: {
    rationale: string;
    trackId: string | null;
    title: string | null;
    artist: string | null;
  } | null;
  episode: {
    show: { id: string | null; name: string | null; topic: string | null };
    featureTopic: string | null;
    angle: string | null;
    preparationSubject: string | null;
    editorial: string | null;
    brief?: EpisodeBriefPromptView | null;
  };
}

function text(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.replace(/\s+/g, ' ').trim();
  return clean ? clean.slice(0, TEXT_MAX) : null;
}

function number(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function trackFacts(track: Track | null | undefined) {
  if (!track) return null;
  const out = {
    id: text(track.id),
    title: text(track.title),
    artist: text(track.artist),
    album: text(track.album),
    year: number(track.year),
    bpm: number(track.bpm),
    musicalKey: text(track.musicalKey),
  };
  return Object.values(out).some(value => value != null) ? out : null;
}

function origin(item: QueueItem | null | undefined): ProgrammeFeatureEvidence['queue']['nextOrigin'] {
  if (!item) return null;
  if (item.requestedBy && !item.operator) return 'listener-request';
  if (item.operator) return 'operator';
  if (item.aiPicked) return 'ai';
  return 'unknown';
}

function placedNext(queue: QueueApi): QueueItem | null {
  const placement = currentPlacement();
  if (!placement) return queue.upcoming[0] ?? null;
  return queue.upcoming.find(item => queue.qidOf(item) === placement.before) ?? null;
}

export function buildProgrammeFeatureEvidence(
  queue: QueueApi,
  ctx: SessionContext,
  {
    show,
    featureTopic,
    angle,
    episodeBrief = null,
  }: {
    show: { id?: unknown; name?: unknown; topic?: unknown };
    featureTopic: unknown;
    angle: unknown;
    episodeBrief?: EpisodeBrief | null;
  },
): ProgrammeFeatureEvidence {
  const placing = currentPlacement() != null;
  const nextItem = placedNext(queue);
  const pick = session.latestPickRationale();
  const programme = session.getProgramme();
  return {
    mode: 'local-programme-evidence',
    groundingRules: [
      'Write only from this packet and the programme brief.',
      'Track metadata and skillLocal are the only factual source fields.',
      'picker.rationale explains musical flow only; never turn it into a date, credit, biography, quote or statistic.',
      'tracks.current describes what was on air when this line was written; use past tense, not a current or coming-up cue.',
    ],
    tracks: {
      current: placing ? null : trackFacts(queue.current?.track),
      previous: trackFacts(queue.history[0]?.track),
      next: trackFacts(nextItem?.track),
    },
    queue: {
      depth: queue.upcoming.length,
      nextOrigin: origin(nextItem),
    },
    picker: pick ? {
      rationale: text(pick.text) || '',
      trackId: text(pick.trackId),
      title: text(pick.title),
      artist: text(pick.artist),
    } : null,
    episode: {
      show: {
        id: text(show.id),
        name: text(show.name),
        topic: text(show.topic),
      },
      featureTopic: text(featureTopic),
      angle: text(angle),
      preparationSubject: text(programme?.preparationSubject),
      editorial: text(ctx.episodeEditorial),
      brief: episodeBrief ? episodeBriefForPrompt(episodeBrief) : null,
    },
  };
}

