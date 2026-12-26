/* The console's own controls inside the Observatory: the dossier's cover (the
   Library's preview player), its toolbar (queue on air, like, never play), and
   the lassoed selection's actions (save as a playlist, queue it as a block).
   Kept apart from panels.tsx so the landing page's showcase, which renders the
   same dossier from sample data, never bundles the admin session behind them.
   Every write is an existing console route; nothing here is a new bypass. */
'use client';

import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { adminJson, useAdminMutation, useAdminQuery, type AdminFetch } from '../../lib/admin-query';
import { QUEUE_BLOCK_MAX_TRACKS } from '../../lib/schemas.generated';
import { actionError, fetchPlaylists, observatoryKeys, type PlaylistSummary } from '../../lib/observatory';
import { PreviewBar, PreviewButton, usePreviewControls } from '../admin/library/PreviewControls';
import { landedCount, leftOut, type PlaylistReceipt } from '../admin/playlist-receipt';
import type { Track } from '../admin/library/types';
import { trackGenres, type ObsTrack, type TrackDetail } from './data';

function asTrack(t: ObsTrack): Track {
  return {
    id: t.id,
    title: t.title ?? undefined,
    artist: t.artist ?? undefined,
    album: t.album ?? undefined,
    duration: t.durationSec,
  };
}

// A dossier refetch after a write, plus the map behind it (its like counts),
// on the map's own slow cadence rather than at once: the bulk read is large.
function useSettle(id: string) {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: observatoryKeys.track(id) });
    void qc.invalidateQueries({ queryKey: ['observatory', 'library'], refetchType: 'none' });
  };
}

export function DossierCover({ track }: { track: ObsTrack }) {
  const { snap, player, linkFor } = usePreviewControls();
  return <PreviewButton track={asTrack(track)} snap={snap} onPress={() => player?.toggle(track.id, linkFor(track.id))} />;
}

type Outcome = { tone: 'ok' | 'err'; text: string } | null;

