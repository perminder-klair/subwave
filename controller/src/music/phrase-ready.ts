// The facts behind a Hot Mix pick's phrase-ready preference
// (phrase-ready-policy.ts decides): each candidate's measured bars, on the line
// a seam would be planned on, and its silence trim. A verdict is remembered on
// everything it depends on (hot-mix-grid.ts hotMixStructureKey, the phrase
// length, the cue-in), so a pick parses bars only for a track that changed or
// was never judged.
//
// Fails toward the order it was given: with no library database every candidate
// is tier 2, and a list of one tier keeps its order.

import { hotMixHeadBpm, hotMixStructureFor, hotMixStructureKey } from './hot-mix-grid.js';
import * as library from './library.js';
import { resolveSilenceTrim } from './silence-trim.js';
import { phraseReadyVerdict, preferPhraseReady, type PhraseReadyTier } from './phrase-ready-policy.js';

const VERDICTS_MAX = 20_000;
const verdicts = new Map<string, { key: string; tier: PhraseReadyTier }>();

export function clearPhraseReadyCache(): void {
  verdicts.clear();
}

// What this reads of a candidate, whichever shape it came in (a Subsonic
// child, a library row, the tools' slim projection).
type Candidate = { id?: unknown; bpm?: unknown; duration?: unknown; duration_sec?: unknown; durationSec?: unknown } | null | undefined;

// One candidate's tier (2 when unknown). Never throws.
export function phraseReadyTierOf(track: unknown, bars: number): PhraseReadyTier {
  const c = track as Candidate;
  const id = typeof c?.id === 'string' ? c.id : '';
  if (!id) return 2;
  try {
    const head = hotMixHeadBpm(library.get(id)?.bpm, c!.bpm);
    const measured = hotMixStructureKey(id, head);
    if (measured == null) return 2;
    // The cue-in the queue plans the seam with: the trim of the track as a
    // pick queues it (enqueue.ts trackFields: its id and length).
    const duration = (c!.duration ?? c!.duration_sec ?? c!.durationSec ?? null) as number | string | null;
    const cueInSec = resolveSilenceTrim({ id, duration }).cueInSec ?? 0;
    const key = `${measured}|${bars}|${cueInSec}`;
    const known = verdicts.get(id);
    if (known?.key === key) return known.tier;
    const { tier } = phraseReadyVerdict(hotMixStructureFor(id, head).structure, bars, cueInSec);
    verdicts.delete(id);
    verdicts.set(id, { key, tier });
    if (verdicts.size > VERDICTS_MAX) verdicts.delete(verdicts.keys().next().value!);
    return tier;
  } catch {
    return 2;
  }
}

// Each candidate's tier by id.
export function phraseReadyTiers(tracks: readonly unknown[], bars: number): Map<string, PhraseReadyTier> {
  const out = new Map<string, PhraseReadyTier>();
  for (const t of tracks) {
    const id = (t as Candidate)?.id;
    if (typeof id === 'string' && id && !out.has(id)) out.set(id, phraseReadyTierOf(t, bars));
  }
  return out;
}

// The list in tier order, with the tiers it was ordered on. A fresh array.
export function orderPhraseReady<T>(tracks: readonly T[], bars: number): { tracks: T[]; tiers: Map<string, PhraseReadyTier> } {
  const tiers = phraseReadyTiers(tracks, bars);
  return { tracks: preferPhraseReady(tracks, (t) => tiers.get((t as Candidate)?.id as string) ?? 2), tiers };
}
