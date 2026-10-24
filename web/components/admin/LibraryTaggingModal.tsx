'use client';


import { useEffect, useState, type ReactNode } from 'react';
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

type Tab = 'run' | 'rescan' | 'grids' | 'schedule' | 'reset';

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
  // 'redo' opens Redo with nothing ticked; 'reembed' ticks the similarity rebuild.
  intent: 'reembed' | 'redo' | 'beat-grids' | 'maintenance' | 'reset' | null;
  onStart: (steps?: TagSteps) => void;
  onReconcile: () => void;
  onRescan: (opts: RescanOpts) => void;
  // Wipe ALL tagging data and start fresh (deletes library.db server-side).
  onReset: () => void;
}

// One dialog, five jobs. Each tab holds one decision and one action, so the
// dialog never shows two Start buttons or two track limits at once.
const TABS: { key: Tab; label: string; danger?: boolean }[] = [
  { key: 'run', label: 'New music' },
  { key: 'rescan', label: 'Redo' },
  { key: 'grids', label: 'Beat grids' },
  { key: 'schedule', label: 'Schedule' },
  { key: 'reset', label: 'Reset', danger: true },
];

function BeatGridDialogControls({ onDone, analysisOff, busy }: {
  onDone: () => void; analysisOff: boolean; busy: boolean;
}) {
  const { adminFetch, ready } = useLibrary();
  return <BeatGridAdvanced adminFetch={adminFetch} ready={ready} onDone={onDone} analysisOff={analysisOff} busy={busy} />;
}