export function DossierToolbar({ track, detail, adminFetch }: { track: ObsTrack; detail: TrackDetail | null; adminFetch: AdminFetch }) {
  const { snap, player } = usePreviewControls();
  const settle = useSettle(track.id);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [confirmBlock, setConfirmBlock] = useState(false);
  useEffect(() => {
    setOutcome(null);
    setConfirmBlock(false);
  }, [track.id]);

  const liked = detail?.track.likedByOperator ?? track.likedByOperator ?? false;
  const blocked = !!detail?.track.blockedBy;

  const queue = useAdminMutation<unknown, void>({
    adminFetch,
    toastOnError: false,
    request: (_v, f) =>
      adminJson(f, '/dj/queue-track', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: track.id,
          title: track.title || 'Untitled',
          artist: track.artist,
          album: track.album,
          year: track.year,
          genre: trackGenres(track).join(', ') || null,
        }),
      }),
    onDone: () => setOutcome({ tone: 'ok', text: 'Queued. It airs after what is already waiting.' }),
  });
  const like = useAdminMutation<unknown, boolean>({
    adminFetch,
    toastOnError: false,
    request: (on, f) =>
      on
        ? adminJson(f, `/likes/song/${encodeURIComponent(track.id)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              title: track.title,
              artist: track.artist,
              album: track.album,
              genre: trackGenres(track).join(', ') || null,
              year: track.year,
              duration: track.durationSec,
            }),
          })
        : adminJson(f, `/likes/song/${encodeURIComponent(track.id)}/operator`, { method: 'DELETE' }),
    onDone: (_d, on) => {
      setOutcome({ tone: 'ok', text: on ? 'Hearted.' : 'Heart removed.' });
      settle();
    },
  });
  const block = useAdminMutation<unknown, void>({
    adminFetch,
    toastOnError: false,
    request: (_v, f) =>
      adminJson(f, '/library/blocklist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'track', trackId: track.id }),
      }),
    onDone: () => {
      setConfirmBlock(false);
      setOutcome({ tone: 'ok', text: 'On the never-play list. Undo it in Library → Tidy up → Blocked.' });
      settle();
    },
  });
  const failed = queue.error ?? like.error ?? block.error;
  useEffect(() => {
    if (failed) setOutcome({ tone: 'err', text: actionError(failed) });
  }, [failed]);

  const busy = queue.isPending || like.isPending || block.isPending;
  return (
    <div className="dossier-tools">
      {snap.id === track.id && player && (
        <div className="dossier-preview">
          <PreviewBar track={asTrack(track)} snap={snap} player={player} />
        </div>
      )}
      <div className="dossier-toolrow">
        <button className="dossier-queue" disabled={busy || blocked} onClick={() => queue.mutate()} title={blocked ? 'On the never-play list' : undefined}>
          {queue.isPending ? 'QUEUEING…' : '▶ QUEUE ON AIR'}
        </button>
        <button
          className={'dossier-tool' + (liked ? ' on' : '')}
          disabled={busy || !detail}
          aria-pressed={liked}
          onClick={() => like.mutate(!liked)}
          title={liked ? 'Remove your heart' : 'Heart this track (operator likes outrank listener signal)'}
        >
          {liked ? '♥ LIKED' : '♡ LIKE'}
        </button>
        {!blocked &&
          (confirmBlock ? (
            <button className="dossier-tool danger" disabled={busy} onClick={() => block.mutate()}>
              {block.isPending ? 'BLOCKING…' : 'CONFIRM NEVER PLAY'}
            </button>
          ) : (
            <button className="dossier-tool" disabled={busy || !detail} onClick={() => setConfirmBlock(true)}>
              ⦸ NEVER PLAY
            </button>
          ))}
      </div>
      {outcome && (
        <div className={'t-caption dossier-outcome ' + outcome.tone} role="status">
          {outcome.text}
        </div>
      )}
    </div>
  );
}

// Save the lassoed set as a Navidrome playlist (new, or appended to one), then
// optionally queue that playlist as an operator block. Two steps on purpose:
// a block needs a playlist to name, and saving one is the operator's choice.
export function SelectionActions({ tracks, adminFetch }: { tracks: ObsTrack[]; adminFetch: AdminFetch }) {
  const playlists = useAdminQuery<PlaylistSummary[]>({
    key: observatoryKeys.playlists(),
    adminFetch,
    request: (f, signal) => fetchPlaylists(f, signal),
  });
  const [target, setTarget] = useState('__new');
  const [name, setName] = useState('');
  const [saved, setSaved] = useState<{ id: string; name: string; count: number } | null>(null);
  const [order, setOrder] = useState<'natural' | 'shuffle'>('natural');
  const [outcome, setOutcome] = useState<Outcome>(null);
  const qc = useQueryClient();
  const ids = tracks.map((t) => t.id);
  // A new lasso is a new set: what was saved belonged to the last one.
  const setKey = ids.length + ':' + (ids[0] ?? '') + ':' + (ids[ids.length - 1] ?? '');
  useEffect(() => {
    setSaved(null);
    setOutcome(null);
  }, [setKey]);

  const save = useAdminMutation<{ id: string; name: string; receipt: PlaylistReceipt }, void>({
    adminFetch,
    toastOnError: false,
    request: async (_v, f) => {
      if (target === '__new') {
        const body = await adminJson<PlaylistReceipt & { playlist?: { id?: string } | null }>(f, '/playlists', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: name.trim(), songIds: ids }),
        });
        const id = body.playlist?.id;
        if (!id) throw new Error('The music server saved no playlist id.');
        return { id, name: name.trim(), receipt: body };
      }
      const receipt = await adminJson<PlaylistReceipt>(f, `/playlists/${encodeURIComponent(target)}/tracks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ songIds: ids }),
      });
      return { id: target, name: playlists.data?.find((p) => p.id === target)?.name ?? 'playlist', receipt };
    },
    onDone: (p) => {
      const count = landedCount(p.receipt, ids.length);
      const missed = leftOut(p.receipt);
      setSaved({ id: p.id, name: p.name, count });
      setOutcome({ tone: 'ok', text: `Saved ${count} tracks to “${p.name}”.${missed ? ` ${missed}` : ''}` });
      void qc.invalidateQueries({ queryKey: observatoryKeys.playlists() });
    },
  });
  const queueBlock = useAdminMutation<{ queued?: number }, void>({
    adminFetch,
    toastOnError: false,
    request: (_v, f) =>
      adminJson(f, '/dj/queue-block', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'playlist', id: saved!.id, order, limit: Math.min(QUEUE_BLOCK_MAX_TRACKS, saved!.count) }),
      }),
    onDone: (r) => setOutcome({ tone: 'ok', text: `Queued ${r?.queued ?? 'the'} tracks as one block.` }),
  });
  const failed = save.error ?? queueBlock.error;
  useEffect(() => {
    if (failed) setOutcome({ tone: 'err', text: actionError(failed) });
  }, [failed]);

  const creating = target === '__new';
  const canSave = ids.length > 0 && (creating ? !!name.trim() : true);
  const busy = save.isPending || queueBlock.isPending;
  return (
    <div className="ad-card obs-card">
      <div className="ad-card-head">
        <span className="ad-card-title">USE THIS SET</span>
      </div>
      <div className="ad-card-body sel-actions">
        <label className="sel-field">
          <span className="t-caption ad-muted">PLAYLIST</span>
          <select className="obs-maxsel" value={target} onChange={(e) => setTarget(e.target.value)} disabled={busy}>
            <option value="__new">New playlist…</option>
            {(playlists.data ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} · {p.songCount}{p.source === 'station' ? ' · station' : ''}
              </option>
            ))}
          </select>
        </label>
        {creating && (
          <input
            className="sel-input"
            placeholder="playlist name"
            aria-label="New playlist name"
            value={name}
            maxLength={120}
            onChange={(e) => setName(e.target.value)}
            disabled={busy}
          />
        )}
        <button className="flt-tog wide" disabled={busy || !canSave} onClick={() => save.mutate()}>
          {save.isPending ? 'SAVING…' : creating ? `SAVE ${ids.length} AS A PLAYLIST` : `ADD ${ids.length} TO PLAYLIST`}
        </button>
        {saved && (
          <>
            <div className="flt-grid2">
              <button className={'flt-tog' + (order === 'natural' ? ' on' : '')} onClick={() => setOrder('natural')} disabled={busy}>
                IN ORDER
              </button>
              <button className={'flt-tog' + (order === 'shuffle' ? ' on' : '')} onClick={() => setOrder('shuffle')} disabled={busy}>
                SHUFFLE
              </button>
            </div>
            <button className="dossier-queue" disabled={busy} onClick={() => queueBlock.mutate()}>
              {queueBlock.isPending
                ? 'QUEUEING…'
                : `▶ QUEUE “${saved.name}” AS A BLOCK${saved.count > QUEUE_BLOCK_MAX_TRACKS ? ` (FIRST ${QUEUE_BLOCK_MAX_TRACKS})` : ''}`}
            </button>
          </>
        )}
        {outcome && (
          <div className={'t-caption dossier-outcome ' + outcome.tone} role="status">
            {outcome.text}
          </div>
        )}
      </div>
    </div>
  );
}
