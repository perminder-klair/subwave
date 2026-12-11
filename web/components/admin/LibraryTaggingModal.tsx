'use client';


import { useEffect, useState } from 'react';
import { Play, RefreshCw, Trash2, AlertTriangle } from 'lucide-react';
import { Modal } from '../ui/modal';
import { V3AlertDialog } from '../ui/alert-dialog';
import { Btn } from './ui';
import { cn } from '../../lib/cn';
import type { Batch, BudgetMode, RescanOpts, TagSteps } from './LibraryTaggingPanel';
import { num } from './LibraryTaggingPanel';
import ScheduledTaggingCard from './library/ScheduledTaggingCard';
import { BeatGridAdvanced } from './library/BeatGridControls';
import { useLibrary } from './library/LibraryContext';

type Tab = 'run' | 'rescan' | 'reset';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  batch: Batch;
  setBatch: (b: Batch) => void;
  busy: boolean;
  remaining: number | null;
  // A model-change reseed rebuilds the WHOLE library, not just the tagged set,
  // so the re-embed copy spells out this total. null while coverage is counting.
  libraryTotal: number | null;
  // analysisOff locks the "Analyze acoustics" step; vocalWanted keeps the vocal
  // sub-toggles hidden until the operator opts vocal in on the panel (#646).
  analysisOff: boolean;
  vocalWanted: boolean;
  // Tags from Discogs is on: the enrich step offers a whole-library lookup.
  discogsOn: boolean;
  // The dimension is enabled AND the engine can produce fingerprints. false →
  // the analyse steps run bpm/key only, so their hints drop the promise.
  soundsLikeActive: boolean;
  // null (old controller / not yet polled) is treated as 'normal', no warning.
  budgetMode: BudgetMode | null;
  // Cost-preview attribution (#1162): mood/energy seed calls bill to the DJ's
  // chat LLM (settings.llm), NOT the embedding provider. null until the settings
  // poll lands, and the line then omits the attribution.
  llmLabel: string | null;
  embedLabel: string | null;
  // When set, the modal opens straight to the matching tab/selection.
  intent: 'reembed' | 'beat-grids' | 'maintenance' | null;
  onStart: (steps?: TagSteps) => void;
  onReconcile: () => void;
  onRescan: (opts: RescanOpts) => void;
  // Wipe ALL tagging data and start fresh (deletes library.db server-side).
  onReset: () => void;
}

const TABS: { key: Tab; label: string }[] = [
  { key: 'run', label: 'Run' },
  { key: 'rescan', label: 'Re-scan' },
];

function BeatGridDialogControls({ onDone, analysisOff, busy, fixedRefresh }: {
  onDone: () => void; analysisOff: boolean; busy: boolean; fixedRefresh?: boolean;
}) {
  const { adminFetch, ready } = useLibrary();
  return <BeatGridAdvanced adminFetch={adminFetch} ready={ready} onDone={onDone} analysisOff={analysisOff} busy={busy}
    fixedRefresh={fixedRefresh} />;
}