export default function LibraryTaggingModal(p: Props) {
  const [tab, setTab] = useState<Tab>('run');

  // All on by default EXCEPT the Demucs vocal pass, measured at ~90% of the
  // whole acoustics phase (~10s/track on a 24-thread CPU).
  const [steps, setSteps] = useState<TagSteps>({
    reconcile: true, enrich: true, tagLanguages: true, tagMoods: true, analyze: true, vocal: false, discogsBackfill: false,
  });
  const toggleStep = (k: keyof TagSteps) => setSteps(s => ({ ...s, [k]: !s[k] }));

  const [passes, setPasses] = useState<RescanOpts>({
    reseed: false, reEnrich: false, reLanguage: false, reAnalyze: false, upgrade: false,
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
  const passAllSelected = !!(passes.reseed && passes.reEnrich && passes.reLanguage && (reAnalyze || p.analysisOff) && passes.upgrade);
  const anyPass = !!(passes.reseed || passes.reEnrich || passes.reLanguage || reAnalyze || passes.upgrade);
  const reseedOnly = !!passes.reseed && !passes.reEnrich && !passes.reLanguage && !reAnalyze && !passes.upgrade;
  const clearPasses = () => {
    setPasses({ reseed: false, reEnrich: false, reLanguage: false, reAnalyze: false, upgrade: false });
    setUpgradeBlind(false);
  };

  useEffect(() => {
    if (!p.open) return;
    if (p.intent === 'maintenance') {
      setTab('schedule');
    } else if (p.intent === 'beat-grids') {
      setTab('grids');
    } else if (p.intent === 'reset') {
      setTab('reset');
    } else if (p.intent === 'redo') {
      setTab('rescan');
      setThenTag(false);
    } else if (p.intent === 'reembed') {
      setTab('rescan');
      setPasses({ reseed: true, reEnrich: false, reLanguage: false, reAnalyze: false, upgrade: false });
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
  const anyStep = effSteps.reconcile || effSteps.enrich || effSteps.tagLanguages || effSteps.tagMoods || effSteps.analyze;
  const onlyReconcile = effSteps.reconcile && !effSteps.enrich && !effSteps.tagLanguages && !effSteps.tagMoods && !effSteps.analyze;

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

  const close = () => p.onOpenChange(false);
  const runCount = [effSteps.reconcile, effSteps.enrich, effSteps.discogsBackfill, effSteps.tagMoods,
    effSteps.analyze, effSteps.vocal].filter(Boolean).length;
  const rescanCount = [passes.reEnrich, passes.reseed, reseedOnly && thenTag, passes.upgrade, reAnalyze,
    reAnalyze && p.vocalWanted && reAnalyzeVocal].filter(Boolean).length;
  const stepWord = (n: number) => `${n} ${n === 1 ? 'step' : 'steps'}`;
  const jobsHint = 'Track it under Library jobs.';
  const gridsLink = (
    <p className="border-t border-dashed border-separator-strong pt-3 text-[11px] text-muted">
      Beat grids are a separate job with its own track limit.{' '}
      <button type="button" className="font-bold text-vermilion underline-offset-2 hover:underline"
        onClick={() => setTab('grids')}>
        Open Beat grids →
      </button>
    </p>
  );
  const analyzerMissing = 'No analysis engine running — start the analyzer sidecar (docker compose up -d analyzer), point ANALYZE_URL at one, or configure ANALYZE_PYTHON for an in-process backend.';

  // The action row is the dialog's footer, so it stays in view however long the
  // step list above it scrolls.
  const footer = tab === 'run' ? (
    <div className="flex w-full flex-col gap-2.5">
      <p className="text-[11px] leading-[1.5] text-muted" aria-live="polite">
        {!anyStep ? 'Select at least one step.' : <>
          <b className="text-ink">{stepWord(runCount)}</b>
          {!onlyReconcile && <> · {p.batch === 'all' ? 'all eligible tracks' : `up to ${num(limitNum)} tracks`} per step</>}
          {effSteps.reconcile && !onlyReconcile && <> · the sync covers the whole library</>}
          {' · '}{effSteps.tagMoods ? <>uses {p.llmLabel ? <b>{p.llmLabel}</b> : 'your LLM'}</> : 'no LLM use'}.
          {' '}{jobsHint}
        </>}
      </p>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="lib-batch">
          <label htmlFor="modal-batch">Tracks per step</label>
          <select id="modal-batch" value={p.batch} disabled={onlyReconcile}
            onChange={e => p.setBatch(e.target.value as Batch)}>
            <option value="100">Up to 100</option>
            <option value="500">Up to 500</option>
            <option value="5000">Up to 5,000</option>
            <option value="10000">Up to 10,000</option>
            <option value="all">All eligible tracks</option>
          </select>
        </div>
        <div className="flex items-center gap-2.5">
          <Btn onClick={close}>Cancel</Btn>
          <Btn lg tone="accent" onClick={startRun} disabled={!anyStep || p.busy}>
            <Play size={13} /> {onlyReconcile ? 'Start library sync' : anyStep ? `Start ${stepWord(runCount)}` : 'Start'}
          </Btn>
        </div>
      </div>
    </div>
  ) : tab === 'rescan' ? (
    <div className="flex w-full flex-col gap-2.5">
      <p className="text-[11px] leading-[1.5] text-muted" aria-live="polite">
        {!anyPass ? 'Select at least one step.' : <>
          <b className="text-ink">{stepWord(rescanCount)}</b>
          {passes.reseed && ' · similarity rebuilds across the whole library'}
          {(passes.reEnrich || reAnalyze || passes.upgrade) && ` · ${passes.reseed ? 'other steps cover' : 'covers'} every track with a result`}
          {' · '}{passes.upgrade || (reseedOnly && thenTag) ? 'uses your LLM' : 'no chat LLM use'}
          {passes.reseed && ' · your embedding provider may charge'}.
          {' '}{jobsHint}
        </>}
      </p>
      <div className="flex flex-wrap items-center justify-end gap-2.5">
        <Btn onClick={close}>Cancel</Btn>
        <Btn lg tone="accent" disabled={!anyPass || p.busy} onClick={runRescan}>
          <RefreshCw size={13} /> {anyPass ? `Redo ${stepWord(rescanCount)}` : 'Redo'}
        </Btn>
      </div>
    </div>
  ) : tab === 'reset' ? (
    <>
      <Btn onClick={close}>Cancel</Btn>
      <Btn tone="danger" disabled={!resetAck || p.busy} onClick={() => setConfirmReset(true)}>
        <Trash2 size={12} /> Reset library…
      </Btn>
    </>
  ) : undefined;

  return (
    <Modal open={p.open} onOpenChange={p.onOpenChange} title="Library tagger" width={640} footer={footer}>
      <div className="-mx-5 -mt-4 flex gap-1 overflow-x-auto border-b border-separator-strong px-4" role="tablist" aria-label="Library tagger">
        {TABS.map(t => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => setTab(t.key)}
            className={cn(
              'shrink-0 border-b-2 px-3 py-2.5 text-[11px] font-bold tracking-[0.04em] whitespace-nowrap',
              t.danger && 'ml-auto',
              tab === t.key
                ? cn('text-ink', t.danger ? 'border-[var(--danger)]' : 'border-vermilion')
                : 'border-transparent text-muted hover:text-ink',
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="flex flex-col gap-4 pt-4">
        {(tab === 'run' || tab === 'rescan') && budgetWarn && (
          <div className="flex items-start gap-2 border border-l-[3px] border-[var(--danger)] bg-[color-mix(in_oklab,var(--danger)_8%,transparent)] px-3 py-2 text-[11px] leading-[1.5] text-ink">
            {budgetWarn === 'soft' ? (
              <span><b>Daily token budget nearly used</b> — this run will spend more against it.</span>
            ) : (
              <span>
                <b>Daily token budget exhausted</b> — LLM steps will fail until tomorrow (UTC).
                Non-LLM steps (sync, audio) still run.
              </span>
            )}
          </div>
        )}

        {tab === 'run' && (
          <>
            <p className="text-[12px] leading-[1.55] text-muted">
              Get music you&rsquo;ve added ready for the DJ. Steps run top to bottom and skip
              tracks that are already done.
            </p>
            <div className="grid gap-2.5">
              <Pass on={steps.reconcile} onClick={() => toggleStep('reconcile')}
                name="Sync music library" tag="Whole library"
                hint="Check all of Navidrome for added, moved or removed tracks. This step runs across the whole library." />
              <Pass on={steps.enrich} onClick={() => toggleStep('enrich')}
                name="Add music tags and lyrics" tag="Makes external requests"
                hint="Fetch Last.fm tags and lyrics when their sources are configured." />
              <Pass on={steps.tagLanguages} onClick={() => toggleStep('tagLanguages')}
                name="Tag languages" tag="network · AI fallback"
                hint="Detect lyric languages locally first, use exact MusicBrainz work metadata when available, and send only ambiguous lyric excerpts to the configured AI provider. Unknown stays unknown." />
              {p.discogsOn && (
                <Pass sub on={steps.enrich && !!steps.discogsBackfill} onClick={() => toggleStep('discogsBackfill')}
                  disabled={!steps.enrich} name="Also Discogs tags for older tracks" tag="Hours"
                  hint={!steps.enrich
                    ? 'Needs “Fetch tags and lyrics”.'
                    : 'Look up every older track still without Discogs genres and styles, not only the new ones. One or two lookups per album at Discogs\' 60 a minute: hours on a large library. A run that stops early carries on next time you tick this.'} />
              )}
              <Pass n={3} on={steps.tagMoods} onClick={() => toggleStep('tagMoods')}
                name="Tag mood and energy" tag="AI credits"
                hint="Your LLM labels a sample of tracks, and similar tracks take their tags from those."
                note={steps.tagMoods && seedEst != null && inScope != null ? <>
                  About <b className="mono-num">{num(seedEst)}</b> {seedEst === 1 ? 'track' : 'tracks'} in{' '}
                  <span className="mono-num">{Math.ceil(seedEst / 25)}</span>{' '}
                  {Math.ceil(seedEst / 25) === 1 ? 'batch' : 'batches'}
                  {p.llmLabel && <> on <b>{p.llmLabel}</b></>}, plus re-checks for uncertain tracks ·
                  about <b className="mono-num">{num(inScope)}</b> embedding calls
                  {p.embedLabel && <> on <b>{p.embedLabel}</b></>}
                </> : undefined} />
              <Pass n={4} on={effSteps.analyze} onClick={() => toggleStep('analyze')} disabled={analyzeLocked}
                name="Measure the audio" tag="Slow"
                hint={analyzeLocked
                  ? analyzerMissing
                  : p.soundsLikeActive
                    ? 'Tempo, key and intros, plus sounds-like fingerprints.'
                    : 'Tempo, key and intros. Enable audio fingerprints on the Library page to include them.'} />
              {p.vocalWanted && (
                <Pass sub on={effAnalyze && steps.vocal} onClick={() => toggleStep('vocal')}
                  disabled={!effAnalyze} name="Also find where the vocals are" tag="Very slow"
                  hint={!effAnalyze
                    ? 'Needs “Measure the audio”.'
                    : 'Uses Demucs to tell vocal passages from instrumental ones. On CPU this can take 10–30 seconds per track.'} />
              )}
            </div>
            {gridsLink}
          </>
        )}

        {tab === 'rescan' && (
          <>
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1.5">
              <span className="max-w-[54ch] text-[12px] leading-[1.55] text-muted">
                Do work again on tracks that already have a result. Use it after you change a
                model or your analysis settings. Nothing is ticked by default.
              </span>
              <button
                type="button"
                className="shrink-0 text-[11px] font-bold text-vermilion underline-offset-2 hover:underline disabled:opacity-40"
                disabled={p.busy}
                onClick={() => setPasses(passAllSelected
                  ? { reseed: false, reEnrich: false, reAnalyze: false, upgrade: false }
                  : { reseed: true, reEnrich: true, reLanguage: true, reAnalyze: !p.analysisOff, upgrade: true })}
              >
                {passAllSelected ? 'Clear all' : 'Select all'}
              </button>
            </div>
            <div className="grid gap-2.5">
              <Pass on={!!passes.reEnrich} onClick={() => togglePass('reEnrich')} name="Refresh music tags and lyrics" tag="Makes external requests"
                hint={`Re-fetch Last.fm tags and lyrics for tracks already enriched. External API calls.${p.discogsOn ? ' Discogs tags are kept: retag a track to ask Discogs about its album again.' : ''}`} />
              <Pass on={!!passes.reLanguage} onClick={() => togglePass('reLanguage')} name="Re-detect languages" tag="network · AI fallback"
                hint="Run language detection again for tracks that already have a language result, including previous unknowns." />
              <Pass on={!!passes.reseed} onClick={() => togglePass('reseed')} name="Rebuild track similarity" tag="Whole library"
                hint={`Only needed after changing the embedding model. Rebuilds the similarity vectors for the whole library${p.libraryTotal != null ? ` (${num(p.libraryTotal)} tracks)` : ''}, not just tagged tracks, and spends embedding calls again. Your mood tags are kept.`} />
              {reseedOnly && (
                <Pass sub on={thenTag} onClick={() => setThenTag(v => !v)}
                  name="Then tag the tracks still untagged" tag="AI credits"
                  hint="Carry on into tagging once the vectors are rebuilt, in the same run, so you don't have to come back and start it. Uses model calls." />
              )}
              <Pass on={!!passes.upgrade} onClick={() => togglePass('upgrade')} name="Retag mood and energy" tag="AI credits"
                hint="Ask the LLM again about tracks tagged with an older prompt or model. Never your manual tags."
                note={passes.upgrade ? (upgradeBlind
                  ? 'Model calls only for tracks that were tagged blind and have audio measurements now. The first run also counts every track tagged before this check existed, so on an analysed library it re-asks most LLM-tagged rows once.'
                  : 'Model calls for every row with a stale prompt or model: every LLM-tagged row once after an upgrade that changed the prompt, then none until the prompt or model changes again.') : undefined} />
              {passes.upgrade && (
                <Pass sub on={upgradeBlind} onClick={() => setUpgradeBlind(v => !v)}
                  name="Only tracks tagged before they were measured" tag="AI credits"
                  hint="Instead of the stale rows, retag just the tracks the model tagged without their tempo, key or vocal reading, and only those measured since, so the model now hears them. Never your manual tags." />
              )}
              <Pass on={!!passes.reAnalyze} onClick={() => togglePass('reAnalyze')} disabled={p.analysisOff} name="Re-measure the audio" tag="Slow"
                hint={p.analysisOff
                  ? analyzerMissing
                  : p.soundsLikeActive
                    ? "Drop and rebuild tempo, key and sounds-like for tracks you've already analysed."
                    : "Drop and rebuild tempo and key for tracks you've already analysed. Sounds-like is off."} />
              {p.vocalWanted && (
                <Pass sub on={!!passes.reAnalyze && reAnalyzeVocal} onClick={() => setReAnalyzeVocal(v => !v)}
                  disabled={!passes.reAnalyze} name="Also re-measure the vocals" tag="Very slow"
                  hint={!passes.reAnalyze
                    ? 'Needs “Re-measure the audio”.'
                    : 'Redo Demucs vocal separation too. Untick to keep your existing vocal ranges and skip the slow pass (~10-30s/track).'} />
              )}
            </div>
            {gridsLink}
          </>
        )}

        {tab === 'grids' && (
          <div className="-mx-3 -my-3 sm:-mx-5 sm:-my-5">
            <BeatGridDialogControls onDone={close} analysisOff={p.analysisOff} busy={p.busy} />
          </div>
        )}

        {tab === 'schedule' && <ScheduledTaggingCard />}

        {tab === 'reset' && (
          <>
            <div className="flex items-start gap-2.5 border border-l-[3px] border-[var(--danger)] bg-[color-mix(in_oklab,var(--danger)_8%,transparent)] px-3 py-2.5 text-[12px] leading-[1.55] text-ink">
              <AlertTriangle size={16} className="mt-px shrink-0 text-[var(--danger)]" />
              <span>
                <b>Reset wipes everything the tagger has learned</b>
                {p.libraryTotal != null ? <> about all <b className="mono-num">{num(p.libraryTotal)}</b> tracks</> : ''}.
                There is no undo short of restoring a backup.
              </span>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="border border-separator-strong p-3">
                <div className="caption mb-2 !text-[var(--danger)]">Deleted for good</div>
                <ul className="grid gap-1 text-[12px] leading-[1.5] text-ink">
                  <li>Mood and energy tags</li>
                  <li>Similarity embeddings</li>
                  <li>Audio analysis: bpm, key, loudness, vocals</li>
                  <li>Last.fm tags and lyrics</li>
                </ul>
              </div>
              <div className="border border-separator-strong p-3">
                <div className="caption mb-2">Kept</div>
                <ul className="grid gap-1 text-[12px] leading-[1.5] text-ink">
                  <li>Your music in Navidrome</li>
                  <li>Every track, back in the untagged pool</li>
                </ul>
              </div>
            </div>
            <p className="text-[12px] leading-[1.55] text-muted">
              Afterwards coverage starts from <b>0%</b> and needs a full run to rebuild, the slow
              audio and embedding steps included. Changed a model?{' '}
              <button type="button" className="font-bold text-vermilion underline-offset-2 hover:underline"
                onClick={() => setTab('rescan')}>
                Redo
              </button>{' '}
              repeats just the affected work and keeps your tags.
            </p>
            <Pass on={resetAck} onClick={() => setResetAck(v => !v)} disabled={p.busy}
              name="I understand this permanently deletes all tagging data"
              hint="Tags, embeddings and audio analysis for the whole library are erased and cannot be recovered." />
          </>
        )}
      </div>

      <V3AlertDialog
        open={confirmRescan}
        onOpenChange={setConfirmRescan}
        title={p.libraryTotal != null ? `Re-embed all ${num(p.libraryTotal)} tracks?` : 'Re-embed the whole library?'}
        description={`This rebuilds ${p.libraryTotal != null ? `all ${num(p.libraryTotal)} ` : 'every '}similarity vectors from scratch — the whole library, not just tagged tracks — re-spending embedding calls (can take several minutes on a large library, longer with a heavier model). Existing mood tags are kept and reused as seeds. Only needed after changing the embedding model.${reseedOnly && thenTag ? ' It then continues into the forward tag pass, tagging every remaining untagged track in the same run (uses model calls).' : ''}`}
        confirmLabel="redo"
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

// One selectable step. `n` numbers a top-level step of the run, `sub` indents an
// option that rides on the step above it, and `note` is a live figure (a cost
// estimate) shown under the hint while the step is on.
function Pass({ on, onClick, name, hint, disabled, tag, n, sub, note }: {
  on: boolean; onClick: () => void; name: string; hint: string; disabled?: boolean; tag?: string;
  n?: number; sub?: boolean; note?: ReactNode;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      className={cn('lib-pass', on && 'on', sub && 'sub')}
      onClick={onClick}
      disabled={disabled}
    >
      <span className="box">
        <svg width="11" height="11" viewBox="0 0 12 12" fill="none">
          <path d="M2.5 6.2L4.8 8.5L9.5 3.5" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <span className="lib-pass-name">
            {n != null && <span className="mono-num mr-1.5 text-muted">{n}</span>}
            {name}
          </span>
          {tag && <Chip>{tag}</Chip>}
        </span>
        <span className="lib-pass-hint">{hint}</span>
        {note && <span className="lib-pass-note">{note}</span>}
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
