// What the admin Stems page says about this station: whether a stem transition
// can air at all, what is in the way when it can't, and which of the latest
// handoffs used one.
//
// It decides nothing on air. The New Style stand-down comes from
// regular-stem-mode.ts and quiet-only from analyze-quiet-pure.ts, handed in by
// the route, so the page can never disagree with the drain about those. The
// rest are the plain conditions stem-blend.ts and stem-beats.ts refuse on
// before they look at a pair. Pair-by-pair misses (tempo, no cues, a trim) are
// not here: they are ordinary, and the usual transition plays.
//
// Pure: no settings, queue or analyzer imports.

export type StemCheckId =
  | 'stems-on' | 'mix-chosen' | 'pair-aware' | 'beat-grids' | 'stem-cache'
  | 'separator' | 'quiet-only' | 'dj-mode';

/** `unknown`: not probed yet, never shown as a fault. */
export type StemCheckState = 'ok' | 'blocked' | 'unknown';
export interface StemCheck { id: StemCheckId; state: StemCheckState }

export interface StemStatusFacts {
  stemsEnabled: boolean;
  style: 'legacy' | 'new-style';
  blends: boolean;
  beats: boolean;
  legacyBlends: boolean;
  pairDrain: boolean;
  wholeTrackGrids: boolean;
  stemCache: boolean;
  /** Demucs on the analyzer that is running; null before the first probe. */
  separator: boolean | null;
  quietOnly: boolean;
  djMode: boolean;
}

const check = (id: StemCheckId, ok: boolean | null): StemCheck =>
  ({ id, state: ok === null ? 'unknown' : ok ? 'ok' : 'blocked' });

export function stemChecks(f: StemStatusFacts): StemCheck[] {
  const newStyle = f.style === 'new-style';
  return [
    check('stems-on', f.stemsEnabled),
    check('mix-chosen', newStyle ? f.blends || f.beats : f.legacyBlends),
    check('pair-aware', f.pairDrain),
    // New Style plans from whole-track grids and separates at pick time, which
    // quiet-only analysis pauses. Legacy mixes only what the cache holds.
    ...(newStyle
      ? [check('beat-grids', f.wholeTrackGrids), check('quiet-only', !f.quietOnly)]
      : [check('stem-cache', f.stemCache)]),
    check('separator', f.separator),
    check('dj-mode', f.djMode),
  ];
}

/** Off is a choice, not a fault, so it is its own verdict. */
export function stemVerdict(checks: readonly StemCheck[]): 'off' | 'blocked' | 'checking' | 'ready' {
  if (checks.some(c => c.id === 'stems-on' && c.state === 'blocked')) return 'off';
  if (checks.some(c => c.state === 'blocked')) return 'blocked';
  return checks.some(c => c.state === 'unknown') ? 'checking' : 'ready';
}

interface HandoffTrack { id?: string | null; title?: string | null; artist?: string | null }
export interface HandoffItem {
  track: HandoffTrack;
  startedAt?: string | null;
  stemSeam?: boolean;
  stemBlend?: {
    kind?: string;
    incomingTrackId?: string;
    regular?: { style?: string };
    beatsPlayback?: { style?: string };
  } | null;
}

const trackOf = (t: HandoffTrack) => ({ id: t.id ?? null, title: t.title ?? null, artist: t.artist ?? null });

function handoff(outgoing: HandoffItem | null | undefined, incoming: HandoffItem | null | undefined) {
  const blend = outgoing?.stemBlend;
  if (!outgoing || !incoming?.stemSeam || !blend) return null;
  // A clip rendered for a pair a queue edit has since split is not this join's.
  if (blend.incomingTrackId && blend.incomingTrackId !== incoming.track.id) return null;
  return {
    kind: blend.kind === 'stem-beats' ? 'stem-beats' as const : 'stem-blend' as const,
    style: blend.beatsPlayback?.style ?? blend.regular?.style ?? null,
    outgoing: trackOf(outgoing.track),
    incoming: trackOf(incoming.track),
    airedAt: incoming.startedAt ?? null,
  };
}

/** `history` is newest first, as the queue keeps it. */
export function stemHandoffs(input: {
  current: HandoffItem | null;
  history: readonly HandoffItem[];
  upcoming: readonly HandoffItem[];
  look?: number;
}) {
  const played = [...(input.current ? [input.current] : []), ...input.history].slice(0, (input.look ?? 20) + 1);
  const joins = played.slice(0, -1).map((incoming, i) => handoff(played[i + 1], incoming));
  const ahead = [input.current, ...input.upcoming];
  const next = ahead.slice(1).map((incoming, i) => handoff(ahead[i], incoming)).find(Boolean) ?? null;
  const recent = joins.filter(j => j !== null);
  return { looked: joins.length, stems: recent.length, recent: recent.slice(0, 5), next };
}