export default function LibraryTaggingModal(p: Props) {
  const [tab, setTab] = useState<Tab>('run');

  // All on by default EXCEPT the Demucs vocal pass, measured at ~90% of the
  // whole acoustics phase (~10s/track on a 24-thread CPU).
  const [steps, setSteps] = useState<TagSteps>({
    reconcile: true, enrich: true, tagMoods: true, analyze: true, vocal: false, discogsBackfill: false,
  });
  const toggleStep = (k: keyof TagSteps) => setSteps(s => ({ ...s, [k]: !s[k] }));

  const [passes, setPasses] = useState<RescanOpts>({
    reseed: false, reEnrich: false, reAnalyze: false, upgrade: false,
  });
  // Does a Re-analyse-acoustics pass also redo the slow Demucs pass? Unticking
  // keeps existing vocal ranges.
  const [reAnalyzeVocal, setReAnalyzeVocal] = useState(true);
  // Narrows Re-decide to the rows the model tagged before the track was
  // measured, and only those measured since. Off: the stale prompt/model scope.
  const [upgradeBlind, setUpgradeBlind] = useState(false);
  const [confirmRescan, setConfirmRescan] = useState(false);
  // Offered only when Re-embed is the ONLY selected pass — combining the
  // continuation with other re-* passes isn't well-defined.
  const [thenTag, setThenTag] = useState(false);
  const togglePass = (k: keyof RescanOpts) => setPasses(prev => ({ ...prev, [k]: !prev[k] }));

  // Reset takes two confirmations: this checkbox arms the button, which then
  // opens a danger alert dialog.
  const [resetAck, setResetAck] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const reAnalyze = !!passes.reAnalyze && !p.analysisOff;
  const passAllSelected = !!(passes.reseed && passes.reEnrich && (reAnalyze || p.analysisOff) && passes.upgrade);
  const anyPass = !!(passes.reseed || passes.reEnrich || reAnalyze || passes.upgrade);
  const reseedOnly = !!passes.reseed && !passes.reEnrich && !reAnalyze && !passes.upgrade;
  const clearPasses = () => {
    setPasses({ reseed: false, reEnrich: false, reAnalyze: false, upgrade: false });
    setUpgradeBlind(false);
  };

  useEffect(() => {
    if (!p.open) return;
    if (p.intent === 'maintenance') {
      setTab('reset');
    } else if (p.intent === 'reembed') {
      setTab('rescan');
      setPasses({ reseed: true, reEnrich: false, reAnalyze: false, upgrade: false });
      // Staleness blocked a run the operator wanted — default to continuing into it.
      setThenTag(true);
    } else {
      setTab('run');
      setThenTag(false);
    }
    // Every open starts un-armed so Reset can't be one-clicked from a stale tick.
    setResetAck(false);
    // Only re-run when the modal transitions open (or the intent changes).
  }, [p.open, p.intent]);

  // Analyze can't run without an engine — force it off + lock the box.
  const analyzeLocked = p.analysisOff;
  const effAnalyze = analyzeLocked ? false : steps.analyze;
  const effSteps: TagSteps = {
    ...steps,
    analyze: effAnalyze,
    // Otherwise send false — a harmless --no-vocal the backend ignores.
    vocal: effAnalyze && p.vocalWanted ? steps.vocal : false,
    // Hours on a large library: only when asked, and only with the enrich step.
    discogsBackfill: p.discogsOn && steps.enrich && !!steps.discogsBackfill,
  };
  const anyStep = effSteps.reconcile || effSteps.enrich || effSteps.tagMoods || effSteps.analyze;
  const onlyReconcile = effSteps.reconcile && !effSteps.enrich && !effSteps.tagMoods && !effSteps.analyze;

  // Run-tab cost preview. seedEst is the up-front LLM seed budget tag-library.ts
  // spends before propagation carries the rest; the batch-of-25 divisor mirrors
  // tag-library's default --batch. Suppressed until coverage has live counts.
  const limitNum = p.batch === 'all' ? Infinity : parseInt(p.batch, 10);
  const inScope =
    p.remaining == null
      ? null
      : limitNum === Infinity
        ? p.remaining
        : Math.min(limitNum, p.remaining);
  const seedEst =
    inScope != null && p.libraryTotal != null ? Math.min(seedBudget(p.libraryTotal), inScope) : null;
  // 'normal' (or unknown) → no banner; soft/hard get a spend caution.
  const budgetWarn = p.budgetMode === 'soft' || p.budgetMode === 'hard' ? p.budgetMode : null;

  const startRun = () => {
    if (!anyStep || p.busy) return;
    // A reconcile-only selection is the existing walk+prune endpoint.
    if (onlyReconcile) p.onReconcile();
    else p.onStart(effSteps);
    p.onOpenChange(false);
  };

  // Only carry the vocal override when re-analysing AND vocal is opted-in; else
  // omit it so the run defers to settings.audio.vocalActivity.
  const rescanPayload = (): RescanOpts => ({
    ...passes,
    reAnalyze,
    vocal: reAnalyze && p.vocalWanted ? reAnalyzeVocal : undefined,
    upgradeBlind: passes.upgrade && upgradeBlind ? true : undefined,
    // Only carry the continuation when reseed is the sole pass and it's ticked.
    thenTag: reseedOnly && thenTag ? true : undefined,
  });
  const runRescan = () => {
    if (!anyPass || p.busy) return;
    // Re-embedding re-spends track embeddings — confirm first; lighter passes go.
    if (passes.reseed) { setConfirmRescan(true); return; }
    p.onRescan(rescanPayload());
    clearPasses();
    p.onOpenChange(false);
  };

  const runWork = [
    effSteps.reconcile && 'sync music library', effSteps.enrich && 'add tags and lyrics',
    effSteps.analyze && 'find tempo, key and intros', effSteps.vocal && 'detect vocals',
    effSteps.tagMoods && 'tag mood and energy',
  ].filter(Boolean).join(', ');
  const rescanWork = [
    passes.reEnrich && 'refresh tags and lyrics', passes.reseed && 'rebuild similarity fingerprints',
    passes.upgrade && 'retag mood and energy', passes.reAnalyze && 're-measure tempo, key and intros',
    reAnalyze && p.vocalWanted && reAnalyzeVocal && 're-measure vocals',
    reseedOnly && thenTag && 'tag remaining tracks',
  ].filter(Boolean).join(', ');
  const jobsHint = <p className="text-[12px] text-muted">
    After starting, find progress, results and <b>Cancel job</b> under <b>Library jobs</b> on the Library page.
  </p>;
  const beatGridOptions = (refresh: boolean) => (
    <details key={refresh ? 'rescan-grids' : 'run-grids'} className="border-t border-dashed border-separator-strong pt-3">
      <summary className="cursor-pointer text-[11px] font-bold text-ink">Advanced · Beat grids</summary>
      <p className="mt-2 text-[11px] text-muted">
        Measure beat and bar timing for smoother transitions. Grids can prepare as tracks play, and a batch gets the station ready sooner.
      </p>
      <p className="mt-1 text-[11px] text-muted">
        {refresh ? 'Touches tracks with a saved whole-track result.' : 'Touches tracks with missing or outdated whole-track grids.'}
        {' '}Starts a separate job with its own track limit. It uses no LLM.
      </p>
      <BeatGridDialogControls onDone={() => p.onOpenChange(false)} analysisOff={p.analysisOff} busy={p.busy}
        fixedRefresh={refresh} />
    </details>
  );

  if (p.intent === 'beat-grids') {
    return (
      <Modal open={p.open} onOpenChange={p.onOpenChange} title="Library Tagger · Advanced" width={620}>
        {p.open && <BeatGridDialogControls onDone={() => p.onOpenChange(false)} analysisOff={p.analysisOff} busy={p.busy} />}
      </Modal>
    );
  }

  return (
    <Modal open={p.open} onOpenChange={p.onOpenChange} title={p.intent === 'maintenance' ? 'Library maintenance' : 'Start Tagging'} width={620}>
      {p.intent !== 'maintenance' && <div className="flex gap-1 border-b border-separator-strong px-1">
        {TABS.map(t => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key)}
            className={cn(
              'border-b-2 px-3 py-2 text-[11px] font-bold tracking-[0.04em]',
              tab === t.key ? 'border-vermilion text-ink' : 'border-transparent text-muted hover:text-ink',
            )}
          >
            {t.label}
          </button>
        ))}
      </div>}

      <div className="flex flex-col gap-4 p-3 sm:p-5">
        {tab !== 'reset' && budgetWarn && (
          <div className="flex items-start gap-2 border border-l-[3px] border-[var(--danger)] bg-[color-mix(in_oklab,var(--danger)_8%,transparent)] px-3 py-2 text-[11px] leading-[1.5] text-ink">
            {budgetWarn === 'soft' ? (
              <span><b>Daily token budget nearly used</b> — this run will spend more against it.</span>
            ) : (
              <span>
                <b>Daily token budget exhausted</b> — LLM steps will fail until tomorrow (UTC).
                Non-LLM steps (reconcile, acoustics) still run.
              </span>
            )}
          </div>
        )}
        {p.intent !== 'maintenance' && tab === 'run' && (
          <>
            <p className="text-[12px] leading-[1.55] text-muted">
              Process new or incomplete tracks. Use Run when you’ve added an album.
            </p>
            <div className="grid gap-2.5">
              <Pass on={steps.reconcile} onClick={() => toggleStep('reconcile')}
                name="Sync music library" tag="Whole library"
                hint="Check all of Navidrome for added, moved or removed tracks. This step runs across the whole library." />
              <Pass on={steps.enrich} onClick={() => toggleStep('enrich')}
                name="Add music tags and lyrics" tag="Makes external requests"
                hint="Fetch Last.fm tags and lyrics when their sources are configured." />
              {p.discogsOn && (
                <div className="pl-6">
                  <Pass on={steps.enrich && !!steps.discogsBackfill} onClick={() => toggleStep('discogsBackfill')}
                    disabled={!steps.enrich} name="Discogs tags for the whole library" tag="hours"
                    hint={!steps.enrich
                      ? 'Part of enrichment — tick "Enrich metadata" first.'
                      : 'Also look up every older track still without Discogs genres and styles, not only the new ones. One or two lookups per album at Discogs\' 60 a minute: hours on a large library. A run that stops early carries on next time you tick this.'} />
                </div>
              )}
              <Pass on={steps.tagMoods} onClick={() => toggleStep('tagMoods')}
                name="Tag mood and energy" tag="Uses AI credits"
                hint="Uses your LLM to label mood and energy, then uses embeddings to apply similar tags to related tracks." />
              {steps.tagMoods && seedEst != null && inScope != null && (
                <p className="-mt-1 pl-[26px] text-[11px] leading-[1.5] text-muted">
                  Estimated <span className="mono-num">{num(seedEst)}</span> seed tracks in about{' '}
                  <span className="mono-num">{Math.ceil(seedEst / 25)}</span> batches
                  {p.llmLabel && <> on <b>{p.llmLabel}</b></>}, plus re-checks
                  for uncertain tracks · ≈ <span className="mono-num">{num(inScope)}</span> embedding calls
                  {p.embedLabel && <> on <b>{p.embedLabel}</b></>}
                </p>
              )}
              <Pass on={effSteps.analyze} onClick={() => toggleStep('analyze')} disabled={analyzeLocked}
                name="Find tempo, key and intros" tag="Slow"
                hint={analyzeLocked
                  ? 'No analysis engine running — start the analyzer sidecar (docker compose up -d analyzer), point ANALYZE_URL at one, or configure ANALYZE_PYTHON for an in-process backend.'
                  : p.soundsLikeActive
                    ? 'Tempo, key & intro, plus sounds-like fingerprints. The slow step; vocal separation is split out below.'
                    : 'Measure tracks with missing acoustic analysis. Enable audio fingerprints on the Library page to include them.'} />
              {p.vocalWanted && (
                <div className="pl-6">
                  <Pass on={effAnalyze && steps.vocal} onClick={() => toggleStep('vocal')}
                    disabled={!effAnalyze} name="Detect where vocals occur" tag="very slow"
                    hint={!effAnalyze
                      ? 'Part of acoustic analysis — select tempo, key and intros first.'
                      : 'Uses Demucs to distinguish vocal and instrumental passages. On CPU this can take 10–30 seconds per track.'} />
                </div>
              )}
            </div>
            {beatGridOptions(false)}
            <div className="text-[12px] text-ink" aria-live="polite">
              {anyStep ? <><b>Selected work:</b> {runWork}. The catalogue check covers all of Navidrome.{' '}
                {!onlyReconcile && (p.batch === 'all' ? 'Other steps process all eligible tracks.' :
                  `Other steps process up to ${num(limitNum)} eligible tracks per step. They can touch different tracks.`)}
                {' '}{effSteps.tagMoods ? `Uses your LLM${p.llmLabel ? ` (${p.llmLabel})` : ''} for mood and energy.` : 'No LLM use.'}
              </> : 'Select at least one step.'}
            </div>
            {jobsHint}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-dashed border-separator-strong pt-3.5">
              <div className="lib-batch">
                <label htmlFor="modal-batch">Tracks to process</label>
                <select id="modal-batch" value={p.batch} onChange={e => p.setBatch(e.target.value as Batch)}>
                  <option value="100">Up to 100</option>
                  <option value="500">Up to 500</option>
                  <option value="5000">Up to 5,000</option>
                  <option value="10000">Up to 10,000</option>
                  <option value="all">All eligible tracks</option>
                </select>
              </div>
              <div className="flex items-center gap-2.5">
                <Btn onClick={() => p.onOpenChange(false)}>Close</Btn>
                <Btn lg tone="accent" onClick={startRun} disabled={!anyStep || p.busy}>
                  <Play size={13} /> {onlyReconcile ? 'Start library sync' : 'Start selected work'}
                </Btn>
              </div>
            </div>
          </>
        )}

        {p.intent !== 'maintenance' && tab === 'rescan' && (
          <>
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1.5">
              <span className="max-w-[52ch] text-[12px] leading-[1.55] text-muted">
                Redo existing analysis or tags. Use Re-scan when you’ve changed your analysis settings or switched models.
              </span>
              <button
                type="button"
                className="shrink-0 text-[11px] font-bold text-vermilion underline-offset-2 hover:underline disabled:opacity-40"
                disabled={p.busy}
                onClick={() => setPasses(passAllSelected
                  ? { reseed: false, reEnrich: false, reAnalyze: false, upgrade: false }
                  : { reseed: true, reEnrich: true, reAnalyze: !p.analysisOff, upgrade: true })}
              >
                {passAllSelected ? 'Clear all' : 'Select all'}
              </button>
            </div>
            <div className="grid gap-2.5">
              <Pass on={!!passes.reEnrich} onClick={() => togglePass('reEnrich')} name="Refresh music tags and lyrics" tag="Makes external requests"
                hint={`Re-fetch Last.fm tags and lyrics for tracks already enriched. External API calls.${p.discogsOn ? ' Discogs tags are kept: retag a track to ask Discogs about its album again.' : ''}`} />
              <Pass on={!!passes.reseed} onClick={() => togglePass('reseed')} name="Rebuild track similarity" tag="Whole library"
                hint={`Drop & rebuild the similarity vectors for your whole library${p.libraryTotal != null ? ` (${num(p.libraryTotal)} tracks)` : ''} at the current embedding model — not just tagged tracks. Re-spends embedding calls; only needed after a model change. Your mood tags are kept.`} />
              {reseedOnly && (
                <div className="pl-6">
                  <Pass on={thenTag} onClick={() => setThenTag(v => !v)}
                    name="Then tag remaining tracks" tag="Uses AI credits"
                    hint="Continue into the forward tag pass once vectors are rebuilt — tags all remaining untagged tracks in the same run, so you don't have to come back and start it. Uses model calls." />
                </div>
              )}
              <Pass on={!!passes.upgrade} onClick={() => togglePass('upgrade')} name="Retag mood and energy" tag="Uses AI credits"
                hint="Re-tag already-tagged rows whose prompt or model has gone stale (never your manual tags). A changed tagging prompt or model means a re-ask: after an upgrade that changes the prompt, the next run re-asks every LLM-tagged row once. Uses model calls." />
              {passes.upgrade && (
                <div className="pl-6">
                  <Pass on={upgradeBlind} onClick={() => setUpgradeBlind(v => !v)}
                    name="Only tracks tagged before they were measured" tag="AI · billed"
                    hint="Instead of the stale rows, re-tag just the tracks the model tagged without their tempo, key or vocal reading, and only those that have been measured since — so the model now hears them. Never your manual tags." />
                </div>
              )}
              {passes.upgrade && (
                <p className="-mt-1 pl-[26px] text-[11px] leading-[1.5] text-muted">
                  {upgradeBlind
                    ? 'Model calls only for tracks that were tagged blind and have audio measurements now. The first run also counts every track tagged before this check existed, so on an analysed library it re-asks most LLM-tagged rows once.'
                    : 'Model calls for every row with a stale prompt or model: every LLM-tagged row once after an upgrade that changed the prompt, then none until the prompt or model changes again.'}
                </p>
              )}
              <Pass on={!!passes.reAnalyze} onClick={() => togglePass('reAnalyze')} disabled={p.analysisOff} name="Re-measure tempo, key and intros" tag="slow"
                hint={p.analysisOff
                  ? 'No analysis engine running — start the analyzer sidecar (docker compose up -d analyzer), point ANALYZE_URL at one, or configure ANALYZE_PYTHON for an in-process backend.'
                  : p.soundsLikeActive
                    ? "Redo bpm/key + sounds-like for tracks you've already analysed. Drops their acoustic data and rebuilds it."
                    : "Redo bpm/key for tracks you've already analysed. Drops their acoustic data and rebuilds it. Sounds-like is off."} />
              {p.vocalWanted && (
                <div className="pl-6">
                  <Pass on={!!passes.reAnalyze && reAnalyzeVocal} onClick={() => setReAnalyzeVocal(v => !v)}
                    disabled={!passes.reAnalyze} name="Re-measure vocal activity" tag="very slow"
                    hint={!passes.reAnalyze
                      ? 'Part of Re-analyse acoustics — tick that first.'
                      : 'Also redo Demucs vocal separation. Untick to keep your existing vocal ranges and skip the slow pass (~10-30s/track).'} />
                </div>
              )}
            </div>
            {beatGridOptions(true)}
            <div className="text-[12px] text-ink" aria-live="polite">
              {anyPass ? <><b>Selected work:</b> {rescanWork}. {' '}
                The catalogue check covers all of Navidrome. {passes.reseed && 'Track similarity rebuilds across the whole library. '}
                {(passes.reEnrich || reAnalyze || passes.upgrade) && 'Other selected steps cover all eligible tracks with existing results. '}
                {' '}{passes.upgrade || (reseedOnly && thenTag) ? 'Uses your LLM for mood and energy.' : 'No chat LLM use.'}
                {passes.reseed && ' Your embedding provider may charge for rebuilding vectors.'}
              </> : 'Select at least one step.'}
            </div>
            {jobsHint}
            <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-dashed border-separator-strong pt-3.5">
              <Btn onClick={() => p.onOpenChange(false)}>Close</Btn>
              <Btn tone="accent" disabled={!anyPass || p.busy} onClick={runRescan}>
                <RefreshCw size={12} /> Start re-scan
              </Btn>
            </div>
          </>
        )}

        {tab === 'reset' && (
          <>
            <ScheduledTaggingCard />
            <div className="flex items-start gap-2.5 border border-l-[3px] border-[var(--danger)] bg-[color-mix(in_oklab,var(--danger)_8%,transparent)] px-3 py-2.5 text-[12px] leading-[1.55] text-ink">
              <AlertTriangle size={16} className="mt-px shrink-0 text-vermilion" />
              <span>
                <b>This wipes everything the tagger has learned.</b> It permanently deletes all
                mood &amp; energy tags, similarity embeddings, acoustic analysis (bpm / key /
                loudness / vocal), and Last.fm / lyric enrichment
                {p.libraryTotal != null ? <> for all <b className="mono-num">{num(p.libraryTotal)}</b> tracks</> : ''}.
                Your music in Navidrome is <b>not</b> touched — every track just returns to the
                untagged pool.
              </span>
            </div>
            <p className="text-[12px] leading-[1.55] text-muted">
              There&rsquo;s no undo short of restoring a backup. Afterwards you&rsquo;ll start from{' '}
              <b>0%</b> and need a fresh <b>Run</b> (including the slow acoustic + embedding passes)
              to rebuild coverage. Use this only to start completely clean — for a model change,
              the <b>Re-scan</b> tab redoes just the affected work and keeps your tags.
            </p>
            <button
              type="button"
              role="checkbox"
              aria-checked={resetAck}
              className={cn('lib-pass', resetAck && 'on')}
              onClick={() => setResetAck(v => !v)}
              disabled={p.busy}
            >
              <span className="box">
                <svg width="11" height="11" viewBox="0 0 12 12" fill="none">
                  <path d="M2.5 6.2L4.8 8.5L9.5 3.5" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </span>
              <span>
                <span className="lib-pass-name">I understand this permanently deletes all tagging data</span>
                <span className="lib-pass-hint">
                  Tags, embeddings, and acoustic analysis for the whole library are erased and cannot be recovered.
                </span>
              </span>
            </button>
            <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-dashed border-separator-strong pt-3.5">
              <Btn onClick={() => p.onOpenChange(false)}>Close</Btn>
              <Btn tone="danger" disabled={!resetAck || p.busy} onClick={() => setConfirmReset(true)}>
                <Trash2 size={12} /> Reset library…
              </Btn>
            </div>
          </>
        )}
      </div>

      <V3AlertDialog
        open={confirmRescan}
        onOpenChange={setConfirmRescan}
        title={p.libraryTotal != null ? `Re-embed all ${num(p.libraryTotal)} tracks?` : 'Re-embed the whole library?'}
        description={`This rebuilds ${p.libraryTotal != null ? `all ${num(p.libraryTotal)} ` : 'every '}similarity vectors from scratch — the whole library, not just tagged tracks — re-spending embedding calls (can take several minutes on a large library, longer with a heavier model). Existing mood tags are kept and reused as seeds. Only needed after changing the embedding model.${reseedOnly && thenTag ? ' It then continues into the forward tag pass, tagging every remaining untagged track in the same run (uses model calls).' : ''}`}
        confirmLabel="re-scan"
        danger
        onConfirm={() => { p.onRescan(rescanPayload()); clearPasses(); setConfirmRescan(false); p.onOpenChange(false); }}
      />

      <V3AlertDialog
        open={confirmReset}
        onOpenChange={setConfirmReset}
        title={p.libraryTotal != null ? `Delete all tagging data for ${num(p.libraryTotal)} tracks?` : 'Delete all tagging data?'}
        description={`This permanently erases every mood/energy tag, similarity embedding, acoustic-analysis result (bpm, key, loudness, vocal), and Last.fm/lyric enrichment${p.libraryTotal != null ? ` across all ${num(p.libraryTotal)} tracks` : ''}. Your music in Navidrome is not affected — but there is no undo short of restoring a backup, and rebuilding coverage means a full tag + analysis run from scratch.`}
        confirmLabel="Delete everything"
        danger
        onConfirm={() => { p.onReset(); setConfirmReset(false); setResetAck(false); p.onOpenChange(false); }}
      />
    </Modal>
  );
}

