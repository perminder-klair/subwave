'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { useCopyToClipboard } from 'usehooks-ts';
import { useAdminAuth } from '../../lib/adminAuth';
import { notify, errorMessage } from '../../lib/notify';
import { Card, Btn, Pill, Seg } from './ui';
import { ErrorState } from '@/components/ui/error-state';
import { ChevronDownIcon, Copy, RefreshCw, Send } from 'lucide-react';
import { Task, TaskContent, TaskItem, TaskTrigger } from '../ai-elements/task';
import { Shimmer } from '../ai-elements/shimmer';
import { Reasoning, ReasoningContent, ReasoningTrigger } from '../ai-elements/reasoning';
import { MessageResponse } from '../ai-elements/message';
import { adminResponse } from '../../lib/admin-query';
import Notebook from './doc-chat/Notebook';
import { ChatMenu } from './doc-chat/ChatMenu';
import { useDocChatState } from './doc-chat/DocChatProvider';
import DoctorRig from './DoctorRig';
import DoctorStage from './DoctorStage';
import { EXPECTED_SECTIONS, fixFirstPart, rigStates, sectionAnchor, type RigPartId } from './doctor-rig';
import type { DoctorTalk } from './doctor-lines';
import {
  doctorKeys,
  finishReport,
  useDoctorDismissMutation,
  useDoctorFixMutation,
  useDoctorLastQuery,
  useDoctorRestoreMutation,
  useDoctorReviewMutation,
  type DoctorFinding,
  type DoctorFixAction,
  type DoctorFixId,
  type DoctorLast,
  type DoctorReport,
  type DoctorReview,
  type DoctorSection,
  type DoctorStatus,
} from './doctor-queries';

// Shapes mirror controller/src/doctor.ts.

// All are admin-gated POSTs that accept an empty body.
const FIX_ENDPOINTS: Record<DoctorFixId, string> = {
  'refresh-playlist': '/dj/refresh-playlist',
  'restart-mixer': '/restart-mixer',
  'generate-jingles': '/onboarding/generate-jingles',
  'tag-library': '/tag-library',
  'subsonic-reset': '/debug/subsonic/reset',
};

// Deliberately the upstream project repo, not a per-station setting: bug
// reports are about the software itself.
const HQ_ISSUES_NEW = 'https://github.com/perminder-klair/subwave/issues/new';
// GitHub's prefilled-issue form is a GET, and past ~8KB the request 414s or
// silently truncates — stay well under and fall back to the clipboard.
const HQ_URL_LIMIT = 7000;

// One dismissal names one exact warning (section, label and detail), matching
// the controller's key, so two warnings sharing a label are told apart.
function dismissalKey(section: string, label: string, detail?: string): string {
  return JSON.stringify([section, label, detail ?? '']);
}

function tallyCounts(sections: DoctorSection[]): DoctorReport['counts'] {
  const c = { ok: 0, warn: 0, fail: 0, skip: 0 };
  for (const s of sections) {
    for (const f of s.findings) {
      if (f.dismissed) continue;
      c[f.status]++;
    }
  }
  return c;
}

function parseSseFrame(frame: string): { event: string | null; data: unknown } {
  let event: string | null = null;
  const dataLines: string[] = [];
  for (const line of frame.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
  }
  let data: unknown = null;
  if (dataLines.length) {
    try { data = JSON.parse(dataLines.join('\n')); } catch { /* keep null */ }
  }
  return { event, data };
}

const DocChat = dynamic(() => import('./doc-chat/DocChat'), { ssr: false });

const VIEWS = [{ id: 'health', label: 'Health' }, { id: 'chat', label: 'Talk to DJ Doc' }, { id: 'notebook', label: 'Notebook' }];

/** DJ Doc's page: the health check, or the conversation the side panel holds. */
export default function DoctorPanel() {
  const router = useRouter();
  const tab = useSearchParams().get('tab');
  const view = VIEWS.some((v) => v.id === tab) ? tab as string : 'health';
  return (
    <>
      <div className="mx-auto flex max-w-[1100px] sm:px-7">
        <Seg
          value={view}
          options={VIEWS}
          aria-label="DJ Doc"
          onChange={(id) => router.replace(id === 'health' ? '/admin/doctor' : `/admin/doctor?tab=${id}`, { scroll: false })}
        />
      </div>
      {view === 'health' && <HealthView />}
      {view === 'chat' && <ChatView />}
      {view === 'notebook' && <div className="mx-auto max-w-[1100px] pt-6 sm:px-7"><Notebook /></div>}
    </>
  );
}

