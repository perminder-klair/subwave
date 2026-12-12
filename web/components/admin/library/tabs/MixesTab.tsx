'use client';

// The Library's Mixes tab (GET /library/mixes?after=, routes/library/mixes.ts):
// what plays well after a track, ranked by tempo and key in the station's own
// five bands (music/mix-fit.ts). The ranking and its "why" are the
// controller's; this only lists them.
//
// By default it mixes out of the last track queued, else the one on air (read
// from GET /state, polled like the Dash so it follows the queue), which is
// where the next queued track would go. "Mix after this" on a row re-aims it,
// so a run can be built one track at a time; "follow the queue" goes back.

import { useState } from 'react';
import { ListPlus, Route } from 'lucide-react';
import { Card, Btn } from '../../ui';
import { EmptyState } from '@/components/ui/empty-state';
import { cn } from '../../../../lib/cn';
import { Thumb } from '../bits';
import { useLibrary } from '../LibraryContext';
import { libraryKeys } from '../queries';
import { useAdminQuery } from '../useAdminQuery';
import { defaultMixTarget, fitPips, missingText, parseMixes } from '../catalogue';
import type { CatalogueTrack, MixesPage } from '../types';

const LIMIT = 40;

export default function MixesTab() {
  const { queueTrack, queuing } = useLibrary();
  // An explicit target the operator chose; null follows the queue.
  const [chosen, setChosen] = useState<CatalogueTrack | null>(null);

  const stateQuery = useAdminQuery({
    key: libraryKeys.mixTarget(),
    path: '/state',
    refetchInterval: () => 10_000,
    enabled: !chosen,
    parse: defaultMixTarget,
  });
  const following = stateQuery.data ?? null;
  const targetId = chosen?.id ?? following?.id ?? '';

  const mixesQuery = useAdminQuery<MixesPage>({
    key: libraryKeys.mixes(targetId),
    path: () => `/library/mixes?${new URLSearchParams({ after: targetId, limit: String(LIMIT) })}`,
    enabled: !!targetId,
    toastOnError: true,
    parse: parseMixes,
  });
  const mixes = mixesQuery.data;
  const target = mixes?.target ?? chosen;

  return (
    <div className="grid gap-3">
      <Card
        title="Mixes"
        sub="what plays well after a track, by tempo and key"
        right={chosen ? (
          <Btn sm onClick={() => setChosen(null)} title="Mix out of the last track queued again">follow the queue</Btn>
        ) : undefined}
        bodyClass="flex items-center gap-3"
      >
        {target ? (
          <>
            <Thumb track={target} />
            <span className="grid gap-0.5 text-[11px]">
              <span className="text-muted">
                after {chosen ? 'the track you chose' : following?.where === 'on air' ? 'the track on air' : 'the last track queued'}
              </span>
              <span className="text-ink">{target.title || '—'} <span className="text-muted">— {target.artist || '—'}</span></span>
              {mixes?.against ? (
                <span className="mono-num text-muted">{Math.round(mixes.against.bpm)} BPM · ends in {mixes.against.key}</span>
              ) : null}
            </span>
          </>
        ) : (
          <span className="text-[11px] text-muted italic">
            {stateQuery.isLoading ? 'loading…' : 'Nothing on air or queued to mix out of. Choose “mix after this” on a row once something plays.'}
          </span>
        )}
      </Card>

      {mixes && !mixes.analysed ? (
        <EmptyState compact title="Can't rank against this track" description={missingText(mixes.missing)} />
      ) : null}

      {mixes?.analysed ? (
        <Card title="Best first" sub={`${mixes.rows.length} track${mixes.rows.length === 1 ? '' : 's'}`} bodyClass="!p-0">
          {mixes.rows.length === 0 ? (
            <EmptyState compact title="Nothing to list" description="Every candidate is on the never-play list or unmeasured." />
          ) : (
            <ul className="divide-y divide-dashed divide-[var(--separator-strong)]">
              {mixes.rows.map(row => (
                <li key={row.id} className={cn('flex items-center gap-3 px-3 py-2', !row.closeEnough && 'opacity-60')}>
                  <Thumb track={row} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12px] text-ink">
                      {row.title || '—'} <span className="text-muted">— {row.artist || '—'}</span>
                    </span>
                    <span className="block truncate text-[10px] text-muted">
                      <span className="text-ink" title={`Fit ${row.fit} of 5`} aria-label={`Fit ${row.fit} of 5`}>{fitPips(row.fit)}</span>
                      {' '}{row.why}
                      {row.blockedBy ? ' · never play' : ''}
                    </span>
                  </span>
                  <span className="mono-num hidden shrink-0 text-[10px] text-muted sm:block">
                    {row.bpm ? `${Math.round(row.bpm)} BPM` : ''}{row.musicalKey ? ` · ${row.musicalKey}` : ''}
                  </span>
                  <Btn sm onClick={() => setChosen(row)} title="Rank what mixes after this track instead">
                    <Route size={12} /><span className="sr-only">Mix after {row.title || 'this track'}</span>
                  </Btn>
                  <Btn
                    sm
                    onClick={() => void queueTrack(row)}
                    disabled={queuing === row.id || !!row.blockedBy}
                    title={row.blockedBy ? 'On the never-play list' : 'Queue this track'}
                  >
                    <ListPlus size={12} /><span className="sr-only">Queue {row.title || 'track'}</span>
                  </Btn>
                </li>
              ))}
            </ul>
          )}
        </Card>
      ) : null}
    </div>
  );
}
