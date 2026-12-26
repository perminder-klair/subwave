'use client';

import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAdminAuth } from '../../lib/adminAuth';
import { useAdminQuery } from '../../lib/admin-query';
import { errorMessage } from '../../lib/notify';
import { Card, Btn, Pill, Eyebrow } from './ui';
import { ScrollArea } from '../ui/scroll-area';
import { SkeletonRows } from '@/components/ui/skeleton';
import { ErrorState } from '@/components/ui/error-state';
import { BudgetMeter } from './debug/BudgetMeter';
import { StateTree } from './debug/StateTree';
import { DjContext } from './debug/DjContext';
import { DjLog } from './debug/DjLog';
import { PlaybackFailures } from './debug/PlaybackFailures';
import { LlmCalls } from './debug/LlmCalls';
import { MixerLog } from './debug/MixerLog';
import { MountsTable } from './debug/MountsTable';
import { SessionChat } from './debug/SessionChat';
import { SubsonicCalls } from './debug/SubsonicCalls';
import { TtsRouting } from './debug/TtsPanels';
import { HealthCell, KvTable } from './debug/bits';
import { fmtListeners, fmtListenerPeak } from './debug/format';
import type { DebugData } from './debug/types';
import { debugKeys, fetchDebug } from './debug/queries';
import { useCardHashJump } from '../../hooks/useCardHashJump';

class DebugShapeError extends Error {}