function ChatView() {
  const { title } = useDocChatState();
  return (
    <div className="mx-auto max-w-[1100px] pt-6 sm:px-7">
      <section className="flex h-[calc(100dvh_-_19rem)] min-h-[26rem] flex-col border border-ink bg-[var(--bg)]">
        <header className="flex items-center gap-0.5 border-b border-ink bg-[var(--card-bg)] pr-1.5 pl-4">
          <h2 className="min-w-0 flex-1 truncate text-[13px] font-bold">{title ?? 'New conversation'}</h2>
          <ChatMenu />
        </header>
        <DocChat page="/admin/doctor" large autoFocus />
      </section>
    </div>
  );
}

function HealthView() {
  const { adminFetch, needsAuth, hydrated } = useAdminAuth();
  const queryClient = useQueryClient();
  const [, copyToClipboard] = useCopyToClipboard();
  const [running, setRunning] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [busyFix, setBusyFix] = useState<string | null>(null);
  const [busyDismiss, setBusyDismiss] = useState<string | null>(null);
  const [showDismissed, setShowDismissed] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const ready = hydrated && !needsAuth;
  const lastQuery = useDoctorLastQuery(adminFetch, ready);
  const reviewMutation = useDoctorReviewMutation(adminFetch);
  const fixMutation = useDoctorFixMutation(adminFetch);
  const dismissMutation = useDoctorDismissMutation(adminFetch);
  const restoreMutation = useDoctorRestoreMutation(adminFetch);
  const cached = lastQuery.data ?? { report: null, review: null };
  const [inFlightReport, setInFlightReport] = useState<DoctorReport | null>(null);
  const report = inFlightReport ?? cached.report;
  const review = cached.review;
  // Suppresses the intro hero flashing before a cached report loads in.
  const hydrating = lastQuery.isPending;

  const dismissedFindings = useMemo(() => {
    const out: Array<{ section: string; finding: DoctorFinding }> = [];
    report?.sections.forEach((sec) => {
      sec.findings.forEach((f) => {
        if (f.dismissed) out.push({ section: sec.name, finding: f });
      });
    });
    return out;
  }, [report]);

  // Fix actions present in the current report. A fixId not in this map is never
  // surfaced as a button.
  const fixById = useMemo(() => {
    const m = new Map<DoctorFixId, DoctorFixAction>();
    report?.sections.forEach((s) =>
      s.findings.forEach((f) => {
        if (f.fix && !m.has(f.fix.id)) m.set(f.fix.id, f.fix);
      }),
    );
    return m;
  }, [report]);

  // Sections the live run hasn't delivered yet, painted as in-flight rows.
  const pendingSections =
    running && report
      ? EXPECTED_SECTIONS.filter((n) => !report.sections.some((s) => s.name === n))
      : [];

  // One-shot batch run — the fallback when SSE streaming isn't available.
  const runBatch = async (): Promise<DoctorReport | null> => {
    // admin-query-imperative: diagnosis-command
    const r = await adminResponse(adminFetch, '/doctor');
    const j = (await r.json().catch(() => null)) as DoctorReport | { error?: string } | null;
    if (!j || !('sections' in j)) {
      throw new Error((j as { error?: string })?.error || 'doctor returned no report');
    }
    finishReport(queryClient, j, null);
    setInFlightReport(null);
    return j;
  };

  const run = async (): Promise<DoctorReport | null> => {
    setRunning(true);
    setErr(null);
    // A fresh run invalidates the previous review (it described the old report).
    queryClient.setQueryData<DoctorLast>(doctorKeys.last(), previous => ({
      report: previous?.report ?? null,
      review: null,
    }));
    try {
      // admin-query-imperative: diagnosis-stream
      const r = await adminResponse(adminFetch, '/doctor/stream', {
        headers: { Accept: 'text/event-stream' },
      });
      if (!r.body) throw new Error('stream unavailable (empty body)');
      const reader = r.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      const sections: DoctorSection[] = [];
      let final: DoctorReport | null = null;
      // Empty shell first so the intro hero yields to the progressive report.
      setInFlightReport({ t: new Date().toISOString(), sections: [], counts: tallyCounts([]) });
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buf.indexOf('\n\n')) !== -1) {
          const { event, data } = parseSseFrame(buf.slice(0, idx));
          buf = buf.slice(idx + 2);
          if (event === 'section' && data) {
            sections.push(data as DoctorSection);
            setInFlightReport({ t: new Date().toISOString(), sections: [...sections], counts: tallyCounts(sections) });
          } else if (event === 'done' && data) {
            final = data as DoctorReport;
            setInFlightReport(final);
          } else if (event === 'error') {
            throw new Error((data as { error?: string })?.error || 'doctor failed');
          }
        }
      }
      if (!final) {
        if (!sections.length) throw new Error('doctor stream ended before completion');
        const partial = {
          t: new Date().toISOString(),
          sections,
          counts: tallyCounts(sections),
        };
        finishReport(queryClient, partial, null);
        setInFlightReport(null);
        return partial;
      }
      finishReport(queryClient, final, null);
      setInFlightReport(null);
      return final;
    } catch {
      // Streaming failed (proxy, older controller, aborted body).
      try {
        return await runBatch();
      } catch (e2) {
        setInFlightReport(null);
        setErr(errorMessage(e2));
        return null;
      }
    } finally {
      setRunning(false);
    }
  };

  // `rep` is passed in by the "Let's go" chain: run()'s setState isn't visible
  // in the same tick, so reading `report` from the closure would be stale.
  const askReview = async (rep?: DoctorReport) => {
    const target = rep ?? report;
    if (!target) return;
    setReviewing(true);
    try {
      const nextReview = await reviewMutation.mutateAsync(target);
      if (!nextReview.available) {
        notify.info(nextReview.reason || 'review unavailable');
      }
    } catch (e) {
      notify.err(`buddy review: ${errorMessage(e)}`);
    } finally {
      setReviewing(false);
    }
  };

  const letsGo = async () => {
    const rep = await run();
    if (rep) await askReview(rep);
  };

  const runFix = async (fix: DoctorFixAction) => {
    setBusyFix(fix.id);
    try {
      await fixMutation.mutateAsync({ id: fix.id, path: FIX_ENDPOINTS[fix.id] });
      notify.ok(`${fix.label} done`);
      await run(); // re-assess so the finding clears (or shows what's left)
    } catch (e) {
      notify.err(`${fix.label}: ${errorMessage(e)}`);
    } finally {
      setBusyFix(null);
    }
  };

  const dismissFinding = async (section: string, label: string, detail?: string) => {
    setBusyDismiss(dismissalKey(section, label, detail));
    try {
      await dismissMutation.mutateAsync({ section, label, detail });
      notify.ok(`dismissed warning: ${label}`);
    } catch (e) {
      notify.err(`dismiss failed: ${errorMessage(e)}`);
    } finally {
      setBusyDismiss(null);
    }
  };

  const restoreFinding = async (section?: string, label?: string, detail?: string) => {
    setBusyDismiss(section && label ? dismissalKey(section, label, detail) : '__all__');
    try {
      await restoreMutation.mutateAsync(section && label ? { section, label, detail } : {});
      notify.ok(label ? `restored warning: ${label}` : 'restored all dismissed warnings');
    } catch (e) {
      notify.err(`restore failed: ${errorMessage(e)}`);
    } finally {
      setBusyDismiss(null);
    }
  };

  // The browser's own reason (NotAllowedError and friends) isn't actionable to
  // an operator and useCopyToClipboard console.warns it for anyone debugging,
  // so the toast just reports the failure.
  const copyMarkdown = async () => {
    if (!report) return;
    if (await copyToClipboard(toMarkdown(report, review))) {
      notify.ok('report copied — paste into a GitHub issue');
    } else {
      notify.err('copy failed — the browser blocked clipboard access');
    }
  };

  // Only opens the form — nothing is filed until the operator submits on GitHub.
  const sendToHQ = async () => {
    if (!report) return;
    const title = `Station diagnostics — ${report.counts.fail} fail · ${report.counts.warn} warn · ${report.counts.skip} skip`;
    const body = `_Filed from DJ Doc (Admin → DJ Doc → station health)._\n\n${toMarkdown(report, review)}`;
    const full = `${HQ_ISSUES_NEW}?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
    // Too long to ride in the URL — copy it and prefill a pointer instead.
    if (full.length > HQ_URL_LIMIT) {
      // Clipboard may be blocked; the short form still opens either way.
      await copyToClipboard(body);
      const note =
        `_Filed from DJ Doc._\n\n` +
        `**${report.counts.ok} ok · ${report.counts.warn} warn · ${report.counts.fail} fail · ${report.counts.skip} skip**\n\n` +
        `> The full report was too long to prefill — it's on your clipboard, paste it below.`;
      window.open(
        `${HQ_ISSUES_NEW}?title=${encodeURIComponent(title)}&body=${encodeURIComponent(note)}`,
        '_blank',
        'noopener,noreferrer',
      );
      notify.info('report copied — paste it into the issue body');
      return;
    }
    window.open(full, '_blank', 'noopener,noreferrer');
  };

  // The top bar's "Run the levels" lands here with ?run=1. The flag is dropped
  // from the URL first, so a reload or the back button doesn't run it again.
  const router = useRouter();
  const askedToRun = useSearchParams().get('run') === '1';
  const autoRan = useRef(false);
  useEffect(() => {
    if (!askedToRun) {
      autoRan.current = false;
      return;
    }
    if (!ready || hydrating || autoRan.current) return;
    autoRan.current = true;
    router.replace('/admin/doctor');
    if (!running && !reviewing) void letsGo();
  });

  // The page's one DJ Doc. The intro and the health card never render together,
  // so whichever is up carries it through the run, the review and the verdict.
  const [pointed, setPointed] = useState<RigPartId | null>(null);
  const states = rigStates(report, running);
  const talk: DoctorTalk = {
    running,
    reviewing,
    fixing: busyFix !== null,
    failed: err !== null,
    report,
    review,
    states,
    first: fixFirstPart(report, review, states),
    pointed,
  };

  return (
    <div className="mx-auto max-w-[1100px] px-0 py-8 sm:px-7">
      {ready && !hydrating && !report && (
        <Card title="DJ Doc" sub="booth's open">
          <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,28rem)]">
            <div className="min-w-0">
              <DoctorStage talk={talk} className="mb-4" />
              <p className="text-[15px] leading-[1.65]">
                Yo — DJ Doc here, resident engineer for this station. I sit in the booth and listen to
                the whole rig like it&apos;s a record: is the low end clean, is anything clipping, is the
                mix on air or dropping out?
              </p>
              <p className="mt-3 text-[14px] leading-[1.6]">
                Hit <span className="font-bold">Let&apos;s go</span> and I&apos;ll run the levels on all of it,
                then tell you straight what&apos;s clean, what&apos;s muddy, and the one thing to fix first. No fluff.
              </p>
              <div className="mt-5 flex flex-wrap items-center gap-3">
                <Btn
                  tone="accent"
                  lg
                  onClick={letsGo}
                  disabled={running || reviewing}
                  className="px-9 py-3.5 text-[13px]"
                >
                  {running ? 'Running the levels…' : reviewing ? 'DJ Doc is listening…' : "Let's go"}
                </Btn>
                <span className="text-[12px] leading-[1.5] text-muted">
                  Runs the full check and gets DJ Doc&apos;s read in one go.
                </span>
              </div>
              {err && <ErrorState error={err} onRetry={run} />}
              <p className="mt-6 text-[13px] tracking-[0.14em] text-muted uppercase">Here&apos;s what I run the levels on</p>
              <ul className="mt-2 flex flex-col gap-2 text-[14px] leading-[1.5]">
                <li>
                  <span className="font-bold">The brain</span>{' '}
                  <span className="text-muted">— your LLM DJ: reachable, quick enough, dialed to the right settings.</span>
                </li>
                <li>
                  <span className="font-bold">The crate</span>{' '}
                  <span className="text-muted">— Navidrome + your mood tags: connected, and stocked so the picks aren&apos;t blind.</span>
                </li>
                <li>
                  <span className="font-bold">The mix</span>{' '}
                  <span className="text-muted">— Liquidsoap &amp; Icecast: on air, clean signal, listeners served.</span>
                </li>
                <li>
                  <span className="font-bold">The voice</span>{' '}
                  <span className="text-muted">— your TTS engine, and whether it actually fits the machine you&apos;re running on.</span>
                </li>
                <li>
                  <span className="font-bold">The extras</span>{' '}
                  <span className="text-muted">— web search for artist news, your hardware&apos;s muscle, and your backups.</span>
                </li>
              </ul>
            </div>
            <DoctorRig report={null} review={null} running={false} onPoint={setPointed} className="mx-auto w-full max-w-[28rem] lg:mt-2" />
          </div>
        </Card>
      )}

      {report && (
        <Card
          title="DJ Doc"
          sub="station health"
          right={
            <span className="flex items-center gap-1.5">
              <Pill tone="ink">{report.counts.ok} ok</Pill>
              {report.counts.warn > 0 && <Pill tone="accent">{report.counts.warn} warn</Pill>}
              {report.counts.fail > 0 && (
                <Pill tone="accent" className="border-[var(--accent)] bg-[var(--accent)] text-white">
                  {report.counts.fail} fail
                </Pill>
              )}
              {report.counts.skip > 0 && <Pill>{report.counts.skip} skip</Pill>}
            </span>
          }
        >
          <div className="grid items-center gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,28rem)]">
            <div className="min-w-0">
              <DoctorStage talk={talk} />
              <p className="mt-3 text-[14px] leading-[1.6] text-muted">
                DJ Doc checks the LLM, Navidrome and your library, the broadcast chain, the voices,
                web search, CPU, memory and storage. Anything with a safe fix gets a one-click button.
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <Btn tone="accent" onClick={letsGo} disabled={running || reviewing}>
                  <RefreshCw
                    size={13}
                    aria-hidden="true"
                    className={running || reviewing ? 'motion-safe:animate-spin' : undefined}
                  />
                  {running ? 'Running…' : reviewing ? 'DJ Doc is listening…' : 'Re-run Doctor'}
                </Btn>
                <Btn onClick={copyMarkdown}>
                  <Copy size={13} aria-hidden="true" /> Copy report as Markdown
                </Btn>
                <Btn
                  onClick={sendToHQ}
                  title="Open a prefilled GitHub issue with this report (you submit it)"
                >
                  <Send size={13} aria-hidden="true" /> Send report to Headquarters
                </Btn>
                <span className="font-mono text-[11px] text-muted">
                  last run {new Date(report.t).toLocaleTimeString()}
                </span>
              </div>
              {err && <ErrorState error={err} onRetry={run} />}
            </div>
            <DoctorRig report={report} review={review} running={running} onPoint={setPointed} className="mx-auto w-full max-w-[28rem]" />
          </div>
        </Card>
      )}

      {reviewing ? (
        <div role="status" aria-live="polite">
          <Card className="is-spotlight mt-6" title="DJ Doc says" sub="running the levels…">
            <p className="text-[15px] leading-[1.65] font-bold">DJ Doc is listening…</p>
            <p className="mt-1 text-[13px] leading-[1.55] text-muted">
              Playing your whole health report past the LLM and writing up what&apos;s clean,
              what&apos;s muddy, and the one thing to fix first. On a local model this can take
              20–60s — hang tight.
            </p>
            <div className="mt-4 flex flex-col gap-1.5" aria-hidden="true">
              <Shimmer className="text-[13px] leading-[1.55]" duration={2}>
                Spinning the report back like a rough mix…
              </Shimmer>
              <Shimmer className="text-[13px] leading-[1.55]" duration={2.4}>
                Listening for mud in the low end…
              </Shimmer>
              <Shimmer className="text-[13px] leading-[1.55]" duration={2.8}>
                Writing the verdict up straight. No fluff.
              </Shimmer>
            </div>
          </Card>
        </div>
      ) : review ? (
        <Card
          className="is-spotlight mt-6"
          title="DJ Doc says"
          right={
            review.available && review.overall ? (
              <Pill
                tone={review.overall === 'critical' ? 'accent' : review.overall === 'attention' ? 'accent' : 'ink'}
                className={review.overall === 'critical' ? 'border-[var(--accent)] bg-[var(--accent)] text-white' : undefined}
              >
                {review.overall}
              </Pill>
            ) : undefined
          }
        >
          {review.available ? (
            <div>
              {review.summary && (
                <MessageResponse className="text-[15px] leading-[1.65]">{review.summary}</MessageResponse>
              )}
              {review.priorities && review.priorities.length > 0 && (
                <ul className="mt-4 flex flex-col gap-3">
                  {review.priorities.map((p, i) => {
                    // Only offer the button when the tagged fix exists here.
                    const fix = p.fixId ? fixById.get(p.fixId) : undefined;
                    return (
                      <li key={i} className="border-l-2 border-[color:var(--separator-strong)] pl-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <Pill
                            tone={p.severity === 'low' ? 'ink' : 'accent'}
                            className={
                              p.severity === 'high'
                                ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                                : undefined
                            }
                          >
                            {p.severity}
                          </Pill>
                          <span className="text-[14px] font-bold">{p.title}</span>
                          {fix && (
                            <span className="ml-auto">
                              <Btn sm onClick={() => runFix(fix)} disabled={busyFix === fix.id}>
                                {busyFix === fix.id ? '…' : fix.label}
                              </Btn>
                            </span>
                          )}
                        </div>
                        <Reasoning defaultOpen={false} className="mt-1.5 mb-0">
                          <ReasoningTrigger className="group w-fit cursor-pointer text-[10px] font-bold tracking-[0.18em] text-muted uppercase hover:text-ink">
                            <span>The why &amp; the fix</span>
                            <ChevronDownIcon
                              className="size-3.5 transition-transform group-data-[state=open]:rotate-180"
                              aria-hidden="true"
                            />
                          </ReasoningTrigger>
                          <ReasoningContent className="mt-2 text-[13px] leading-[1.55]">
                            {`${p.why}\n\n**Fix:** ${p.suggestedFix}`}
                          </ReasoningContent>
                        </Reasoning>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          ) : (
            <p className="text-[13px] text-muted">
              DJ Doc can&apos;t review right now — {review.reason || 'the LLM is offline'}. Fix the LLM
              connection (Settings → LLM) and try again.
            </p>
          )}
        </Card>
      ) : null}

      {report && (report.sections.length > 0 || running) && (
        <Card className="mt-6" title="The rundown" sub={running ? 'running the levels…' : 'section by section'}>
          <div className="flex flex-col divide-y divide-[color:var(--separator-strong)]">
            {report.sections.map((sec) => {
              const visibleFindings = sec.findings.filter((f) => !f.dismissed);
              const fails = visibleFindings.filter((f) => f.status === 'fail').length;
              const warns = visibleFindings.filter((f) => f.status === 'warn').length;
              return (
                <Task key={sec.name} id={sectionAnchor(sec.name)} defaultOpen className="scroll-mt-20 py-2.5 first:pt-0 last:pb-0">
                  <TaskTrigger title={sec.name}>
                    <div className="flex w-full cursor-pointer items-center gap-2">
                      <span className="text-[11px] font-bold tracking-[0.18em] text-ink uppercase">{sec.name}</span>
                      {fails > 0 && (
                        <Pill tone="accent" className="border-[var(--accent)] bg-[var(--accent)] text-white">
                          {fails} fail
                        </Pill>
                      )}
                      {warns > 0 && <Pill tone="accent">{warns} warn</Pill>}
                      <ChevronDownIcon
                        className="ml-auto size-3.5 text-muted transition-transform group-data-[state=open]:rotate-180"
                        aria-hidden="true"
                      />
                    </div>
                  </TaskTrigger>
                  <TaskContent>
                    {visibleFindings.map((f, i) => {
                      const dismissKey = dismissalKey(sec.name, f.label, f.detail);
                      return (
                        <TaskItem
                          key={`${sec.name}-${f.label}-${i}`}
                          className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[14px] text-ink"
                        >
                          <StatusPill status={f.status} />
                          <span className="font-bold">{f.label}</span>
                          {f.detail && (
                            <span className="min-w-0 font-mono text-[12px] break-words text-muted">{f.detail}</span>
                          )}
                          {(f.fix || (f.status === 'warn' && !running)) && (
                            <span className="ml-auto flex items-center gap-2">
                              {f.fix && (
                                <Btn sm onClick={() => runFix(f.fix as DoctorFixAction)} disabled={busyFix === f.fix.id}>
                                  {busyFix === f.fix.id ? '…' : f.fix.label}
                                </Btn>
                              )}
                              {f.status === 'warn' && !running && (
                                <Btn
                                  sm
                                  onClick={() => dismissFinding(sec.name, f.label, f.detail)}
                                  disabled={busyDismiss === dismissKey}
                                  title="Hide this warning from the active report and health badge"
                                >
                                  {busyDismiss === dismissKey ? '…' : 'Dismiss'}
                                </Btn>
                              )}
                            </span>
                          )}
                          {f.hint && <p className="w-full text-[12px] leading-[1.5] break-words text-muted">{f.hint}</p>}
                        </TaskItem>
                      );
                    })}
                  </TaskContent>
                </Task>
              );
            })}
            {dismissedFindings.length > 0 && !running && (
              <div className="pt-3">
                <div className="flex flex-wrap items-center gap-2 text-[12px] text-muted">
                  <span>
                    {dismissedFindings.length} dismissed {dismissedFindings.length === 1 ? 'warning' : 'warnings'}
                  </span>
                  <Btn sm onClick={() => setShowDismissed((v) => !v)}>
                    {showDismissed ? 'Hide dismissed' : 'Show dismissed'}
                  </Btn>
                  <Btn
                    sm
                    onClick={() => restoreFinding()}
                    disabled={busyDismiss === '__all__'}
                  >
                    {busyDismiss === '__all__' ? '…' : 'Restore all'}
                  </Btn>
                </div>
                {showDismissed && (
                  <ul className="mt-2.5 flex flex-col gap-2">
                    {dismissedFindings.map(({ section, finding }, i) => {
                      const key = dismissalKey(section, finding.label, finding.detail);
                      return (
                        <li
                          key={`${key}-${i}`}
                          className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted"
                        >
                          <span className="text-[10px] font-bold tracking-[0.14em] uppercase">{section}</span>
                          <span className="font-bold text-ink">{finding.label}</span>
                          {finding.detail && (
                            <span className="min-w-0 font-mono text-[12px] break-words">{finding.detail}</span>
                          )}
                          <span className="ml-auto">
                            <Btn
                              sm
                              onClick={() => restoreFinding(section, finding.label, finding.detail)}
                              disabled={busyDismiss === key}
                            >
                              {busyDismiss === key ? '…' : 'Restore'}
                            </Btn>
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}
            {pendingSections.map((name, i) => (
              <div key={name} className="flex items-center py-2.5 last:pb-0">
                <Shimmer
                  as="span"
                  duration={1.6}
                  className="text-[11px] font-bold tracking-[0.18em] uppercase"
                >
                  {i === 0 ? `${name} — on the meter now…` : name}
                </Shimmer>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}

function StatusPill({ status }: { status: DoctorStatus }) {
  if (status === 'fail') {
    return (
      <Pill tone="accent" dot className="border-[var(--accent)] bg-[var(--accent)] text-white">
        fail
      </Pill>
    );
  }
  if (status === 'warn') {
    return (
      <Pill tone="accent" dot>
        warn
      </Pill>
    );
  }
  if (status === 'ok') {
    return (
      <Pill tone="ink" dot>
        ok
      </Pill>
    );
  }
  return <Pill dot>skip</Pill>;
}

function toMarkdown(report: DoctorReport, review: DoctorReview | null): string {
  const esc = (s: string) => s.replace(/\|/g, '\\|');
  const lines: string[] = [];
  lines.push('## SUB/WAVE diagnostics');
  lines.push('');
  lines.push(`Generated ${report.t}`);
  lines.push('');
  lines.push(
    `**${report.counts.ok} ok · ${report.counts.warn} warn · ${report.counts.fail} fail · ${report.counts.skip} skip**`,
  );
  for (const sec of report.sections) {
    lines.push('');
    lines.push(`### ${sec.name}`);
    lines.push('');
    lines.push('| Status | Check | Detail |');
    lines.push('| --- | --- | --- |');
    for (const f of sec.findings) {
      const detail = [f.detail, f.hint].filter((x): x is string => Boolean(x)).map(esc).join(' — ');
      const status = f.dismissed ? `${f.status} (dismissed)` : f.status;
      lines.push(`| ${status} | ${esc(f.label)} | ${detail} |`);
    }
  }
  if (review?.available) {
    lines.push('');
    lines.push('## Buddy review');
    lines.push('');
    if (review.overall) lines.push(`**Overall: ${review.overall}**`);
    lines.push('');
    if (review.summary) lines.push(review.summary);
    if (review.priorities && review.priorities.length > 0) {
      lines.push('');
      lines.push('### Priorities');
      for (const p of review.priorities) {
        lines.push(`- **[${p.severity}] ${p.title}** — ${p.why} _Fix:_ ${p.suggestedFix}`);
      }
    }
  }
  lines.push('');
  return lines.join('\n');
}
