'use client';

// The seams card: how the track on air joins each one queued after it, as the
// controller armed them (GET /dj/seam), and the operator's transition ask on
// any join the drain has not reached yet (POST /dj/seam/ask). Rules and wording
// are in dash/seam.ts; the controller decides every seam.
//
// A station without the seam read (404) shows no card. An ask is an operator
// command, so it goes imperative through one mutation and a refusal toasts the
// station's own reason (it names the drain's strip code in words).

import { useState } from 'react';
import { useAdminAuth } from '../../../lib/adminAuth';
import { useAdminMutation, useAdminQuery } from '../../../lib/admin-query';
import { notify, errorMessage } from '../../../lib/notify';
import { fmtClockMinute } from '../../../lib/format';
import type { SeamAskSide, SeamItem, SeamRead } from '../../../lib/schemas.generated';
import type { StationLocale } from '../../../lib/types';
import { Card, Seg } from '../ui';
import { dashKeys, fetchSeam } from './queries';
import {
  askBody,
  askSides,
  askedByText,
  choiceWord,
  currentChoice,
  dropLines,
  lapsedText,
  seamLabel,
  sideChoices,
  type SeamChoice,
} from './seam';

const ROWS = 4;
const SIDE_WORD: Record<SeamAskSide, string> = { entry: 'In', exit: 'Out' };

export function SeamCard({ tz, locale }: { tz?: string; locale?: StationLocale }) {
  const { adminFetch, needsAuth, hydrated } = useAdminAuth();
  const ready = hydrated && !needsAuth;
  const [busy, setBusy] = useState<string | null>(null);

  const seamQuery = useAdminQuery<SeamRead | null>({
    key: dashKeys.seam(), adminFetch, enabled: ready, staleTime: 0,
    refetchInterval: () => 3_000,
    request: fetchSeam,
  });

  const askMutation = useAdminMutation<{ error?: string }, ReturnType<typeof askBody>>({
    adminFetch,
    toastOnError: false,
    request: async (body, fetcher) => {
      const response = await fetcher('/dj/seam/ask', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const answer = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(answer.error || `failed (${response.status})`);
      return answer;
    },
    onDone: async (_data, _vars, client) => {
      await client.invalidateQueries({ queryKey: dashKeys.seam() });
    },
  });

  const read = seamQuery.data;
  if (!read) return null;

  const ask = async (row: SeamItem, side: SeamAskSide, choice: SeamChoice) => {
    if (!row.id) return;
    const key = `${row.id}:${side}`;
    setBusy(key);
    try {
      await askMutation.mutateAsync(askBody(row.id, side, choice));
      notify.ok(choice === 'dj'
        ? `${SIDE_WORD[side].toLowerCase()} of ${row.title || 'track'}: back to the DJ`
        : `${SIDE_WORD[side].toLowerCase()} of ${row.title || 'track'}: ${choiceWord(choice).toLowerCase()}`);
    } catch (e) {
      notify.err(`transition: ${errorMessage(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const current = read.current;
  const rows = read.upcoming.slice(0, ROWS);

  return (
    <Card title="Seams" sub="how each track joins the next" bodyClass="grid gap-2 px-3.5 py-2">
      {current ? (
        <div className="text-[11px] text-muted">
          On air: <span className="text-ink">{current.title || '—'}</span>
          {current.artist ? <> — {current.artist}</> : null}
          {current.seamIn.label ? <> · came in on <span className="text-ink">{current.seamIn.label}</span></> : null}
        </div>
      ) : (
        <div className="text-[11px] text-muted italic">nothing on air</div>
      )}

      {read.fade ? (
        <div className="text-[10px] font-bold tracking-[0.14em] text-vermilion uppercase">
          Fading out over {Math.round(read.fade.durationSec)} s
        </div>
      ) : null}

      {rows.length === 0 ? (
        <div className="text-[11px] text-muted italic">nothing queued: the fallback playlist follows</div>
      ) : rows.map((row, i) => {
        const sides = askSides(read, i);
        const who = askedByText(row);
        const drops = dropLines(row);
        const lapsed = lapsedText(row);
        return (
          <div key={`${row.id ?? ''}:${i}`} className="grid gap-1 border-t border-dashed border-separator-strong pt-2 first:border-t-0 first:pt-0">
            <div className="flex items-baseline gap-2 text-[11px]">
              <span className="mono-num text-[10px] text-muted">{(i + 1).toString().padStart(2, '0')}</span>
              <span className="min-w-0 flex-1 truncate">
                into <span className="text-ink">{row.title || '—'}</span>
                {row.artist ? <span className="text-muted"> — {row.artist}</span> : null}
              </span>
              {row.airsAt ? (
                <span className="mono-num text-[10px] text-muted" title="Forecast start of the fade in">
                  {fmtClockMinute(row.airsAt, tz, locale)}
                </span>
              ) : null}
            </div>
            <div className="flex flex-wrap items-baseline gap-x-2 pl-6 text-[10px]">
              <span className="font-bold tracking-[0.14em] text-ink uppercase">{seamLabel(row)}</span>
              {who ? <span className="text-muted">{who}</span> : null}
              {row.stemSeam ? <span className="text-vermilion/80">rendered stem blend</span> : null}
              {row.showFade ? <span className="text-muted">show change: plain fade out</span> : null}
            </div>
            {drops.length || lapsed ? (
              <ul className="pl-6 text-[10px] text-muted">
                {drops.map(d => <li key={d}>{d}</li>)}
                {lapsed ? <li className="text-vermilion/80">{lapsed}</li> : null}
              </ul>
            ) : null}
            {sides.length ? (
              <div className="grid gap-1 pl-6">
                {sides.map(side => (
                  <div key={side} className="flex items-center gap-2">
                    <span className="w-6 text-[9px] font-bold tracking-[0.14em] text-muted uppercase">{SIDE_WORD[side]}</span>
                    <Seg
                      aria-label={`${SIDE_WORD[side]} of ${row.title || 'track'}`}
                      value={currentChoice(row, side)}
                      options={sideChoices(side, read.switchedOff).map(c => ({
                        id: c,
                        label: choiceWord(c),
                        title: c === 'dj' ? 'Leave this side to the DJ' : c === 'normal' ? 'A plain crossfade, on purpose' : undefined,
                      }))}
                      onChange={id => { if (busy !== `${row.id}:${side}`) void ask(row, side, id as SeamChoice); }}
                    />
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        );
      })}
    </Card>
  );
}