export default function DebugPanel() {
  const { adminFetch, needsAuth, hydrated } = useAdminAuth();
  const client = useQueryClient();
  const [paused, setPaused] = useState(false);
  const enabled = hydrated && !needsAuth && !paused;
  // Stats' health lamps link to cards here by hash (#llm-recent-calls).
  useCardHashJump();
  const debugQuery = useAdminQuery<DebugData>({
    key: debugKeys.status(),
    adminFetch,
    enabled,
    staleTime: 0,
    // TanStack resets the interval after each result, preserving the existing
    // completion-to-next gap and preventing overlap on this expensive endpoint.
    refetchInterval: () => 2_000,
    request: async (fetcher, signal) => {
      const body = await fetchDebug(fetcher, signal, client.getQueryData<DebugData>(debugKeys.status()));
      if (!body || typeof body !== 'object' || !body.queue) {
        throw new DebugShapeError(body?.error || 'unexpected response shape from /debug');
      }
      return body;
    },
  });
  const data = debugQuery.error instanceof DebugShapeError ? null : (debugQuery.data ?? null);
  const err = debugQuery.error ? errorMessage(debugQuery.error) : null;
  const refetchDebug = debugQuery.refetch;

  // refetchOnWindowFocus stays false globally. Debug historically refreshed at
  // once on visibility return, so preserve that one panel-specific contract.
  useEffect(() => {
    const onVisible = () => {
      if (enabled && !document.hidden) void refetchDebug();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [enabled, refetchDebug]);

  return (
    <div className="grid gap-4">
      <section className="card">
        <div className="flex flex-wrap items-center gap-4 border-b border-ink p-3.5">
          <Eyebrow className={err ? 'text-[var(--danger)]' : 'text-vermilion'}>
            ● {err ? 'down' : 'live'}
          </Eyebrow>
          <span className="caption">refresh · 2s</span>
          {data?.llm?.budget?.enabled ? <BudgetMeter budget={data.llm.budget} /> : null}
          <span className="ml-auto flex gap-2">
            <Btn sm onClick={() => setPaused(!paused)}>{paused ? 'Resume' : 'Pause'}</Btn>
          </span>
        </div>
        <div className="strip-mobile grid grid-cols-5">
          <HealthCell
            label="Icecast"
            status={data?.icecast && !data.icecast.error ? 'ok' : err ? 'down' : 'idle'}
            v={fmtListeners(data?.icecast)}
            sub={fmtListenerPeak(data?.icecast)}
          />
          <HealthCell
            label="Liquidsoap"
            status={data?.liquidsoapLog ? 'ok' : err ? 'down' : 'idle'}
            v={data?.liquidsoapLog ? 'up' : '—'}
            sub="log last 100"
          />
          <HealthCell
            label="LLM"
            status={data?.llm ? 'ok' : 'idle'}
            v={data?.llm?.activeModel || '—'}
            sub={data?.llm?.provider ? `provider ${data.llm.provider}` : '—'}
          />
          <HealthCell
            label="Picker"
            status={data?.queue?.current ? 'ok' : 'idle'}
            v={data?.queue?.current ? 'request' : 'auto-playlist'}
            sub={`upcoming ${data?.queue?.upcoming?.length ?? 0}`}
          />
          <HealthCell
            label="Tagger"
            status={data?.library?.total ? 'ok' : 'off'}
            v={data?.library?.total ? `${data.library.total} tracks` : '—'}
            sub={data?.library?.updatedAt ? new Date(data.library.updatedAt).toLocaleDateString('en-GB') : 'not tagged'}
          />
        </div>
      </section>

      {err && <ErrorState error={err} />}

      {!data && !err && (
        <Card title="Debug">
          <SkeletonRows rows={6} />
        </Card>
      )}

      {data && (
        <>
          <div className="stack-mobile grid grid-cols-3 gap-4">
            <Card title="Now playing">
              <ScrollArea className="max-h-80">
                <KvTable obj={data.nowPlaying} />
              </ScrollArea>
            </Card>

            <Card title="Icecast">
              <ScrollArea className="max-h-80">
                <KvTable obj={data.icecast as unknown as Record<string, unknown>} />
              </ScrollArea>
            </Card>

            <Card title="DJ context">
              <ScrollArea className="max-h-[200px]">
                <DjContext ctx={data.context} />
              </ScrollArea>
            </Card>
          </div>

          <Card title="Config" sub="redacted · listen mounts">
            <ScrollArea className="max-h-[480px]">
              <KvTable obj={data.config} />
              <MountsTable mounts={data.mounts} />
            </ScrollArea>
          </Card>

          {data.tts && !data.tts.error && (
            <Card
              title="TTS routing"
              sub={`who voices the next spoken segment · ${data.tts.recentCalls?.length ?? 0} recent calls`}
            >
              <TtsRouting tts={data.tts} />
            </Card>
          )}

          <LlmCalls llm={data.llm} />

          <SubsonicCalls subsonic={data.subsonic} />

          <MixerLog log={data.liquidsoapLog} />

          <Card title="State dir" sub="read-only · lazy">
            <ScrollArea className="max-h-[480px]">
              <StateTree />
            </ScrollArea>
          </Card>

          <div className="stack-mobile grid grid-cols-[1fr_1.2fr] gap-4">
            <Card title="Queue" sub="current served request">
              {data.queue?.current ? (
                <KvTable obj={data.queue.current} />
              ) : (
                <span className="field-hint italic">none (auto-playlist)</span>
              )}
            </Card>

            <Card title="Upcoming queue" sub={`${data.queue?.upcoming?.length ?? 0} tracks`}>
              {(data.queue?.upcoming?.length ?? 0) === 0 ? (
                <span className="field-hint italic">queue empty</span>
              ) : (
                <ScrollArea className="max-h-80">
                  {data.queue?.upcoming?.map((t, i) => (
                    <div key={i} className="track-row !grid-cols-[24px_minmax(0,1fr)_auto]">
                      <span className="idx">{i + 1}</span>
                      <span className="title">
                        {t.title} <span className="artist">— {t.artist}</span>
                      </span>
                      {t.requestedBy ? (
                        <Pill tone="accent">↳ {t.requestedBy}</Pill>
                      ) : (
                        <span />
                      )}
                    </div>
                  ))}
                </ScrollArea>
              )}
            </Card>
          </div>

          {data.session && !data.session.error && (
            <Card
              title="DJ session"
              sub={
                `${data.session.kind}` +
                (data.session.show ? ` · ${data.session.show.name}` : '') +
                (data.session.persona ? ` · ${data.session.persona.name}` : '') +
                ` · ${data.session.messages?.length ?? 0} turns`
              }
            >
              <SessionChat session={data.session} />
            </Card>
          )}

          <DjLog queue={data.queue} timezone={data.timezone} locale={data.locale} />
        </>
      )}

      {/* Outside the data block on purpose: it has its own on-demand query, so
          it stays usable while /debug is down. With data it sits under DJ log. */}
      <PlaybackFailures timezone={data?.timezone} locale={data?.locale} />
    </div>
  );
}
