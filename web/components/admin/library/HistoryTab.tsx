'use client';

import { Fragment, useState, type ReactNode } from 'react';
import { RefreshCw, ListPlus } from 'lucide-react';
import { Card, Btn } from '../ui';
import { cn } from '../../../lib/cn';
import { num } from '../LibraryTaggingPanel';
import { SkeletonRows } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/ui/empty-state';
import { PAGE_SIZE } from './types';
import type { BlockType, LikeIndex, PlayEntry, Track } from './types';
import { PreviewBar, PreviewButton, usePreviewControls } from './PreviewControls';
import { BlockMenu, HeartButton, likeStateFor } from './row-actions';
import { historySeamLine } from '../../../lib/transitionStats';
import { CHECK_HIT } from './bits';
import { historyPageTracks } from './history-selection';

function playDayLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today.getTime() - 86400000);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
}

// A play is an air-time snapshot, not a library row, so the thumb and the shared
// row actions get a Track composed from it. `trackId` is null when the annotated
// URI carried no `subsonic_id` — untracked auto-playlist plays, mainly (see the
// `sourceTrackId` note in broadcast/queue.ts). Nothing is ever nulled after the
// fact, so this says nothing about whether the track is still in the library: a
// removed track keeps its id here and its actions fail at the server. The thumb
// still gets the words for its letter tile, but an id-less play has nothing to
// heart, block or queue, so it renders the dash below instead of dead buttons.
function historyTrack(p: PlayEntry): Track {
  return {
    id: p.trackId || '',
    title: p.title || undefined,
    artist: p.artist || undefined,
    album: p.album || undefined,
  };
}

function playSourceLabel(p: PlayEntry): string {
  if (p.source === 'request') return p.requestedBy ? `request · ${p.requestedBy}` : 'request';
  if (p.source === 'ai') return 'DJ pick';
  if (p.source === 'operator') return 'operator';
  return 'auto';
}

export function HistoryTab({
  rows, total, page, setPage, loading, queuing, onQueue, onRefresh,
  likeIndex, liking, onToggleLike, blocking, onBlock,
  selected, onToggleSelect, onToggleAll, selectionBar,
}: {
  rows: PlayEntry[] | null;
  total: number;
  page: number;
  setPage: (fn: (p: number) => number) => void;
  loading: boolean;
  queuing: string | null;
  onQueue: (t: Track) => void;
  onRefresh: () => void;
  // Same actions, same handlers and same optimistic cache as the Browse rows —
  // the heart state comes from the shared index, so a heart set on either tab
  // shows on the other with no refetch (#1600).
  likeIndex: LikeIndex;
  liking: string | null;
  onToggleLike: (t: Track, liked: boolean) => void;
  blocking: string | null;
  onBlock: (t: Track, type: BlockType) => void;
  // The Library selection is a set of track ids, so a track aired twice on the
  // page ticks on both rows; a play with no track id has nothing to tick.
  selected: Set<string>;
  onToggleSelect: (id: string) => void;
  onToggleAll: (rows: Track[]) => void;
  // The shared selection bar, rendered directly above the list.
  selectionBar?: ReactNode;
}) {
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  return (
    <>
      {selectionBar}

      <Card
        title="Play history"
        sub={rows ? `${num(total)} play${total === 1 ? '' : 's'} on record — every aired track, with how it was picked and what show was on` : ''}
        right={
          <Btn sm onClick={onRefresh} disabled={loading}>
            <RefreshCw size={11} /> {loading ? 'Loading…' : 'Refresh'}
          </Btn>
        }
        bodyClass="!p-0"
      >
        {!rows || rows.length === 0 ? (
          loading || !rows ? (
            <SkeletonRows rows={4} className="m-4" />
          ) : (
            <EmptyState
              compact
              title="Nothing on record yet"
              description="Plays are logged from the moment this version starts airing tracks."
            />
          )
        ) : (
          <HistoryRows
            rows={rows}
            loading={loading}
            queuing={queuing}
            onQueue={onQueue}
            likeIndex={likeIndex}
            liking={liking}
            onToggleLike={onToggleLike}
            blocking={blocking}
            onBlock={onBlock}
            selected={selected}
            onToggleSelect={onToggleSelect}
            onToggleAll={onToggleAll}
          />
        )}
      </Card>

      {total > PAGE_SIZE && (
        <div className="flex flex-wrap items-center justify-between gap-y-2 text-[11px] text-muted">
          <span className="mono-num">
            {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, total)} of {num(total)}
          </span>
          <span className="flex items-center gap-2">
            <Btn sm disabled={page === 0} onClick={() => setPage(p => Math.max(0, p - 1))}>‹ prev</Btn>
            <span className="mono-num">page {page + 1} of {totalPages}</span>
            <Btn sm disabled={page + 1 >= totalPages} onClick={() => setPage(p => p + 1)}>next ›</Btn>
          </span>
        </div>
      )}
    </>
  );
}

