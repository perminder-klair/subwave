// What the Mixing Desk polls once a second. The desk, the status in its card's
// header and the Dash's Stop speech button all read it, so it is one hook: the
// same key is one poll, and the header can't describe a different moment from
// the deck under it.
import { useStationFeed } from '../../../hooks/useStationFeed';
import { adminJson, useAdminQuery } from '../../../lib/admin-query';
import { useAdminAuth } from '../../../lib/adminAuth';
import { waveformKeys, type StemTransition } from './stem-preview';

export type VisualEvents = {
  /** A Stop speech pressed now would end something; absent on an older controller. */
  speechOnAir?: boolean;
  preparedSpeech?: boolean;
  speechPreparing?: boolean;
  speechForecasts?: Array<{ voiceId: string; expectedAt: string; durationMs: number; text: string }>;
  jingle?: { airedAt: string; durationMs: number } | null;
  bed?: { airedAt: string; durationMs?: number } | null;
  stemTransition?: StemTransition | null;
  deckAudio?: Array<{ id: string; startedAt?: string; sourceIn: number; sourceOut?: number; crossSec?: number;
    clip?: { file: string; seconds: number }; lead?: { file: string; seconds: number } }>;
  stemStatus?: {
    currentHeadGrid: boolean | null;
    currentTailGrid: boolean | null;
    incomingCue: 'unavailable' | 'suitable' | 'unknown';
    outgoingCue: 'unavailable' | 'suitable' | 'unknown';
    regular: 'unavailable' | 'suitable' | 'verified' | 'unknown';
    stemBeats: 'unavailable' | 'suitable' | 'verified' | 'unknown';
  } | null;
};

export function useVisualEvents() {
  const { nowPlaying, leadMs } = useStationFeed();
  const { adminFetch, hydrated, needsAuth } = useAdminAuth();
  const currentId = nowPlaying?.subsonic_id;
  return useAdminQuery<VisualEvents>({
    key: waveformKeys.events(currentId, leadMs),
    adminFetch,
    enabled: !!currentId && hydrated && !needsAuth,
    staleTime: 0,
    refetchInterval: 1000,
    placeholderData: previous => previous,
    request: (fetcher, signal) => adminJson<VisualEvents>(fetcher,
      `/now-playing/visual-events?id=${encodeURIComponent(currentId!)}&leadMs=${leadMs}`, undefined, signal),
  });
}
