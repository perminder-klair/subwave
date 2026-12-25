'use client';

// Hear Stem Beats with songs from this library, without waiting for the station
// to pick such a pair. The controller finds two songs whose saved mix points
// fit (GET /stems/pair) and renders the clip the station would make
// (POST …/audition). It plays in this browser only.

import { useEffect, useState } from 'react';
import { Loader2, Play, Shuffle } from 'lucide-react';
import { AdminResponseError, adminJson, adminResponse, useAdminMutation, useAdminQuery, type AdminFetch } from '../../../lib/admin-query';
import { errorMessage } from '../../../lib/notify';
import { Btn, Card } from '../ui';
import { MIX_STYLE } from '../mixing-desk/stem-preview';
import { stemsKeys, type StemPair } from './queries';

// The audition answers a failure as { outcome, reason }, which the shared error
// text does not read.
export function auditionError(error: unknown): string {
  if (!(error instanceof AdminResponseError)) return errorMessage(error);
  const { reason } = error.body as { reason?: unknown };
  if (typeof reason === 'string' && reason) return `The mix could not be made. ${reason}`;
  return error.status === 409 ? 'These two songs no longer fit. Find another pair.' : 'The mix could not be made.';
}

export interface PairAsk { outgoing: { id: string; title: string } | null; seed: number }

function Side({ label, side }: { label: string; side: StemPair['outgoing'] }) {
  return (
    <div className="min-w-0 flex-1 border border-separator-strong p-3">
      <p className="text-xs text-muted">{label}</p>
      <p className="truncate text-sm font-bold text-ink">{side.title || 'Unknown song'}</p>
      <p className="truncate text-xs text-muted">{side.artist || 'Unknown artist'} · {Math.round(side.bpm)} BPM</p>
    </div>
  );
}

export function TryPair({ ask, onAsk, adminFetch, disabled }: {
  ask: PairAsk;
  onAsk: (ask: PairAsk) => void;
  adminFetch: AdminFetch;
  /** Why nothing can be rendered now, or null. */
  disabled: string | null;
}) {
  const found = useAdminQuery<{ pair: StemPair | null }>({
    key: stemsKeys.pair(ask.outgoing?.id ?? null, ask.seed), adminFetch, enabled: ask.seed > 0, staleTime: Infinity,
    request: (fetcher, signal) => adminJson(fetcher,
      `/stems/pair?seed=${ask.seed}${ask.outgoing ? `&outgoing=${encodeURIComponent(ask.outgoing.id)}` : ''}`, undefined, signal),
    toastOnError: false,
  });
  const pair = ask.seed > 0 ? found.data?.pair : undefined;
  const [clip, setClip] = useState<{ key: string; url: string } | null>(null);
  const key = pair ? `${pair.outgoing.id}/${pair.incoming.id}` : '';
  const render = useAdminMutation<Blob, StemPair>({
    adminFetch, toastOnError: false,
    request: async ({ outgoing, incoming }, fetcher) => (await adminResponse(fetcher,
      `/library/track/${encodeURIComponent(outgoing.id)}/stem-beats-pair/${encodeURIComponent(incoming.id)}/audition`, { method: 'POST' })).blob(),
    onDone: (blob, { outgoing, incoming }) => setClip({ key: `${outgoing.id}/${incoming.id}`, url: URL.createObjectURL(blob) }),
  });
  useEffect(() => () => { if (clip) URL.revokeObjectURL(clip.url); }, [clip]);

  const searching = ask.seed > 0 && found.isFetching;
  const next = (outgoing: PairAsk['outgoing']) => { render.reset(); onAsk({ outgoing, seed: ask.seed + 1 }); };
  return (
    <Card title="Hear it with your songs" sub="Stem Beats">
      <div className="grid gap-3">
        <p className="max-w-[68ch] text-sm leading-relaxed text-muted">
          The station finds two of your songs that fit and mixes them the way it would on air. Only you hear it.
        </p>
        {pair && (
          <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-center">
            <Side label="Going out" side={pair.outgoing} />
            <span aria-hidden className="text-center text-vermilion max-sm:rotate-90">→</span>
            <Side label="Coming in" side={pair.incoming} />
          </div>
        )}
        {pair && <p className="text-xs leading-relaxed text-muted"><strong className="text-ink">{MIX_STYLE[pair.style].label}</strong>, {Math.round(pair.clipSec)} seconds. {MIX_STYLE[pair.style].description}</p>}
        {found.data && !pair && ask.seed > 0 && !searching && <p role="status" className="text-sm text-ink">
          {ask.outgoing ? `No match found for “${ask.outgoing.title}”. Its tempo may be too far from your other ready songs.` : 'No two ready songs fit each other yet. Checking more songs below gives the station more to choose from.'}
        </p>}
        {found.isError && <p role="alert" className="text-sm text-destructive">{errorMessage(found.error)}</p>}
        {clip && clip.key === key && <audio controls autoPlay src={clip.url} className="w-full" aria-label="The rendered mix" />}
        {render.isPending && <p role="status" className="flex items-center gap-2 text-sm text-ink"><Loader2 size={14} className="animate-spin" aria-hidden />Splitting both songs and mixing them. This can take a few minutes without a GPU.</p>}
        {render.isError && <p role="alert" className="text-sm text-destructive">{auditionError(render.error)}</p>}
        <div className="flex flex-wrap items-center gap-2">
          {pair && clip?.key !== key && <Btn tone="accent" disabled={!!disabled || render.isPending || searching} onClick={() => render.mutate(pair)}>
            <Play size={13} /> Make this mix
          </Btn>}
          <Btn tone={pair ? undefined : 'accent'} disabled={searching || render.isPending} onClick={() => next(null)}>
            <Shuffle size={13} /> {searching ? 'Looking…' : pair ? 'Find another pair' : 'Find a pair'}
          </Btn>
          {pair && ask.outgoing && <Btn disabled={searching || render.isPending} onClick={() => next(ask.outgoing)}>Another match for this song</Btn>}
        </div>
        {disabled ? <p className="text-xs text-muted">{disabled}</p>
          : pair && <p className="text-xs text-muted">While it’s working, a song change on air may use the usual transition instead of stems.</p>}
      </div>
    </Card>
  );
}
