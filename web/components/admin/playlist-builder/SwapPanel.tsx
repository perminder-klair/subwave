'use client';

// Stand-ins for one deck track, under its row: what sounds like it, then what
// reads like it (POST /playlists/similar). Each can be heard before it is used,
// and says how it would mix out of the track above, so a swap can fix a rough
// seam as well as a wrong song.

import type { AdminFetch } from '@/lib/admin-query';
import { Button } from '../../ui/button';
import type { PreviewStatus } from '../library/preview-player';
import { SeamMark } from './bits';
import { useSimilarTracksQuery } from './queries';
import { CoverPlay } from './TrackRow';
import type { DraftTrack } from './types';
import { fmtDur } from './types';

export function SwapPanel({ adminFetch, track, afterId, exclude, previewStatusOf, onPreview, onUse, onClose }: {
  adminFetch: AdminFetch;
  track: DraftTrack;
  // The track above, which a stand-in would follow. '' on the first row.
  afterId: string;
  // Everything already in the deck: a stand-in is never a duplicate.
  exclude: readonly string[];
  previewStatusOf: (id: string) => PreviewStatus | null;
  onPreview: (t: DraftTrack) => void;
  onUse: (t: DraftTrack) => void;
  onClose: () => void;
}) {
  const similar = useSimilarTracksQuery(adminFetch, { trackId: track.id, afterId, exclude });
  const rows = similar.data ?? [];
  return (
    <div className="border-t border-separator-soft bg-ink-soft px-3 pt-2.5 pb-3.5 sm:px-6">
      <div className="mb-2 flex items-center justify-between gap-3">
        <span className="font-mono text-[10px] font-bold tracking-[0.16em] text-muted uppercase">
          Swap “{track.title}” for
        </span>
        <button type="button" onClick={onClose} className="font-mono text-[10px] text-muted underline-offset-2 hover:text-ink hover:underline">
          close
        </button>
      </div>
      {similar.isPending ? (
        <div className="grid gap-1.5" aria-busy="true">
          {[0, 1, 2].map(i => <div key={i} className="h-[52px] animate-pulse border border-separator-soft bg-bg" />)}
        </div>
      ) : similar.isError ? (
        <p className="font-mono text-[11px] text-vermilion">Could not look for similar tracks. Close this and try again.</p>
      ) : rows.length === 0 ? (
        <p className="font-mono text-[11px] leading-[1.5] text-muted">
          Nothing close enough that is not already in the set. Similar tracks come from the library&apos;s sound and text indexes, so a track the analysis has not reached has none yet.
        </p>
      ) : (
        <div className="grid gap-1.5">
          {rows.map(s => (
            <div key={s.id} className="flex items-center gap-3 border border-separator-soft bg-bg px-2 py-1.5">
              <CoverPlay track={s} status={previewStatusOf(s.id)} onPress={() => onPreview(s)} size="sm" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-semibold">{s.title}</span>
                <span className="block truncate font-mono text-[10px] text-muted">
                  {s.artist}{s.bpm ? ` · ${Math.round(s.bpm)} bpm` : ''}{s.key ? ` · ${s.key}` : ''} · {fmtDur(s.durationSec)}
                </span>
              </span>
              {afterId && <SeamMark seam={s.seam} className="flex-none" />}
              <Button variant="secondary" size="sm" className="flex-none" onClick={() => onUse(s)}>Use</Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