// Split from HistoryTab so the preview hooks run only while rows are on screen
// (the skeleton and the empty state render no player), as TrackTable's
// TrackRows does: the preview stops when the last list showing rows leaves.
function HistoryRows({
  rows, loading, queuing, onQueue, likeIndex, liking, onToggleLike, blocking, onBlock,
  selected, onToggleSelect, onToggleAll,
}: {
  rows: PlayEntry[];
  loading: boolean;
  queuing: string | null;
  onQueue: (t: Track) => void;
  likeIndex: LikeIndex;
  liking: string | null;
  onToggleLike: (t: Track, liked: boolean) => void;
  blocking: string | null;
  onBlock: (t: Track, type: BlockType) => void;
  selected: Set<string>;
  onToggleSelect: (id: string) => void;
  onToggleAll: (rows: Track[]) => void;
}) {
  const { snap, player, linkFor } = usePreviewControls();
  // A track can list several times here: the bar goes under the play the
  // operator pressed, not under every play of that track.
  const [previewPlay, setPreviewPlay] = useState<PlayEntry['id'] | null>(null);
  // The page's tickable tracks, once each (a track can air twice on a page).
  const pageTracks = historyPageTracks(rows, historyTrack);
  const allSelected = pageTracks.length > 0 && pageTracks.every(t => selected.has(t.id));
  return (
    <div className={cn(loading && 'opacity-60 transition-opacity')}>
      {pageTracks.length > 0 && (
        <div className="lib-colhead !flex items-center gap-3">
          <label className={CHECK_HIT}>
            <input
              type="checkbox"
              checked={allSelected}
              onChange={() => onToggleAll(pageTracks)}
              aria-label={allSelected ? 'deselect the tracks on this page' : 'select the tracks on this page'}
            />
          </label>
          <span>{allSelected ? 'deselect this page' : 'select this page'}</span>
        </div>
      )}
      {rows.map((p, i) => {
        const day = playDayLabel(p.playedAt);
        const prev = i > 0 ? rows[i - 1] : null;
        const prevDay = prev ? playDayLabel(prev.playedAt) : null;
        const time = new Date(p.playedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
        const track = historyTrack(p);
        const seam = historySeamLine(p);
        return (
          <Fragment key={p.id}>
            {day !== prevDay && (
              <div className="caption border-b border-dashed border-[var(--separator-strong)] px-4 py-1.5 text-muted">{day}</div>
            )}
            <div className="flex flex-wrap items-center gap-3 border-b border-dashed border-[var(--separator-strong)] px-4 py-2.5 last:border-b-0 sm:flex-nowrap">
              {p.trackId ? (
                <label className={CHECK_HIT}>
                  <input
                    type="checkbox"
                    checked={selected.has(p.trackId)}
                    onChange={() => onToggleSelect(p.trackId as string)}
                    aria-label={`select ${p.title || 'track'}`}
                  />
                </label>
              ) : (
                // Keeps the column: a play with no track id has nothing to tick.
                <span className="w-[13px] shrink-0" aria-hidden />
              )}
              <span className="mono-num w-11 shrink-0 text-[11px] text-muted" title={new Date(p.playedAt).toLocaleString('en-GB')}>
                {time}
              </span>
              <PreviewButton
                track={track}
                snap={snap}
                active={snap.id === track.id && previewPlay === p.id}
                onPress={() => {
                  if (!(snap.id === track.id && previewPlay === p.id)) player?.stop();
                  setPreviewPlay(p.id);
                  void player?.toggle(track.id, linkFor(track.id));
                }}
              />
              <div className="min-w-0 flex-1">
                <div className="lib-title">{p.title || 'unknown'}</div>
                <div className="lib-artist">{p.artist || ''}{p.album ? ` · ${p.album}` : ''}</div>
                {seam && (
                  <div className="truncate text-[11px] text-muted" title={seam.title}>
                    ↳ {seam.text}
                  </div>
                )}
              </div>
              {p.showName && (
                // The wrapper hides it: .lib-mtag sets its own display and would win.
                <span className="hidden shrink-0 md:block">
                  <span className="lib-mtag" title="show on air">{p.showName}</span>
                </span>
              )}
              <span className="hidden w-24 shrink-0 text-right text-[11px] text-muted sm:block" title="how it was picked">
                {playSourceLabel(p)}
              </span>
              {!p.trackId ? (
                /* Says WHY the row is action-less. Without it an operator
                   cannot tell a play with no id from buttons that failed to
                   render. */
                <span className="shrink-0 text-[11px] text-muted" title="no track id recorded for this play">—</span>
              ) : (
                /* Below sm: the buttons take a line of their own. Beside the
                   title they left it some 30px wide. */
                <span className="flex shrink-0 items-center gap-1.5 max-sm:w-full max-sm:justify-end">
                  <HeartButton
                    track={track}
                    like={likeStateFor(track, likeIndex)}
                    busy={liking === track.id}
                    onToggle={onToggleLike}
                  />
                  <BlockMenu
                    track={track}
                    busy={blocking === track.id}
                    disabled={!!blocking}
                    onBlock={onBlock}
                  />
                  <Btn
                    sm
                    onClick={() => onQueue(track)}
                    disabled={!!queuing}
                    title="queue this track again"
                  >
                    {queuing === track.id ? '…' : (
                      <><ListPlus size={12} /> Queue</>
                    )}
                  </Btn>
                </span>
              )}
            </div>
            {snap.id === track.id && previewPlay === p.id && player && (
              <PreviewBar track={track} snap={snap} player={player} />
            )}
          </Fragment>
        );
      })}
    </div>
  );
}

// ManualTagEditor lives in ManualTagEditor.tsx: operator tags (source='manual') feed
// songsByMood() like the LLM tagger's, and "apply to whole album" targets a whole
// album at once (discussion #336).