function Pass({ on, onClick, name, hint, disabled, tag }: {
  on: boolean; onClick: () => void; name: string; hint: string; disabled?: boolean; tag?: string;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      className={cn('lib-pass', on && 'on')}
      onClick={onClick}
      disabled={disabled}
    >
      <span className="box">
        <svg width="11" height="11" viewBox="0 0 12 12" fill="none">
          <path d="M2.5 6.2L4.8 8.5L9.5 3.5" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
      <span>
        <span className="lib-pass-name">
          {name}
          {tag && <span className="ml-2 inline-block align-[1.5px]"><Chip>{tag}</Chip></span>}
        </span>
        <span className="lib-pass-hint">{hint}</span>
      </span>
    </button>
  );
}

// MIRROR of controller/src/music/tag-library.ts `autoSeedCount` (the backend
// copy is authoritative): keep the 200 / 2500 / 0.04 constants in sync — a
// comment there points back here.
function seedBudget(librarySize: number): number {
  return Math.max(200, Math.min(2500, Math.round(librarySize * 0.04)));
}

function Chip({ children }: { children: string }) {
  return (
    <span className="rounded-[3px] border border-separator-strong bg-[var(--ink-soft)] px-1.5 py-px text-[9px] font-bold tracking-[0.08em] text-muted uppercase">
      {children}
    </span>
  );
}
