import type { MIX_STYLE } from '../mixing-desk/stem-preview';

export const stemsKeys = {
  status: () => ['stems', 'status'] as const,
  /** Under the Stem Beats family: a new scan can change which pairs fit. */
  pair: (outgoing: string | null, seed: number) => ['library', 'stem-beats', 'pair', outgoing, seed] as const,
};

export type StemCheckId =
  | 'stems-on' | 'mix-chosen' | 'pair-aware' | 'beat-grids' | 'stem-cache'
  | 'separator' | 'quiet-only' | 'dj-mode';
export interface StemCheck { id: StemCheckId; state: 'ok' | 'blocked' | 'unknown' }

interface HandoffTrack { id: string | null; title: string | null; artist: string | null }
export interface StemHandoff {
  kind: 'stem-blend' | 'stem-beats';
  style: string | null;
  outgoing: HandoffTrack;
  incoming: HandoffTrack;
  airedAt: string | null;
}

/** GET /stems/status (controller broadcast/stem-status.ts). */
export interface StemStatus {
  verdict: 'off' | 'blocked' | 'checking' | 'ready';
  checks: StemCheck[];
  presenter: string | null;
  analyzing: boolean;
  handoffs: { looked: number; stems: number; recent: StemHandoff[]; next: StemHandoff | null };
}

interface PairSide { id: string; title: string; artist: string; bpm: number }
/** GET /stems/pair (controller music/stem-pair-finder.ts). */
export interface StemPair { outgoing: PairSide; incoming: PairSide; style: keyof typeof MIX_STYLE; clipSec: number }
