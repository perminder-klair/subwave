'use client';

import type { ChangeEvent } from 'react';
import { settingsForm } from './settings/form-state';
import { atPath, samePath, sameForm, countLeafDiffs, dirtyPaths, restorePaths, ownsErrorPath, mergePatchErrors, unsavedAnywhere } from './settings/form-diff';
import { archivesSavePayload, dangerSavePayload, stemsSavePayload } from './settings/save-payload';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { notify, errorMessage } from '../../lib/notify';
import { useAdminAuth } from '../../lib/adminAuth';
import {
  AdminResponseError,
  adminResponse,
} from '../../lib/admin-query';
import { V3AlertDialog } from '../ui/alert-dialog';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import {
  Select, SelectTrigger, SelectValue, SelectContent, SelectItem,
} from '../ui/select';
import { Card, Btn, Pill, Seg } from './ui';
import { SkeletonForm } from '@/components/ui/skeleton';
import { ErrorState } from '@/components/ui/error-state';
import { cn } from '../../lib/cn';
import { fieldAria } from '../../lib/form';
import ArchivesPanel from './ArchivesPanel';
import BackupPanel from './BackupPanel';
import StemCacheUsageCard from './StemCacheUsageCard';
import { STEM_CACHE_CONFIRM, StemCacheField, stemCacheWrite } from './settings/StemCacheField';
import StemCacheCleanupPanel from './StemCacheCleanupPanel';
import OrphanStemsPanel from './OrphanStemsPanel';
import DbMaintenancePanel from './DbMaintenancePanel';
import {
  SETTINGS_AAC_BITRATES,
  SETTINGS_MP3_BITRATES,
  SETTINGS_OPUS_BITRATES,
} from '@/lib/schemas.generated';
import { AlertTriangle, ChevronDown } from 'lucide-react';
import {
  SectionHeader, SaveBar, SettingsFieldError, NowBanner,
  type FormState, type FormUpdater, type SettingsData, type SaveSettings,
  type LoudnessSource, type TransitionEffect,
} from './settings/shared';
import { useHosted } from './HostedContext';
import {
  SECTIONS, SECTION_GROUPS, RESTART_PATHS, STEM_FORM_KEYS, sectionById, type SectionId,
} from './settings/registry';
import { Advanced, SectionChromeProvider } from './settings/section-chrome';
import { SettingsSearch, type SettingsJump } from './settings/SettingsSearch';
import { deepLinkJump, type SettingsQuery } from './settings/settings-link';
import { TtsSection } from './settings/TtsSection';
import { DjBehaviourSection } from './settings/DjBehaviourSection';
import { LlmSection } from './settings/LlmSection';
import { SearchSection } from './settings/SearchSection';
import { LibrarySection } from './settings/LibrarySection';
import { StationSection } from './settings/StationSection';
import { ThemeSection } from './settings/ThemeSection';
import { ListenersSection } from './settings/ListenersSection';
import { MusicSourceSection } from './settings/MusicSourceSection';
import { MusicSelectionSection } from './settings/MusicSelectionSection';
import {
  useLlmSwapMutation,
  useSettingsMutation,
  useSettingsQuery,
  useStemUsageQuery,
} from './settings/queries';
import { fmtGb, pickTimeOvershoot, stemBudgetImpact } from './settings/stem-budget';
import { needsStemGridOptIn, optInToStemGrids } from './settings/stem-grid-opt-in';
import {
  cloudSaveSnapshot, cloudSaveReadReady, rebaselineSavedPatch, reconcileSavedCloud,
  adoptServerPaths, committedReadReady, LLM_SWAP_FORM_KEYS,
  type PendingCloudSave, type PendingCommittedRead,
} from './settings/form-reconciliation';

// Operator copy for the shared transition vocabulary. The drift test keeps
// these labels in the schema's order and ensures every gesture has a hint.
const TRANSITION_EFFECT_FIELDS = [
  {
    id: 'sweep',
    label: 'Sweep',
    hint: 'The outgoing track sinks under a closing filter while the next one rises clean — the dramatic gear-change across a clashing pair.',
  },
  {
    id: 'washout',
    label: 'Washout',
    hint: 'A track dissolves into a tempo-synced echo tail as it ends. Also what makes an over-length track cut by the length cap sound intentional, so switching it off leaves those cuts as plain crossfades.',
  },
  {
    id: 'blend',
    label: 'Blend',
    hint: 'A spectral handover between two tempo- and key-locked tracks, so the pair reads as one continuous piece.',
  },
  {
    id: 'dissolve',
    label: 'Dissolve',
    hint: 'The outgoing track melts into a beatless reverb wash under the incoming one — the smooth way to hide a jump. The most expensive gesture in the kit: it runs on Liquidsoap\u2019s single streaming thread, so switch it off first if the mixer reports catch-up warnings on a slow host.',
  },
  {
    id: 'chop',
    label: 'Chop',
    hint: 'The outgoing track is cut on its own beat, stabs thinning as the next rises through the gaps — the percussive way to lift the energy.',
  },
  {
    id: 'loop',
    label: 'Exit loop',
    hint: 'A track\u2019s final bar repeats under whatever follows before it cuts away. Needs the track\u2019s measured tempo.',
  },
] as const satisfies readonly { id: TransitionEffect; label: string; hint: string }[];

// The three encoder vocabularies, from the mirror rather than re-typed. radio.liq
// has a literal `%mp3(bitrate=…)` branch per value, so each set is genuinely
// fixed — but "fixed" is why a hand-copied list is dangerous rather than safe:
// it drifts silently the one time a value IS added, offering the operator a
// bitrate the schema then refuses (or hiding one it would have accepted).
const MP3_BITRATES = SETTINGS_MP3_BITRATES;
const OPUS_BITRATES = SETTINGS_OPUS_BITRATES;
const AAC_BITRATES = SETTINGS_AAC_BITRATES;

/**
 * How long a search jump waits for its target card to mount, in animation
 * frames (~1s at 60Hz). Generous on purpose: the cost of waiting is invisible
 * — the scroll simply happens on the frame the card appears — while the cost of
 * giving up early is a jump that silently does nothing.
 */
const JUMP_MAX_FRAMES = 60;

export default function SettingsPanel({ hosted = false }: { hosted?: boolean }) {
  // Hosted: the box agent owns max listeners (no editable field, and no number:
  // the listener and bitrate ceilings are guards for the box's shared port,
  // not published plan limits, so no copy presents them as one). The
  // stream pickers offer only bitrates under the ceiling (the controller drops
  // anything higher on save) and FLAC is off.
  const { maxBitrate } = useHosted();
  const underCeiling = (values: readonly number[]) => (maxBitrate ? values.filter(br => br <= maxBitrate) : values);
  const ceilingHint = maxBitrate ? <> Up to {maxBitrate} kbps, the highest quality available on this station · Managed by SUB/WAVE Cloud.</> : null;
  // Hosted (SUB/WAVE Cloud): the LLM provider page is the agent's, so it goes;
  // the voice page stays for what the operator still owns (see TtsSection).
  const sections = useMemo(
    () => SECTIONS.filter(s => s.id !== 'llm' || !hosted),
    [hosted],
  );
  const { adminFetch, needsAuth, hydrated } = useAdminAuth();
  const settingsQuery = useSettingsQuery<SettingsData>({
    adminFetch,
    enabled: hydrated && !needsAuth,
    refetchInterval: 3_000,
  });
  const data = settingsQuery.data ?? null;
  const err = settingsQuery.error ? errorMessage(settingsQuery.error) : null;
  // The stem cache's stored size, for the budget field's "cache used"
  // line and the lowered-budget warning. The snapshot, never a walk.
  const stemUsageQuery = useStemUsageQuery({ adminFetch, enabled: hydrated && !needsAuth });
  const stemUsageResponse = stemUsageQuery.data;
  const stemUsage = stemUsageResponse?.usage ?? null;
  const [confirmStemBudget, setConfirmStemBudget] = useState(false);
  const [commandBusy, setBusy] = useState(false);
  const [form, setForm] = useState<FormState | null>(null);
  const formBaselineRef = useRef<FormState | null>(null);
  const appliedRevisionRef = useRef(0);
  const pendingFormRevisionRef = useRef<{ revision: number; form: FormState } | null>(null);
  const [pendingCloudSave, setPendingCloudSave] = useState<PendingCloudSave | null>(null);
  // A committed LLM swap whose llm/embedding keys still have to be adopted from
  // a read that reflects it (see the hydration effect).
  const [pendingSwapRead, setPendingSwapRead] = useState<PendingCommittedRead | null>(null);
  const [pendingRestart, setPendingRestart] = useState(false);
  const [confirmStemCache, setConfirmStemCache] = useState(false);
  const [gridOptIn, setGridOptIn] = useState<'style' | 'enable' | 'save' | null>(null);
  const [gridOptedIn, setGridOptedIn] = useState(false);
  const [confirmRestart, setConfirmRestart] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const [activeSection, setActiveSection] = useState<SectionId>('station');
  // Below lg: the section list is a menu that folds into one row. Left open it
  // is taller than the screen, and picking a section changes nothing in sight.
  const [navOpen, setNavOpen] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const lengthModeAria = fieldAria('max-track-length-mode',
    fieldErrors.maxTrackLengthMode ? { message: fieldErrors.maxTrackLengthMode } : undefined);
  // Portal target for the one sticky save bar. Null while nothing is unsaved,
  // which is what makes every section's SaveBar render nothing when clean.
  const [saveSlot, setSaveSlot] = useState<HTMLElement | null>(null);
  // Dirtiness reported by a section whose state does not ride FormState.
  const [localDirty, setLocalDirty] = useState<Record<string, boolean>>({});
  // Advanced disclosure, per section — remembered while the panel is open so
  // flipping away to check another section and back does not re-collapse it.
  const [advOpen, setAdvOpen] = useState<Record<string, boolean>>({});
  const router = useRouter();

  const reportDirty = useCallback((id: string, dirty: boolean) => {
    setLocalDirty(prev => (!!prev[id] === dirty ? prev : { ...prev, [id]: dirty }));
  }, []);

  const refresh = async () => { await settingsQuery.refetch(); };

  const saveMutation = useSettingsMutation<SettingsData>({ adminFetch });
  const swapMutation = useLlmSwapMutation<SettingsData>({ adminFetch });
  const busy = commandBusy || saveMutation.isPending || swapMutation.isPending;

  // Jingles / SFX / Beds now live on /admin/imaging; their old ?section
  // deep-links are forwarded so existing bookmarks survive. Read through
  // useSearchParams, not a one-shot window.location, so client-side navigations
  // land too — NavidromeBanner links here from /admin/settings itself, where
  // only the query changes.
  const searchParams = useSearchParams();
  useEffect(() => {
    const requested = searchParams.get('section');
    if (requested === 'jingles' || requested === 'sfx' || requested === 'beds') {
      router.replace(`/admin/imaging?tab=${requested}`);
      return;
    }
    // Retired tab ids, so an old bookmark or doc link still lands somewhere.
    // `brain` was DJ Brain's own tab; it is a source on LLM provider now. A
    // hosted station has no LLM page, so the link falls through to Station.
    const RENAMED: Record<string, SectionId> = { danger: 'broadcast', likes: 'listeners', scrobble: 'listeners', orphans: 'stems', brain: 'llm' };
    const s = requested && RENAMED[requested] ? RENAMED[requested] : requested;
    if (s && sections.some(x => x.id === s)) setActiveSection(s as SectionId);
  }, [router, searchParams, sections]);

  useEffect(() => {
    if (!data?.values) return;
    const nextForm = settingsForm(data.values);
    const revision = settingsQuery.dataUpdatedAt;
    if (revision && appliedRevisionRef.current !== revision) {
      pendingFormRevisionRef.current = { revision, form: nextForm };
    }
    const pending = pendingFormRevisionRef.current;
    if (!pending) return;
    let displayed = form;
    if (displayed && formBaselineRef.current && pendingCloudSave
      && cloudSaveReadReady(pendingCloudSave, revision)) {
      const reconciled = reconcileSavedCloud(
        formBaselineRef.current, displayed, pendingCloudSave.snapshot, nextForm.tts.cloud,
      );
      displayed = reconciled.form;
      formBaselineRef.current = reconciled.baseline;
      setPendingCloudSave(null);
    }
    // The swap wrote llm/embedding on the server. Adopt them now even when
    // another section's unsaved edit is holding this revision back: left
    // stale, the LLM page would show the pre-swap legs and the next save of
    // either section would post them straight back over the swap.
    if (displayed && formBaselineRef.current && pendingSwapRead
      && committedReadReady(pendingSwapRead, revision)) {
      const adopted = adoptServerPaths(formBaselineRef.current, displayed, nextForm, LLM_SWAP_FORM_KEYS);
      displayed = adopted.form;
      formBaselineRef.current = adopted.baseline;
      setPendingSwapRead(null);
    }
    const baseline = formBaselineRef.current;
    const clean = !displayed || !baseline || sameForm(displayed, baseline);
    if (!clean) {
      if (displayed !== form) setForm(displayed);
      return;
    }
    // Compare against the rendered form: reconciliation may have restored
    // omitted fields only in `displayed`, even when the GET was unchanged.
    if (!form || !sameForm(form, pending.form)) setForm(pending.form);
    formBaselineRef.current = pending.form;
    appliedRevisionRef.current = pending.revision;
    pendingFormRevisionRef.current = null;
  }, [data, form, settingsQuery.dataUpdatedAt, pendingCloudSave, pendingSwapRead]);

  const saveSettings: SaveSettings = async (patch) => {
    const submitted = form;
    const cloudSnapshot = submitted ? cloudSaveSnapshot(submitted, patch) : null;
    try {
      const j = await saveMutation.mutateAsync(patch);
      // The refetch may resolve while this local form is still dirty against
      // its old baseline. Mark only submitted fields clean: an edit in another
      // settings section must continue to hold the queued revision back.
      if (submitted) {
        const baseline = formBaselineRef.current;
        formBaselineRef.current = baseline
          ? rebaselineSavedPatch(baseline, submitted, patch)
          : submitted;
      }
      if (cloudSnapshot) {
        // Wake hydration even if the authoritative GET rendered before this
        // continuation. After a failed GET, wait for a later successful poll.
        setPendingCloudSave({
          snapshot: cloudSnapshot, refreshedAt: j.refreshedAt, refreshAfter: Date.now(),
        });
      }
      setFieldErrors((prev) => mergePatchErrors(prev, patch, undefined));
      if (j.requiresRestart) setPendingRestart(true);
      if (j.refreshError) notify.err(`saved, but refresh failed: ${j.refreshError}`);
      else notify.ok(j.requiresRestart ? 'saved, restart the mixer to apply' : 'saved');
      return true;
    } catch (e) {
      const body = e instanceof AdminResponseError
        ? e.body as { fieldErrors?: Record<string, string> }
        : undefined;
      setFieldErrors((prev) => mergePatchErrors(prev, patch, body?.fieldErrors));
      notify.err(errorMessage(e));
      return false;
    }
  };

  /**
   * "Swap with primary". The controller builds and saves the swap, so there is
   * no submitted patch to re-baseline: the swapped keys are adopted from the
   * authoritative read instead (pendingSwapRead, applied in the hydration
   * effect, or by a later poll if that read failed).
   */
  const swapLlmLegs = async (): Promise<boolean> => {
    try {
      const j = await swapMutation.mutateAsync();
      setPendingSwapRead({ refreshedAt: j.refreshedAt, refreshAfter: Date.now() });
      if (j.requiresRestart) setPendingRestart(true);
      if (j.refreshError) notify.err(`swapped, but refresh failed: ${j.refreshError}`);
      else notify.ok('swapped: the backup is now the primary');
      if (j.keyNotPinned) {
        notify.err('swapped, but the Library tagger could not keep the primary’s API key (too long to store): if embeddings stop working, set an embedding key in Library tagger');
      }
      return true;
    } catch (e) {
      notify.err(`swap failed: ${errorMessage(e)}`);
      return false;
    }
  };

  const restartMixer = async () => {
    setBusy(true);
    try {
      const r = await adminResponse(adminFetch, '/restart-mixer', { method: 'POST' });
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) throw new Error(j.error || `failed (${r.status})`);
      setPendingRestart(false);
      notify.ok('mixer restarting, give it a few seconds');
    } catch (e) {
      notify.err(errorMessage(e));
    } finally { setBusy(false); }
  };

  const stopStream = async () => {
    setBusy(true);
    try {
      const r = await adminResponse(adminFetch, '/stream-stop', { method: 'POST' });
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) throw new Error(j.error || `failed (${r.status})`);
      notify.ok('stream stopped, station is off air');
      await refresh();
    } catch (e) {
      notify.err(errorMessage(e));
    } finally { setBusy(false); }
  };

  const startStream = async () => {
    setBusy(true);
    try {
      const r = await adminResponse(adminFetch, '/stream-start', { method: 'POST' });
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) throw new Error(j.error || `failed (${r.status})`);
      notify.ok('stream started, station is on air');
      await refresh();
    } catch (e) {
      notify.err(errorMessage(e));
    } finally { setBusy(false); }
  };

  /**
   * Post a whole-block patch — unless a number box in it was left blank, in
   * which case name the box and save nothing. See `save-payload.ts`.
   */
  const saveBlock = ({ patch, fieldErrors }: ReturnType<typeof dangerSavePayload> | ReturnType<typeof archivesSavePayload> | ReturnType<typeof stemsSavePayload>) => {
    const blanks = Object.keys(fieldErrors);
    if (blanks.length > 0) {
      setFieldErrors(prev => mergePatchErrors(prev, patch, fieldErrors));
      notify.err(blanks.length === 1
        ? 'a number field is empty — fill it in before saving'
        : `${blanks.length} number fields are empty — fill them in before saving`);
      return;
    }
    saveSettings(patch);
  };

  /**
   * Archives and Broadcast & mixer used to carry a Save button per card — one for
   * the bitrate, one for the retention window, one for each stream mount. Each
   * now folds into the section's one save.
   *
   * Posting the whole block is safe rather than noisy: `settings.update()`
   * change-gates every field in these two blocks against the CURRENT value
   * before deciding it changed, so an untouched field posted alongside an
   * edited one neither writes nor flags a restart. What it is NOT safe against
   * is a blank number box, which is why both go through `saveBlock`.
   */
  const saveArchives = () => {
    if (form) saveBlock(archivesSavePayload(form));
  };

  const saveBroadcast = () => {
    if (form) saveBlock(dangerSavePayload(form));
  };
  const saveStems = () => {
    if (form) saveBlock(stemsSavePayload(form));
  };
  const hasWholeTrackGrids = gridOptedIn || data?.values?.audio?.wholeTrackBeatGrids === true;
  const confirmStemGridOptIn = async () => {
    const intent = gridOptIn;
    setBusy(true);
    try {
      await optInToStemGrids(adminFetch);
      setGridOptedIn(true);
      await refresh();
      if (intent === 'style' || intent === 'enable') {
        setForm(f => f ? {
          ...f,
          transitions: { ...f.transitions, stemsStyle: 'new-style', ...(intent === 'enable' ? { stemsEnabled: true } : {}) },
        } : f);
      }
      notify.ok('Whole-track Beat This grids enabled');
      if (intent === 'save') {
        if (stemBudgetCut) setConfirmStemBudget(true);
        else saveStems();
      }
    } catch (e) {
      notify.err(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  // The budget's save path: a budget lowered under what the cache holds
  // makes the next hourly sweep delete the difference, so that save asks
  // first. An unchanged budget (even one already under the cache) and a
  // raised one save straight through.
  const stemBudgetCut = form
    && form.transitions.stemsEnabled
    && formBaselineRef.current
    && Number(form.transitions.stemCacheGb) < Number(formBaselineRef.current.transitions.stemCacheGb)
    ? stemBudgetImpact(stemUsage, Number(form.transitions.stemCacheGb))
    : null;
  const saveStemsGuarded = () => {
    if (form?.transitions.stemsEnabled && needsStemGridOptIn(form.transitions.stemsStyle, hasWholeTrackGrids)) {
      setGridOptIn('save');
      return;
    }
    if (stemBudgetCut) setConfirmStemBudget(true);
    else saveStems();
  };

  const activeSpec = sectionById(activeSection);
  const baseline = formBaselineRef.current;
  const changedPaths = dirtyPaths(form, baseline, activeSpec?.formKeys ?? []);
  const changedCount = changedPaths.reduce(
    (n, path) => n + countLeafDiffs(atPath(form, path), atPath(baseline, path)),
    0,
  );
  // A section can be dirty in either currency: form paths the panel diffs, or a
  // section-local edit it cannot see (Navidrome creds, which live in
  // setup-config.json rather than settings.json).
  const hasLocalDirty = Object.values(localDirty).some(Boolean);
  const sectionDirty = changedCount > 0 || hasLocalDirty;
  // Warn BEFORE the save, from the mirrored path list. The controller stays the
  // authority afterwards — its `requiresRestart` is what raises the persistent
  // banner above.
  const restartWarn = RESTART_PATHS.some(path =>
    (activeSpec?.formKeys ?? []).some(key => path === key || path.startsWith(`${key}.`))
    && !samePath(form, baseline, path));

  const dirtyLabel = changedCount > 0
    ? `${changedCount} unsaved change${changedCount === 1 ? '' : 's'} in ${activeSpec?.label.toLowerCase() ?? 'this section'}`
    : `unsaved changes in ${activeSpec?.label.toLowerCase() ?? 'this section'}`;

  /** Roll this section's fields back to the last saved baseline, nothing else. */
  const discardSection = () => {
    if (!form || !baseline || !activeSpec) return;
    setForm(restorePaths(form, baseline, activeSpec.formKeys));
    // The errors belonged to values that no longer exist — same ownership rule
    // the save path uses, so an unrelated section's message survives.
    setFieldErrors(prev => {
      const out: Record<string, string> = {};
      for (const [path, message] of Object.entries(prev)) {
        if (!ownsErrorPath(activeSpec.formKeys, path)) out[path] = message;
      }
      return out;
    });
  };

  /** Search result → switch section, open Advanced if needed, scroll and flash. */
  const jumpTo = useCallback(({ section, anchor, advanced }: SettingsJump) => {
    if (!sections.some(s => s.id === section)) return;
    setActiveSection(section);
    if (advanced) setAdvOpen(prev => ({ ...prev, [section]: true }));
    // The section swap and the disclosure both have to commit before the target
    // card exists to scroll to. A fixed delay is a bet against render time that
    // a 1200-control section can lose, and a lost jump looks exactly like a
    // broken search result — no scroll, no flash, no error. So watch for the
    // card across frames instead, and give up only after JUMP_MAX_FRAMES.
    let frames = 0;
    const settle = () => {
      const el = document.querySelector(`[data-card="${anchor}"]`);
      if (!(el instanceof HTMLElement)) {
        if (frames++ < JUMP_MAX_FRAMES) window.requestAnimationFrame(settle);
        return;
      }
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.setAttribute('data-flash', '');
      window.setTimeout(() => el.removeAttribute('data-flash'), 2600);
    };
    window.requestAnimationFrame(settle);
  }, [sections]);

  // `?section=…&card=…` deep-links to one card (settings-link.ts), opening the
  // section's Advanced disclosure when the card sits behind it: once the cards
  // exist, then drops `card` from the address so the next click on the link is
  // a new URL and nothing later can jump again (deepLinkJump has why).
  // history.replaceState, not router.replace: Next syncs useSearchParams from
  // it without a server round trip on this force-dynamic page.
  const jumpedForRef = useRef<SettingsQuery | null>(null);
  const cardsReady = !!data && !!form;
  useEffect(() => {
    const step = deepLinkJump(searchParams, cardsReady, id => sections.some(s => s.id === id), jumpedForRef.current);
    if (!step) return;
    jumpedForRef.current = searchParams;
    jumpTo(step.jump);
    window.history.replaceState(null, '', `${window.location.pathname}${step.search}${window.location.hash}`);
  }, [searchParams, sections, jumpTo, cardsReady]);

  const chrome = useMemo(() => ({
    saveSlot,
    reportDirty,
    advOpen: !!advOpen[activeSection],
    setAdvOpen: (open: boolean) =>
      setAdvOpen(prev => ({ ...prev, [activeSection]: open })),
  }), [saveSlot, reportDirty, advOpen, activeSection]);

  const ActiveIcon = activeSpec?.icon;
  const anyDirty = hasLocalDirty || sections.some(s => dirtyPaths(form, baseline, s.formKeys).length > 0);

  return (
    <div className="grid min-w-0 grid-cols-1 items-start gap-6 lg:grid-cols-[240px_minmax(0,1fr)]">
      <aside className="grid min-w-0 gap-3.5 lg:sticky lg:top-6">
        <button
          type="button"
          aria-expanded={navOpen}
          aria-controls="settings-sections"
          onClick={() => setNavOpen(o => !o)}
          className="flex cursor-pointer items-center gap-2.5 border border-ink bg-ink px-3 py-2.5 text-left font-[inherit] text-bg lg:hidden"
        >
          {ActiveIcon && <ActiveIcon className="size-4 shrink-0 opacity-80" strokeWidth={2} aria-hidden />}
          <span className="grid min-w-0 flex-1 gap-1">
            <span className="text-[11px] font-bold tracking-[0.2em] uppercase">{activeSpec?.label}</span>
            <span className="text-[9px] tracking-[0.18em] uppercase opacity-70">
              {navOpen ? 'pick a section' : 'change section'}
            </span>
          </span>
          {anyDirty && (
            <span className="size-1.5 shrink-0 bg-vermilion" title="unsaved changes" aria-label="unsaved changes" />
          )}
          <ChevronDown
            className={cn('size-4 shrink-0 transition-transform', navOpen && 'rotate-180')}
            strokeWidth={2}
            aria-hidden
          />
        </button>
        <div id="settings-sections" className={cn('grid gap-3.5', !navOpen && 'max-lg:hidden')}>
        {SECTION_GROUPS.map(group => (
          <div key={group} className="grid grid-cols-2 gap-1 lg:grid-cols-1">
            <span className="caption col-span-full pb-1">{group}</span>
            {sections.filter(s => s.group === group).map(s => {
              const isActive = activeSection === s.id;
              const Icon = s.icon;
              // A section not on screen can only be dirty in form paths — its
              // own component is unmounted, so a section-local edit (music)
              // shows a dot on the active section alone. That is accurate
              // rather than approximate: leaving those sections discards them.
              const dirty = dirtyPaths(form, baseline, s.formKeys).length > 0
                || (isActive && hasLocalDirty);
              return (
                <button
                  key={s.id}
                  onClick={() => { setActiveSection(s.id); setNavOpen(false); }}
                  aria-current={isActive ? 'page' : undefined}
                  className={cn(
                    'flex cursor-pointer items-center gap-2.5 border border-ink px-3 py-2.5 text-left font-[inherit] transition-colors',
                    isActive ? 'bg-ink text-bg' : 'bg-[var(--ink-soft)] text-ink hover:bg-ink/10',
                  )}
                >
                  <Icon className="size-4 shrink-0 opacity-80" strokeWidth={2} aria-hidden />
                  <span className="grid min-w-0 flex-1 gap-1">
                    <span className="text-[11px] font-bold tracking-[0.12em] uppercase lg:tracking-[0.2em]">
                      {s.label}
                    </span>
                    <span className="hidden text-[9px] tracking-[0.18em] uppercase opacity-70 lg:block">
                      {s.hint}
                    </span>
                  </span>
                  {dirty && (
                    <span
                      className="size-1.5 shrink-0 bg-vermilion"
                      title="unsaved changes"
                      aria-label="unsaved changes"
                    />
                  )}
                </button>
              );
            })}
          </div>
        ))}
        </div>
      </aside>

      <div className="grid min-w-0 grid-cols-1 gap-4">
        <SettingsSearch onJump={jumpTo} sections={sections} />
        {err && <ErrorState error={err} onRetry={refresh} />}
        {pendingRestart && (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-x-3 gap-y-2 border border-vermilion bg-vermilion/10 px-4 py-3 text-[12px] text-ink"
          >
            <AlertTriangle className="size-4 shrink-0 text-vermilion" strokeWidth={2} aria-hidden />
            <span className="min-w-0 flex-1">
              <strong className="tracking-[0.08em] uppercase">Saved — not yet on air.</strong>{' '}
              The live stream is still running the previous mixer settings (bitrate, format,
              crossfade, jingle frequency, live mic). Restart the mixer to apply what you saved.
            </span>
            <Btn
              sm
              tone="danger"
              className="ml-auto"
              onClick={() => setConfirmRestart(true)}
              disabled={busy || !data}
            >
              Restart mixer to apply
            </Btn>
          </div>
        )}
        {!data && !err && <SkeletonForm fields={5} />}

        {sectionDirty && (
          <div className="sticky top-[calc(env(safe-area-inset-top)_+_57px)] z-30 grid gap-2.5 border border-vermilion bg-bg p-3 shadow-drawer sm:top-[3.25rem]">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <span className="size-2 shrink-0 bg-vermilion" aria-hidden />
              <span className="text-[11px] font-bold tracking-[0.2em] uppercase">
                {dirtyLabel}
              </span>
              {restartWarn && (
                <Pill tone="accent" dot>needs a mixer restart</Pill>
              )}
              {changedCount > 0 && (
                <Btn sm className="ml-auto" onClick={discardSection} disabled={busy}>
                  Discard
                </Btn>
              )}
            </div>
            <div ref={setSaveSlot} className="grid gap-2.5" />
          </div>
        )}

        <SectionChromeProvider value={chrome}>
        {data && form && (() => {
          const updateForm: FormUpdater = (updater) =>
            setForm(prev => (prev ? updater(prev) : prev));
          return (
          <>
            {activeSection === 'selection' && (
              <MusicSelectionSection
                data={data} form={form} setForm={updateForm} busy={busy}
                saveSettings={saveSettings} fieldErrors={fieldErrors}
              />
            )}
            {activeSection === 'tts' && data.tts && (
              <TtsSection
                data={data} form={form} setForm={updateForm} busy={busy}
                saveSettings={saveSettings} fieldErrors={fieldErrors} adminFetch={adminFetch} refresh={refresh}
                hosted={hosted}
              />
            )}
            {activeSection === 'behaviour' && (
              <DjBehaviourSection
                data={data} form={form} setForm={updateForm} busy={busy}
                saveSettings={saveSettings} fieldErrors={fieldErrors}
              />
            )}
            {!hosted && activeSection === 'llm' && data.llm && (
              <LlmSection
                data={data} form={form} setForm={updateForm} busy={busy}
                saveSettings={saveSettings} fieldErrors={fieldErrors} adminFetch={adminFetch} refresh={refresh}
                unsavedChanges={unsavedAnywhere(form, baseline, hasLocalDirty)} swapLegs={swapLlmLegs}
              />
            )}
            {activeSection === 'search' && (
              <SearchSection
                data={data} form={form} setForm={updateForm} busy={busy}
                saveSettings={saveSettings} fieldErrors={fieldErrors} adminFetch={adminFetch}
              />
            )}
            {activeSection === 'library' && (
              <LibrarySection
                data={data} form={form} setForm={updateForm} busy={busy}
                saveSettings={saveSettings} fieldErrors={fieldErrors} adminFetch={adminFetch} refresh={refresh}
              />
            )}
            {activeSection === 'station' && (
              <StationSection
                data={data} form={form} setForm={updateForm} busy={busy}
                saveSettings={saveSettings} fieldErrors={fieldErrors}
              />
            )}
            {activeSection === 'music' && (
              <MusicSourceSection adminFetch={adminFetch} enabled={hydrated && !needsAuth} />
            )}
            {activeSection === 'theme' && (
              <ThemeSection
                data={data} busy={busy} saveSettings={saveSettings} fieldErrors={fieldErrors}
                adminFetch={adminFetch}
              />
            )}
            {activeSection === 'listeners' && (
              <ListenersSection
                data={data} form={form} setForm={updateForm} busy={busy}
                saveSettings={saveSettings} fieldErrors={fieldErrors} adminFetch={adminFetch} refresh={refresh}
              />
            )}
          </>
          );
        })()}
        {activeSection === 'archives' && (
          <>
            <ArchivesPanel />
            {form && (
              <Card title="Hourly archive" sub="state/archive/%Y-%m-%d/%H-00.mp3">
                <div className="grid gap-3">
                  <div className="field">
                    <div className="flex items-center gap-2">
                      <Label>Record the broadcast to disk</Label>
                      <Pill tone="ink">restart required</Pill>
                    </div>
                    <div className="flex items-center gap-2">
                      <Seg
                        options={[
                          { id: 'on', label: 'On' },
                          { id: 'off', label: 'Off' },
                        ]}
                        value={form.archive.enabled ? 'on' : 'off'}
                        onChange={id =>
                          setForm(f =>
                            f ? { ...f, archive: { ...f.archive, enabled: id === 'on' } } : f,
                          )
                        }
                      />
                    </div>
                    <SettingsFieldError path="archive.enabled" errors={fieldErrors} />
                    <div className="field-hint">
                      The archive runs a second MP3 encoder all day, the largest constant CPU cost in the
                      broadcast container. Turn it off if you don&apos;t replay the hourly tapes.
                    </div>
                  </div>

                  <div className="field">
                    <div className="flex items-center gap-2">
                      <Label>Archive bitrate</Label>
                      <Pill tone="ink">restart required</Pill>
                    </div>
                    <div className="flex items-center gap-2">
                      <Select
                        value={form.archive.bitrate}
                        onValueChange={v =>
                          setForm(f => (f ? { ...f, archive: { ...f.archive, bitrate: v } } : f))
                        }
                      >
                        <SelectTrigger className="w-32" disabled={!form.archive.enabled} aria-label="Archive bitrate">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {MP3_BITRATES.map(br => (
                            <SelectItem key={br} value={String(br)}>
                              {br} kbps
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="field-hint">
                      Lower bitrate = smaller archives, less encoder CPU
                      (current: {data?.values?.archive?.bitrate ?? '—'} kbps). 128 kbps is the
                      original default.
                    </div>
                  </div>

                  <div className="field">
                    <Label>Keep recordings for</Label>
                    <div className="flex items-center gap-2">
                      <Input
                        className="mono-num w-28"
                        aria-label="Keep recordings for (days)"
                        type="number"
                        min={0}
                        max={3650}
                        step={1}
                        value={form.archive.retentionDays}
                        onChange={(e: ChangeEvent<HTMLInputElement>) =>
                          setForm(f =>
                            f
                              ? { ...f, archive: { ...f.archive, retentionDays: e.target.value } }
                              : f,
                          )
                        }
                      />
                      <span className="text-[12px] text-muted">days</span>
                    </div>
                    <div className="field-hint">
                      Days of recordings to keep; 0 keeps them forever. The hourly cleanup deletes whole days
                      past the window. At 128 kbps the archive grows about 1.4 GB a day. Applies live.
                    </div>
                  </div>
                </div>
              </Card>
            )}
            <SaveBar
              note="Turning the archive on or off, and changing its bitrate, need a mixer restart. The retention window applies live."
              busy={busy}
              onSave={saveArchives}
              saveLabel="Save archives"
              errors={fieldErrors}
              ownedKeys={['archive']}
            />
          </>
        )}
        {activeSection === 'backup' && (
          <>
            <BackupPanel />
            <DbMaintenancePanel />
          </>
        )}
        {activeSection === 'stems' && (
          <>
            <SectionHeader
              eyebrow="stems"
              title="Choose how the station uses stems."
              sub="New Style Stems processes the audio it needs when a track is picked. It works with the cache off, so there’s no need to store a large stem library."
              metrics={[
                { n: form?.transitions.stemsEnabled ? (form.transitions.stemsStyle === 'new-style' ? 'new style' : 'legacy') : 'off', l: 'stems', accent: form?.transitions.stemsEnabled === true },
              ]}
            />

            {form && (
              <Card title="Stems" sub="The first switch controls the feature; the second chooses its behavior.">
                <div className="grid gap-3">
                  <div className="field">
                    <Label>Stems</Label>
                    <div className="flex items-center gap-2">
                      <Seg
                        options={[{ id: 'on', label: 'On' }, { id: 'off', label: 'Off' }]}
                        value={form.transitions.stemsEnabled ? 'on' : 'off'}
                        onChange={id => {
                          if (id === 'on' && needsStemGridOptIn(form.transitions.stemsStyle, hasWholeTrackGrids)) {
                            setGridOptIn('enable');
                            return;
                          }
                          setForm(f => f ? {
                            ...f,
                            transitions: { ...f.transitions, stemsEnabled: id === 'on' },
                          } : f);
                        }}
                      />
                    </div>
                    <div className="field-hint">
                      Off disables stem preparation and stem transitions while keeping your selected mode and settings.
                      Applies live.
                    </div>
                  </div>

                  <div className="field">
                    <Label>Legacy / New Style</Label>
                    <div className="flex items-center gap-2">
                      <Seg
                        options={[{ id: 'legacy', label: 'Legacy' }, { id: 'new-style', label: 'New Style' }]}
                        value={form.transitions.stemsStyle}
                        onChange={id => {
                          if (id === 'new-style' && needsStemGridOptIn(id, hasWholeTrackGrids)) {
                            setGridOptIn('style');
                            return;
                          }
                          setForm(f => f ? {
                            ...f,
                            transitions: { ...f.transitions, stemsStyle: id as 'legacy' | 'new-style' },
                          } : f);
                        }}
                      />
                    </div>
                    <div className="field-hint">Legacy keeps the upstream options below. New Style uses shared Beat This grids for Stem Blend and Stem Beats.</div>
                  </div>

                  <div className="field">
                    <Label>Pair-aware transitions</Label>
                    <div className="flex items-center gap-2">
                      <Seg
                        options={[
                          { id: 'on', label: 'On' },
                          { id: 'off', label: 'Off' },
                        ]}
                        value={form.transitions.pairDrain ? 'on' : 'off'}
                        onChange={id =>
                          setForm(f =>
                            f ? { ...f, transitions: { ...f.transitions, pairDrain: id === 'on' } } : f,
                          )
                        }
                      />
                    </div>
                    <div className="field-hint">
                      Holds each pick until the next one is known, so a DJ-mode crossfade is sized for the real
                      pair. Off hands each pick over at once. Every stem transition, Legacy or New Style, needs it:
                      with it off they stand down to the normal transition. Applies live.
                    </div>
                  </div>

                  {form.transitions.stemsEnabled && form.transitions.stemsStyle === 'new-style' && (
                    <div className="field">
                      <Label>Stem Blend</Label>
                      <div className="flex items-center gap-2">
                        <Seg
                          options={[{ id: 'on', label: 'On' }, { id: 'off', label: 'Off' }]}
                          value={form.transitions.newStyleStemBlends ? 'on' : 'off'}
                          onChange={id => setForm(f => f ? {
                            ...f,
                            transitions: { ...f.transitions, newStyleStemBlends: id === 'on' },
                          } : f)}
                        />
                      </div>
                      <div className="field-hint">Blends instruments across compatible tracks using shared Beat This grids. When both options are on, Stem Beats gets the first attempt. While this is on, the DJ also leans towards songs close in tempo to the one before.</div>
                    </div>
                  )}

                  {form.transitions.stemsEnabled && form.transitions.stemsStyle === 'new-style'
                    && form.transitions.newStyleStemBlends && (
                    <div className="field">
                      <Label>Match tempo</Label>
                      <div className="flex items-center gap-2">
                        <Seg
                          aria-label="Match tempo"
                          options={[{ id: 'on', label: 'On' }, { id: 'off', label: 'Off' }]}
                          value={form.transitions.newStyleTempoMatch ? 'on' : 'off'}
                          onChange={id => setForm(f => f ? {
                            ...f,
                            transitions: { ...f.transitions, newStyleTempoMatch: id === 'on' },
                          } : f)}
                        />
                      </div>
                      <div className="field-hint">
                        Stretches the end of the outgoing track to the next track&apos;s tempo, so the kicks stay
                        together for the whole Stem Blend. Pairs without a steady beat get the normal transition.
                        Off plays each track at its own tempo. Applies live.
                      </div>
                    </div>
                  )}

                  {form.transitions.stemsEnabled && form.transitions.stemsStyle === 'new-style' && (
                    <div className="field">
                      <Label>Stem Beats</Label>
                      <div className="flex items-center gap-2">
                        <Seg
                          options={[{ id: 'on', label: 'On' }, { id: 'off', label: 'Off' }]}
                          value={form.transitions.newStyleStemBeats ? 'on' : 'off'}
                          onChange={id => setForm(f => f ? {
                            ...f,
                            transitions: { ...f.transitions, newStyleStemBeats: id === 'on' },
                          } : f)}
                        />
                      </div>
                      <div className="field-hint">Uses compatible prepared tracks for beat-matched transitions. Prepare or refresh transition data in Library → Stems.</div>
                    </div>
                  )}

                  {form.transitions.stemsEnabled && (
                    <div className="field">
                      <Label>Pick-time</Label>
                      <Seg
                        aria-label="Pick-time"
                        options={[{ id: 'cpu', label: 'CPU' }, { id: 'gpu', label: 'GPU (CUDA)' }]}
                        value={form.transitions.beatGridPickTimeDevice}
                        onChange={id => setForm(f => f ? {
                          ...f,
                          transitions: { ...f.transitions, beatGridPickTimeDevice: id === 'gpu' ? 'gpu' : 'cpu' },
                        } : f)}
                      />
                      <div className="field-hint">
                        CPU keeps pick-time grid processing and stem extraction off CUDA, even with a GPU analyzer.
                        GPU uses CUDA when available. Allow about 1.3 GiB of free GPU memory for extraction. Quiet-only analysis pauses automatic pick-time processing for either choice.
                      </div>
                      {data?.values?.audio?.analyzeQuietOnly === true && (
                        <div className="field-hint text-destructive" role="status">
                          Quiet-only analysis is on in Library settings. Pick-time processing is paused.
                        </div>
                      )}
                    </div>
                  )}

                  <StemCacheField
                    stemsEnabled={form.transitions.stemsEnabled}
                    transitions={form.transitions}
                    onChange={id => {
                      if (id === 'on') setConfirmStemCache(true);
                      else setForm(f => f ? { ...f, transitions: stemCacheWrite(f.transitions, false) } : f);
                    }}
                  />

                  {form.transitions.stemsEnabled && (
                    <div className="field">
                      <Label>Stem cache budget</Label>
                      <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                        <Input
                          className="mono-num w-28"
                          aria-label="Stem cache budget (GB)"
                          type="number"
                          step={1}
                          min={1}
                          max={1000}
                          value={form.transitions.stemCacheGb}
                          onChange={(e: ChangeEvent<HTMLInputElement>) =>
                            setForm(f =>
                              f
                                ? { ...f, transitions: { ...f.transitions, stemCacheGb: e.target.value } }
                                : f,
                            )
                          }
                        />
                        <span className="text-sm opacity-70">
                          GB &middot; holds ~
                          {/* Track counts use the controller's 25 MB ceiling and the measured 13 MB average. */}
                          {Math.floor(
                            ((Number(form.transitions.stemCacheGb) || 15) * 1024) / 25,
                          ).toLocaleString('en-GB')}
                          &ndash;
                          {Math.floor(
                            ((Number(form.transitions.stemCacheGb) || 15) * 1024) / 13,
                          ).toLocaleString('en-GB')}{' '}
                          tracks
                        </span>
                      </div>
                      {(() => {
                        if (!stemUsage) return null;
                        const impact = stemBudgetImpact(stemUsage, Number(form.transitions.stemCacheGb));
                        const pickTimeOver = pickTimeOvershoot(stemUsageResponse, Number(form.transitions.stemCacheGb));
                        return (
                          <>
                            {pickTimeOver !== null ? (
                              <div className="field-hint" role="status">
                                Pick-time stems has taken the cache{' '}
                                <span className="mono-num">{fmtGb(pickTimeOver)}</span> over this budget,
                                as it may; the next hourly sweep trims it back, lowest stem priority
                                first.
                              </div>
                            ) : impact && (
                              <div className="field-hint text-destructive" role="status">
                                This budget is below what the cache holds: the next hourly sweep
                                deletes about <strong>{fmtGb(impact.deleteBytes)}</strong>, the stems
                                of ~{impact.deleteTracks.toLocaleString('en-GB')} tracks (lowest
                                stem priority first), keeping ~{impact.keepTracks.toLocaleString('en-GB')}.
                              </div>
                            )}
                          </>
                        );
                      })()}
                      <div className="field-hint">
                        Shared disk budget for Legacy and New Style stems (1&ndash;1,000&nbsp;GB). Legacy entries
                        may be removed by the hourly sweep. New Style skips retention when there is no room
                        and continues using temporary windows.
                      </div>
                    </div>
                  )}

                  {form.transitions.stemsEnabled && form.transitions.stemsStyle === 'legacy' && <>
                  <div className="field">
                    <Label>Stem-blend seams</Label>
                    <div className="flex items-center gap-2">
                      <Seg
                        options={[
                          { id: 'on', label: 'On' },
                          { id: 'off', label: 'Off' },
                        ]}
                        value={form.transitions.stemBlends ? 'on' : 'off'}
                        onChange={id =>
                          setForm(f =>
                            f ? { ...f, transitions: { ...f.transitions, stemBlends: id === 'on' } } : f,
                          )
                        }
                      />
                    </div>
                    <div className="field-hint">
                      When two tempo-compatible tracks both have stems, the seam airs as a rendered blend: the
                      outgoing drums carry under the incoming intro until its own beat drops. Any miss falls back
                      to a plain crossfade. Needs pair-aware transitions and the stem cache.
                    </div>
                  </div>

                  <div className="field">
                    <Label>Separate stems when a track is picked</Label>
                    <div className="flex items-center gap-2">
                      <Seg
                        options={[
                          { id: 'on', label: 'On' },
                          { id: 'off', label: 'Off' },
                        ]}
                        value={form.transitions.pickTimeStems ? 'on' : 'off'}
                        onChange={id =>
                          setForm(f =>
                            f ? { ...f, transitions: { ...f.transitions, pickTimeStems: id === 'on' } } : f,
                          )
                        }
                      />
                    </div>
                    <div className="field-hint">
                      While a picked track waits to air, separates the stems it is missing, so the cache follows
                      what the station plays. A full cache may run slightly over budget until the hourly cleanup.
                      The tail is usually ready for the seam out of the track; the head pays off the next time it
                      is picked. This runs Demucs on air, one track at a time, and keeps the model loaded, so a GPU
                      keeps its memory in use. Not recommended below about 4 CPU cores: watch for dropouts. Needs
                      stem-blend seams and the stem cache, and only works on tracks already analysed.
                    </div>
                  </div>
                  </>}
                </div>
              </Card>
            )}

            <StemCacheUsageCard response={stemUsageResponse} loading={stemUsageQuery.isLoading} unavailable={stemUsageQuery.isError} />
            {baseline && <StemCacheCleanupPanel
              key={baseline.transitions.stemsStyle}
              style={baseline.transitions.stemsStyle === 'legacy' ? 'new-style' : 'legacy'}
            />}
            {baseline?.transitions.stemsEnabled && baseline.transitions.stemsStyle === 'new-style' && <OrphanStemsPanel />}
            <SaveBar
              note="Mode and stem settings apply to future picks and preparation."
              busy={busy}
              onSave={saveStemsGuarded}
              saveLabel="Save stems"
              errors={fieldErrors}
              ownedKeys={STEM_FORM_KEYS}
            />
          </>
        )}
        {activeSection === 'broadcast' && (
          <>
            <SectionHeader
              eyebrow="broadcast & mixer"
              title="How the station sounds on every stream."
              sub="Crossfade, ducking, transitions, levelling and the stream mounts. The mixer reads most of these at startup, so the save bar warns when a change needs a restart."
              metrics={[
                {
                  n: data?.streamOnAir == null ? '—' : data.streamOnAir ? 'on air' : 'off air',
                  l: 'broadcast',
                  accent: data?.streamOnAir === true,
                },
                { n: `${data?.values?.crossfadeDuration ?? '—'}s`, l: 'crossfade' },
              ]}
            />

            <Card title="Broadcast" sub={data?.streamOnAir === false ? 'currently off air' : 'currently on air'}>
              <div className="grid gap-2">
                {data?.streamOnAir === false ? (
                  <Btn sm tone="accent" onClick={startStream} disabled={busy || !data}>
                    Start stream
                  </Btn>
                ) : (
                  <Btn sm tone="danger" onClick={() => setConfirmStop(true)} disabled={busy || !data || data?.streamOnAir == null}>
                    Stop stream
                  </Btn>
                )}
                <div className="field-hint">
                  Takes the station off air by disconnecting the Icecast mount. A mixer restart brings it back on air.
                </div>
              </div>
            </Card>

            {form && (
              <Card title="Idle pause" sub="silence the programme when nobody is listening">
                <div className="field">
                  <Label>Pause when the room is empty</Label>
                  <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                    <Seg
                      options={[
                        { id: 'on', label: 'On' },
                        { id: 'off', label: 'Off' },
                      ]}
                      value={form.stream.idleWhenEmpty ? 'on' : 'off'}
                      onChange={id =>
                        setForm(f =>
                          f ? { ...f, stream: { ...f.stream, idleWhenEmpty: id === 'on' } } : f,
                        )
                      }
                    />
                    <span className="text-[12px] text-muted">after</span>
                    <Input
                      className="mono-num w-24"
                      aria-label="Pause after (minutes)"
                      type="number"
                      step={1}
                      min={1}
                      max={1440}
                      value={form.stream.idleAfterMinutes}
                      onChange={(e: ChangeEvent<HTMLInputElement>) =>
                        setForm(f =>
                          f
                            ? { ...f, stream: { ...f.stream, idleAfterMinutes: e.target.value } }
                            : f,
                        )
                      }
                    />
                    <span className="text-[12px] text-muted">min</span>
                  </div>
                  <div className="field-hint">
                    After this long with nobody listening, the programme pauses mid-track and the DJ goes
                    quiet: no Navidrome pulls, no LLM or TTS work. The mounts stay up, and playback resumes
                    within a few seconds of the first listener. Applies live.
                  </div>
                </div>
              </Card>
            )}

            <Advanced note="crossfade, duck depth, transitions, loudness and the extra stream mounts">
            {form && (
              <Card title="Crossfade" sub="track transition overlap">
                <div className="grid gap-3">
                <div className="field">
                  <div className="flex items-center gap-2">
                    <Label>Crossfade duration</Label>
                    <Pill tone="ink">restart required</Pill>
                  </div>
                  <div className="flex items-center gap-2">
                    <Input
                      className="mono-num w-28"
                      aria-label="Crossfade duration (seconds)"
                      type="number"
                      step={0.5}
                      max={30}
                      value={form.crossfadeDuration}
                      onChange={(e: ChangeEvent<HTMLInputElement>) =>
                        setForm(f => (f ? { ...f, crossfadeDuration: e.target.value } : f))
                      }
                    />
                    <span className="text-[12px] text-muted">sec</span>
                  </div>
                  <SettingsFieldError path="crossfadeDuration" errors={fieldErrors} />
                  <div className="field-hint">
                    Seconds of overlap between tracks (current: {data?.values?.crossfadeDuration}s).
                    Saving flags a pending restart. Apply it with the Mixer card below.
                  </div>
                </div>
                <div className="field">
                  <div className="flex items-center gap-2">
                    <Label>Crossfade curve</Label>
                    <Pill tone="ink">restart required</Pill>
                  </div>
                  <div className="flex items-center gap-2">
                    <Seg
                      options={[
                        { id: 'linear', label: 'Linear' },
                        { id: 'equal-power', label: 'Equal-power' },
                      ]}
                      value={form.transitions.equalPowerCrossfade ? 'equal-power' : 'linear'}
                      onChange={id =>
                        setForm(f =>
                          f ? { ...f, transitions: { ...f.transitions, equalPowerCrossfade: id === 'equal-power' } } : f,
                        )
                      }
                    />
                  </div>
                  <SettingsFieldError path="transitions.equalPowerCrossfade" errors={fieldErrors} />
                  <div className="field-hint">
                    A linear crossfade dips about 3&nbsp;dB in the middle. Equal-power keeps the level steady.
                    Plain song-to-song crossfades only: effects, stem blends, jingles and beds keep their own
                    curves.
                  </div>
                </div>
                <div className="field">
                  <Label>Cut fade endings at their audible end</Label>
                  <div className="flex items-center gap-2">
                    <Seg
                      options={[
                        { id: 'off', label: 'Off' },
                        { id: 'on', label: 'On' },
                      ]}
                      value={form.transitions.fadeAudibleEnd ? 'on' : 'off'}
                      onChange={id =>
                        setForm(f =>
                          f ? { ...f, transitions: { ...f.transitions, fadeAudibleEnd: id === 'on' } } : f,
                        )
                      }
                    />
                  </div>
                  <SettingsFieldError path="transitions.fadeAudibleEnd" errors={fieldErrors} />
                  <div className="field-hint">
                    A fading song keeps playing after you can hear it, so the next track starts over a
                    near-silent tail. On, the fade is cut where it stops being audible and the crossfade spans
                    it up to there. From the next queued track; tracks not yet re-analysed keep today&apos;s cut.
                  </div>
                </div>
                <div className="field">
                  <Label>Audible end (dB under the track&apos;s loudness)</Label>
                  <div className="flex items-center gap-2">
                    <Input
                      className="mono-num w-28"
                      aria-label="Audible end (dB under the track's loudness)"
                      type="number"
                      step={1}
                      min={15}
                      max={35}
                      value={form.transitions.fadeAudibleEndDb}
                      onChange={(e: ChangeEvent<HTMLInputElement>) => {
                        const v = e.currentTarget.value;
                        setForm(f => (f ? { ...f, transitions: { ...f.transitions, fadeAudibleEndDb: v } } : f));
                      }}
                    />
                    <span className="text-[12px] text-muted">dB</span>
                  </div>
                  <SettingsFieldError path="transitions.fadeAudibleEndDb" errors={fieldErrors} />
                  <div className="field-hint">
                    How far below the song&apos;s own loudness its fade counts as gone, 15 to 35 (default 20).
                    Smaller cuts earlier. From the next queued track.
                  </div>
                </div>
                <div className="field">
                  <Label>Read endings from the loudness curve</Label>
                  <div className="flex items-center gap-2">
                    <Seg
                      options={[
                        { id: 'off', label: 'Off' },
                        { id: 'on', label: 'On' },
                      ]}
                      value={form.transitions.tailFromCurve ? 'on' : 'off'}
                      onChange={id =>
                        setForm(f =>
                          f ? { ...f, transitions: { ...f.transitions, tailFromCurve: id === 'on' } } : f,
                        )
                      }
                    />
                  </div>
                  <SettingsFieldError path="transitions.tailFromCurve" errors={fieldErrors} />
                  <div className="field-hint">
                    Reads how a song ends (fade or cold stop, where it winds down, how loud the last seconds
                    are) from the whole-track loudness measurement. With the audible-end cut on, a fade followed
                    by a drone or room noise is also cut where the music stops. From the next queued track;
                    tracks without the measurement keep today&apos;s readings.
                  </div>
                </div>
                </div>
              </Card>
            )}

            {form && (
              <Card title="Duck depth" sub="how far the music drops under the DJ">
                <div className="grid gap-3">
                  <div className="field">
                    <div className="flex items-center gap-2">
                      <Label>DJ over silence</Label>
                      <Pill tone="ink">restart required</Pill>
                    </div>
                    <div className="flex items-center gap-2">
                      <Input
                        className="mono-num w-28"
                        aria-label="Duck depth for solo DJ speech"
                        type="number"
                        step={0.01}
                        min={0}
                        max={1}
                        value={form.ducking.voice}
                        onChange={(e: ChangeEvent<HTMLInputElement>) =>
                          setForm(f => (f ? { ...f, ducking: { ...f.ducking, voice: e.target.value } } : f))
                        }
                      />
                      <span className="text-[12px] text-muted">× music</span>
                    </div>
                    <SettingsFieldError path="ducking.voice" errors={fieldErrors} />
                    <div className="field-hint">
                      The heavy duck: station IDs, the hourly time, weather and request intros (now:
                      {data?.values?.ducking?.voice}). It is the fraction of the music left up, so smaller is
                      deeper: 0.22 is about −13 dB, 1 is no duck, 0 mutes the music. Needs a mixer restart.
                    </div>
                  </div>

                  <div className="field">
                    <div className="flex items-center gap-2">
                      <Label>DJ over a track</Label>
                      <Pill tone="ink">restart required</Pill>
                    </div>
                    <div className="flex items-center gap-2">
                      <Input
                        className="mono-num w-28"
                        aria-label="Duck depth for talk-over links"
                        type="number"
                        step={0.01}
                        min={0}
                        max={1}
                        value={form.ducking.intro}
                        onChange={(e: ChangeEvent<HTMLInputElement>) =>
                          setForm(f => (f ? { ...f, ducking: { ...f.ducking, intro: e.target.value } } : f))
                        }
                      />
                      <span className="text-[12px] text-muted">× music</span>
                    </div>
                    <SettingsFieldError path="ducking.intro" errors={fieldErrors} />
                    <div className="field-hint">
                      The light duck for between-track links, which talk over the song (now:
                      {data?.values?.ducking?.intro}). Keep it above the heavy duck; 0.30 is about −10 dB.
                      Needs a mixer restart.
                    </div>
                  </div>
                </div>
              </Card>
            )}

            {form && (
              <Card title="DJ transition effects" sub="which gestures the DJ may reach for">
                <div className="field-hint">
                  Heard only when the on-air persona is in DJ mode. Switch off the gestures you don&apos;t
                  want. The station still checks every choice against the audio analysis, so on means
                  allowed, not guaranteed. Applies live.
                </div>
                <div className="grid gap-3">
                  {TRANSITION_EFFECT_FIELDS.map(({ id, label, hint }) => {
                    const aria = fieldAria(`transition-effect-${id}`, undefined, { hasDescription: true });
                    return (
                      <div className="field" key={id}>
                        <Label {...aria.labelledByProps}>{label}</Label>
                        <div className="flex items-center gap-2">
                          <Seg
                            {...aria.groupProps}
                            options={[
                              { id: 'on', label: 'On' },
                              { id: 'off', label: 'Off' },
                            ]}
                            value={form.transitions.effects[id] ? 'on' : 'off'}
                            onChange={v =>
                              setForm(f =>
                                f
                                  ? {
                                    ...f,
                                    transitions: {
                                      ...f.transitions,
                                      effects: { ...f.transitions.effects, [id]: v === 'on' },
                                    },
                                  }
                                  : f,
                              )
                            }
                          />
                        </div>
                        <div {...aria.descriptionProps} className="field-hint">{hint}</div>
                      </div>
                    );
                  })}
                </div>
              </Card>
            )}

            {form && (
              <Card title="Max track length" sub={form.maxTrackLengthMode === 'exclude' ? 'exclude known over-length automatic tracks' : 'cut over-length tracks on air'}>
                <div className="field">
                  <Label {...lengthModeAria.labelProps}>Maximum length behavior</Label>
                  <Select value={form.maxTrackLengthMode} onValueChange={v => setForm(f => f ? { ...f, maxTrackLengthMode: v as 'cut' | 'exclude' } : f)}>
                    <SelectTrigger {...lengthModeAria.controlProps}><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="cut">Cut on air (legacy)</SelectItem>
                      <SelectItem value="exclude">Exclude longer automatic tracks</SelectItem>
                    </SelectContent>
                  </Select>
                  <SettingsFieldError path="maxTrackLengthMode" errors={fieldErrors} id={lengthModeAria.errorProps.id} />
                </div>
                <div className="field">
                  <Label>Maximum track length</Label>
                  <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                    <Input
                      className="mono-num w-28"
                      aria-label="Maximum track length (seconds)"
                      type="number"
                      step={1}
                      min={0}
                      max={36000}
                      value={form.maxTrackSeconds}
                      onChange={(e: ChangeEvent<HTMLInputElement>) =>
                        setForm(f => (f ? { ...f, maxTrackSeconds: e.target.value } : f))
                      }
                    />
                    <span className="text-[12px] text-muted">
                      sec · 0 = no limit · min {data?.values?.minTrackSeconds ?? 30}s
                    </span>
                  </div>
                  <SettingsFieldError path="maxTrackSeconds" errors={fieldErrors} />
                  <div className="field-hint">
                    {form.maxTrackLengthMode === 'exclude'
                      ? 'Automatic picks and fallback playlists exclude tracks with known duration above the limit. Tracks exactly at the limit are allowed. Tracks with unknown durations remain eligible and play without this cutoff. A library of only longer tracks can leave no eligible music.'
                      : 'Long tracks remain eligible for automatic picks and fade out at this limit on air.'}
                    {' '}Listener requests and explicit studio choices are exempt. Shows inherit this
                    station behavior and can override the limit (0 means unlimited). Changes apply to
                    future automatic tracks without a restart. Already handed-off playback keeps its
                    previous policy. Silence trimming and show-boundary fades still apply.
                  </div>
                </div>
              </Card>
            )}

            {form && (
              <Card title="Show boundaries" sub="stop a long track spilling into the next show">
                <div className="field">
                  <Label>Fade out at a show change</Label>
                  <div className="flex items-center gap-2">
                    <Seg
                      options={[
                        { id: 'on', label: 'On' },
                        { id: 'off', label: 'Off' },
                      ]}
                      value={form.fadeAtShowEnd ? 'on' : 'off'}
                      onChange={id => setForm(f => (f ? { ...f, fadeAtShowEnd: id === 'on' } : f))}
                    />
                  </div>
                  <SettingsFieldError path="fadeAtShowEnd" errors={fieldErrors} />
                  <div className="field-hint">
                    With long records (ambient, classical, prog) a show&rsquo;s last track can run into the
                    next show, and the incoming host talks over it. On, a track that would run past the boundary
                    fades out there. A short overrun is left alone, a track is never cut to a stub, and listener
                    requests play in full. Each show can override this. Applies on the next pick.
                  </div>
                  {(() => {
                    // The minimum play time plus overrun tolerance prevents boundary
                    // cuts at this cap. Shows can override the station cap.
                    const floor = data?.values?.boundaryFadeMinTrackSeconds ?? 150;
                    const cap = Number(form.maxTrackSeconds);
                    if (form.maxTrackLengthMode !== 'cut' || !form.fadeAtShowEnd || !Number.isFinite(cap) || cap <= 0 || cap > floor) return null;
                    return (
                      <div className="field-hint italic">
                        With <b>Maximum track length</b> at {cap}s, boundary fading cannot apply
                        to tracks using this cap: it requires more than {floor}s of playable
                        music. The cap limits track length, but a track starting near the end
                        of a show can still run into the next one. Shows that override this
                        cap may still use boundary fading.
                      </div>
                    );
                  })()}
                </div>
              </Card>
            )}

            {form && (
              <Card title="Dead-air trim" sub="cut silent gaps off track edges">
                <div className="grid gap-3">
                  <div className="field">
                    <Label>Trim silent edges</Label>
                    <div className="flex items-center gap-2">
                      <Seg
                        options={[
                          { id: 'on', label: 'On' },
                          { id: 'off', label: 'Off' },
                        ]}
                        value={form.silenceTrim.enabled ? 'on' : 'off'}
                        onChange={id =>
                          setForm(f =>
                            f ? { ...f, silenceTrim: { ...f.silenceTrim, enabled: id === 'on' } } : f,
                          )
                        }
                      />
                    </div>
                    <SettingsFieldError path="silenceTrim.enabled" errors={fieldErrors} />
                    <div className="field-hint">
                      Skips silence before the music starts and cuts away at the end instead of waiting it out.
                      Needs the track analysed; unanalysed tracks play whole.
                    </div>
                  </div>

                  <div className="field">
                    <Label>Shortest gap worth cutting</Label>
                    <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                      <Input
                        className="mono-num w-28"
                        aria-label="Shortest gap worth cutting (milliseconds)"
                        type="number"
                        step={100}
                        min={250}
                        max={30000}
                        value={form.silenceTrim.minGapMs}
                        onChange={(e: ChangeEvent<HTMLInputElement>) =>
                          setForm(f =>
                            f ? { ...f, silenceTrim: { ...f.silenceTrim, minGapMs: e.target.value } } : f,
                          )
                        }
                      />
                      <span className="text-[12px] text-muted">ms</span>
                    </div>
                    <SettingsFieldError path="silenceTrim.minGapMs" errors={fieldErrors} />
                    <div className="field-hint">
                      Shorter gaps are left alone. Raise it if your library is full of albums that segue on
                      purpose; lower it to catch smaller gaps. Applies on the next pick.
                    </div>
                  </div>
                </div>
              </Card>
            )}

            {form && (
              <Card title="Loudness levelling" sub="per-track volume normalisation">
                <div className="grid gap-3">
                  <div className="field">
                    <Label>Loudness source</Label>
                    <Select
                      value={form.loudness.source}
                      onValueChange={v =>
                        setForm(f =>
                          f
                            ? {
                                ...f,
                                loudness: { ...f.loudness, source: v as LoudnessSource },
                              }
                            : f,
                        )
                      }
                    >
                      <SelectTrigger className="w-64" aria-label="Loudness source">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="replaygain-then-measured">
                          ReplayGain tags, then measured
                        </SelectItem>
                        <SelectItem value="replaygain">ReplayGain tags only</SelectItem>
                        <SelectItem value="measured">Measured (acoustic analysis)</SelectItem>
                      </SelectContent>
                    </Select>
                    <div className="field-hint">
                      Where each track&rsquo;s loudness figure comes from. ReplayGain tags (via Navidrome) are a
                      whole-file measurement, the most accurate when your library has them. Measured values come
                      from this station&rsquo;s analysis of the track&rsquo;s opening. The default prefers the tag and falls
                      back to the measurement.
                    </div>
                  </div>
                  <div className="field">
                    <Label>Target loudness</Label>
                    <div className="flex items-center gap-2">
                      <Input
                        className="mono-num w-28"
                        aria-label="Target loudness (LUFS)"
                        type="number"
                        step={1}
                        min={-23}
                        max={-9}
                        value={form.loudness.targetLufs}
                        onChange={(e: ChangeEvent<HTMLInputElement>) =>
                          setForm(f =>
                            f ? { ...f, loudness: { ...f.loudness, targetLufs: e.target.value } } : f,
                          )
                        }
                      />
                      <span className="text-[12px] text-muted">LUFS · −23 to −9</span>
                    </div>
                    <div className="field-hint">
                      Every analysed track is pulled toward this level. −14 is the streaming standard. A quieter
                      target such as −16 narrows the gap in a mixed library: loud masters come down more, and quiet
                      dynamic ones need less lift.
                    </div>
                  </div>
                  <div className="field">
                    <Label>Max boost</Label>
                    <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                      <Input
                        className="mono-num w-28"
                        aria-label="Max boost (dB)"
                        type="number"
                        step={1}
                        min={0}
                        max={12}
                        value={form.loudness.maxBoostDb}
                        onChange={(e: ChangeEvent<HTMLInputElement>) =>
                          setForm(f =>
                            f ? { ...f, loudness: { ...f.loudness, maxBoostDb: e.target.value } } : f,
                          )
                        }
                      />
                      <span className="text-[12px] text-muted">dB · 0 to 12</span>
                    </div>
                    <div className="field-hint">
                      The most a quiet track is turned up (0 = level down only). Each track&rsquo;s measured peak
                      headroom also limits the boost, and a track with no known peak is not turned up. Loud tracks
                      are turned down as far as needed. From the next queued track; needs acoustic analysis
                      (Library → Analyze).
                    </div>
                  </div>
                </div>
              </Card>
            )}

            {form && (
              <Card title="Opus stream" sub="/stream.opus (Ogg-Opus)">
                <div className="grid gap-3">
                  <div className="field">
                    <div className="flex items-center gap-2">
                      <Label>Serve the secondary Opus mount</Label>
                      <Pill tone="ink">restart required</Pill>
                    </div>
                    <div className="flex items-center gap-2">
                      <Seg
                        options={[
                          { id: 'on', label: 'On' },
                          { id: 'off', label: 'Off' },
                        ]}
                        value={form.stream.opusEnabled ? 'on' : 'off'}
                        onChange={id =>
                          setForm(f =>
                            f ? { ...f, stream: { ...f.stream, opusEnabled: id === 'on' } } : f,
                          )
                        }
                      />
                    </div>
                    <SettingsFieldError path="stream.opusEnabled" errors={fieldErrors} />
                    <div className="field-hint">
                      Off by default. Only Chrome and Edge listeners use Opus (Safari, iOS and Firefox stay on
                      MP3): equal or better quality at about half the bandwidth, for a second encoder and a
                      44.1→48 kHz resample. Track metadata travels as chained Ogg tags.{' '}
                      <code>/stream.mp3</code> serves everyone either way.
                    </div>
                  </div>
                  <div className="field">
                    <div className="flex items-center gap-2">
                      <Label>Bitrate</Label>
                      <Pill tone="ink">restart required</Pill>
                    </div>
                    <div className="flex items-center gap-2">
                      <Select
                        value={form.stream.opusBitrate}
                        onValueChange={v =>
                          setForm(f => (f ? { ...f, stream: { ...f.stream, opusBitrate: v } } : f))
                        }
                      >
                        <SelectTrigger className="w-32" aria-label="Opus bitrate">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {underCeiling(OPUS_BITRATES).map(br => (
                            <SelectItem key={br} value={String(br)}>
                              {br} kbps
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <SettingsFieldError path="stream.opusBitrate" errors={fieldErrors} />
                    {ceilingHint && <div className="field-hint">{ceilingHint}</div>}
                    <div className="field-hint">
                      96 kbps is transparent for most music; 256/320 suits hi-fi listeners (now:
                      {data?.values?.stream?.opusBitrate ?? '—'} kbps). Raising it costs bandwidth for every
                      Chrome and Edge listener, since the web player picks this mount.
                    </div>
                  </div>
                </div>
              </Card>
            )}

            {form && maxBitrate && (
              <Card title="FLAC stream" sub="/stream.flac (Ogg FLAC, lossless)">
                <NowBanner label={<>FLAC stream · Managed by SUB/WAVE Cloud</>}>
                  The lossless mount runs near 1 Mbps a listener, so it isn&apos;t available on
                  this station (streams go up to {maxBitrate} kbps). MP3, Opus and AAC serve
                  everyone.
                </NowBanner>
              </Card>
            )}
            {form && !maxBitrate && (
              <Card title="FLAC stream" sub="/stream.flac (Ogg FLAC, lossless)">
                <div className="field">
                  <div className="flex items-center gap-2">
                    <Label>Serve the lossless FLAC mount</Label>
                    <Pill tone="ink">restart required</Pill>
                  </div>
                  <div className="flex items-center gap-2">
                    <Seg
                      options={[
                        { id: 'on', label: 'On' },
                        { id: 'off', label: 'Off' },
                      ]}
                      value={form.stream.flacEnabled ? 'on' : 'off'}
                      onChange={id =>
                        setForm(f =>
                          f ? { ...f, stream: { ...f.stream, flacEnabled: id === 'on' } } : f,
                        )
                      }
                    />
                  </div>
                  <SettingsFieldError path="stream.flacEnabled" errors={fieldErrors} />
                  {form.stream.flacEnabled && (
                    <div className="field-hint">
                      Point a player at{' '}
                      <code>
                        {typeof window !== 'undefined' ? window.location.origin : ''}
                        /stream.flac
                      </code>
                    </div>
                  )}
                  <div className="field-hint">
                    Off by default. A third encoder that carries the broadcast losslessly at about 800–900
                    kbps, roughly 4× the MP3 mount. It is lossless <strong>only if your source files are</strong>{' '}
                    (FLAC, ALAC, WAV). For external players (VLC, foobar2000, a network streamer); the web and
                    mobile players never pick it. Track metadata travels as chained Ogg tags.
                  </div>
                </div>
              </Card>
            )}

            {form && (
              <Card title="AAC stream" sub="/stream.aac (AAC-LC, ADTS)">
                <div className="grid gap-3">
                  <div className="field">
                    <div className="flex items-center gap-2">
                      <Label>Serve the AAC mount</Label>
                      <Pill tone="ink">restart required</Pill>
                    </div>
                    <div className="flex items-center gap-2">
                      <Seg
                        options={[
                          { id: 'on', label: 'On' },
                          { id: 'off', label: 'Off' },
                        ]}
                        value={form.stream.aacEnabled ? 'on' : 'off'}
                        onChange={id =>
                          setForm(f =>
                            f ? { ...f, stream: { ...f.stream, aacEnabled: id === 'on' } } : f,
                          )
                        }
                      />
                    </div>
                    <SettingsFieldError path="stream.aacEnabled" errors={fieldErrors} />
                    {form.stream.aacEnabled && (
                      <div className="field-hint">
                        Point a player at{' '}
                        <code>
                          {typeof window !== 'undefined' ? window.location.origin : ''}
                          /stream.aac
                        </code>
                      </div>
                    )}
                    <div className="field-hint">
                      Off by default. An AAC-LC encoder for players and hardware that decode AAC but not Opus.
                      For external players; the web and mobile players never pick it.
                    </div>
                  </div>
                  <div className="field">
                    <div className="flex items-center gap-2">
                      <Label>Bitrate</Label>
                      <Pill tone="ink">restart required</Pill>
                    </div>
                    <div className="flex items-center gap-2">
                      <Select
                        value={form.stream.aacBitrate}
                        onValueChange={v =>
                          setForm(f => (f ? { ...f, stream: { ...f.stream, aacBitrate: v } } : f))
                        }
                      >
                        <SelectTrigger className="w-32" aria-label="AAC bitrate">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {underCeiling(AAC_BITRATES).map(br => (
                            <SelectItem key={br} value={String(br)}>
                              {br} kbps
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <SettingsFieldError path="stream.aacBitrate" errors={fieldErrors} />
                    {ceilingHint && <div className="field-hint">{ceilingHint}</div>}
                    <div className="field-hint">
                      AAC-LC is transparent around 256 kbps (current:{' '}
                      {data?.values?.stream?.aacBitrate ?? '—'} kbps).
                    </div>
                  </div>
                </div>
              </Card>
            )}

            {form && (
              <Card title="Stream MP3 bitrate" sub="/stream.mp3">
                <div className="field">
                  <div className="flex items-center gap-2">
                    <Label>Bitrate</Label>
                    <Pill tone="ink">restart required</Pill>
                  </div>
                  <div className="flex items-center gap-2">
                    <Select
                      value={form.stream.bitrate}
                      onValueChange={v =>
                        setForm(f => (f ? { ...f, stream: { ...f.stream, bitrate: v } } : f))
                      }
                    >
                      <SelectTrigger className="w-32" aria-label="MP3 stream bitrate">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {underCeiling(MP3_BITRATES).map(br => (
                          <SelectItem key={br} value={String(br)}>
                            {br} kbps
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <SettingsFieldError path="stream.bitrate" errors={fieldErrors} />
                  {ceilingHint && <div className="field-hint">{ceilingHint}</div>}
                  <div className="field-hint">
                    Higher bitrate = better quality, more listener bandwidth
                    (current: {data?.values?.stream?.bitrate ?? '—'} kbps). 192 kbps is the
                    original default.
                  </div>
                </div>
              </Card>
            )}

            {form && (
              <Card title="Listener buffer" sub="all stream mounts">
                <div className="field">
                  <div className="flex items-center gap-2">
                    <Label>Listener buffer</Label>
                    <Pill tone="ink">restart required</Pill>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      className="mono-num w-28"
                      aria-label="Listener buffer (seconds)"
                      type="number"
                      min={0}
                      max={60}
                      step={1}
                      value={form.stream.bufferSeconds}
                      onChange={(e: ChangeEvent<HTMLInputElement>) =>
                        setForm(f =>
                          f
                            ? { ...f, stream: { ...f.stream, bufferSeconds: e.target.value } }
                            : f,
                        )
                      }
                    />
                    <span className="text-[12px] text-muted">seconds</span>
                  </div>
                  <SettingsFieldError path="stream.bufferSeconds" errors={fieldErrors} />
                  <div className="field-hint">
                    Audio Icecast sends at once when a listener connects. Lower starts closer to live and
                    shortens idle wake-up, with less cushion for network stalls; 0 turns the burst off. Applies
                    on the next broadcast restart. Saved: {data?.values?.stream?.bufferSeconds ?? '—'}
                    {' '}seconds.
                  </div>
                </div>
              </Card>
            )}

            {form && hosted && (
              <Card title="Max listeners" sub="Icecast concurrent-connection ceiling">
                <NowBanner label={<>Max listeners · Managed by SUB/WAVE Cloud</>}>
                  SUB/WAVE Cloud manages this station&apos;s listener connections.
                </NowBanner>
              </Card>
            )}
            {form && !hosted && (
              <Card title="Max listeners" sub="Icecast concurrent-connection ceiling">
                <div className="field">
                  <div className="flex items-center gap-2">
                    <Label>Max listeners</Label>
                    <Pill tone="ink">restart required</Pill>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      className="mono-num w-28"
                      aria-label="Max concurrent listeners"
                      type="number"
                      min={1}
                      max={10000}
                      step={1}
                      value={form.stream.maxListeners}
                      onChange={(e: ChangeEvent<HTMLInputElement>) =>
                        setForm(f =>
                          f
                            ? { ...f, stream: { ...f.stream, maxListeners: e.target.value } }
                            : f,
                        )
                      }
                    />
                    <span className="text-[12px] text-muted">connections</span>
                  </div>
                  <SettingsFieldError path="stream.maxListeners" errors={fieldErrors} />
                  <div className="field-hint">
                    How many can listen at once, across all mounts; Icecast refuses connections past it. Each
                    listener costs bandwidth at the mount&apos;s bitrate, and some countries base licence fees on
                    this capacity. Applies on the next broadcast restart. Now:{' '}
                    {data?.values?.stream?.maxListeners ?? '—'}.
                  </div>
                  <div className="field-hint">
                    <strong>ICECAST_MAX_CLIENTS</strong>{' '}in the environment overrides this. The broadcast
                    log names the source it used on every boot (<code>max listeners N (from …)</code>), so
                    check there if a save changes nothing.
                  </div>
                </div>
              </Card>
            )}

            {form && (
              <Card title="Listener country" sub="where the Stats rollup gets geography from">
                <div className="field">
                  <Label>Country header</Label>
                  <Input
                    className="w-full"
                    aria-label="Proxy header carrying the listener country"
                    placeholder="x-country-code"
                    value={form.stream.countryHeader}
                    onChange={(e: ChangeEvent<HTMLInputElement>) =>
                      setForm(f =>
                        f
                          ? { ...f, stream: { ...f.stream, countryHeader: e.target.value } }
                          : f,
                      )
                    }
                  />
                  <SettingsFieldError path="stream.countryHeader" errors={fieldErrors} />
                  <div className="field-hint">
                    Stats reads <code>CF-IPCountry</code> first, which only Cloudflare sets. If your own proxy
                    adds a country header, name it here. Blank is fine: an unknown country is left out of the
                    rollup.
                  </div>
                </div>
                <div className="field">
                  <Label>GeoIP database</Label>
                  <Input
                    className="w-full"
                    aria-label="Path to an offline GeoIP database"
                    placeholder="/var/sub-wave/geoip/GeoLite2-Country.mmdb"
                    value={form.stream.geoipDbPath}
                    onChange={(e: ChangeEvent<HTMLInputElement>) =>
                      setForm(f =>
                        f
                          ? { ...f, stream: { ...f.stream, geoipDbPath: e.target.value } }
                          : f,
                      )
                    }
                  />
                  <SettingsFieldError path="stream.geoipDbPath" errors={fieldErrors} />
                  <div className="field-hint">
                    Used when no header names the country: the path, inside the controller container, of a
                    MaxMind-format <code>.mmdb</code> country database you supply (GeoLite2, DB-IP Lite and
                    IP2Location LITE all work; each has its own licence). An unreadable file is logged once and
                    ignored.{' '}
                    <strong>GEOIP_DB_PATH</strong>{' '}in the environment overrides this.
                  </div>
                </div>
              </Card>
            )}


            </Advanced>

            <Card title="Mixer" sub="apply pending Liquidsoap-level settings">
              <div className="grid gap-2">
                <Btn sm tone="danger" onClick={() => setConfirmRestart(true)} disabled={busy || !data}>
                  Restart mixer
                </Btn>
                <div className="field-hint">
                  Drops the broadcast for ~3–5s. Use after crossfade or jingle frequency changes.
                  {pendingRestart && (
                    <strong className="mt-1 block text-vermilion">
                      Pending settings need a restart to apply.
                    </strong>
                  )}
                </div>
              </div>
            </Card>

            <SaveBar
              note="Crossfade, the encoder settings and the listener buffer only reach the stream after a mixer restart. Idle pause, loudness, dead-air trim and the track-length cap apply live."
              busy={busy}
              onSave={saveBroadcast}
              saveLabel="Save broadcast & mixer"
              errors={fieldErrors}
              ownedKeys={['crossfadeDuration', 'ducking', 'maxTrackSeconds', 'maxTrackLengthMode', 'fadeAtShowEnd', 'silenceTrim', 'loudness', 'stream', 'transitions.equalPowerCrossfade', 'transitions.fadeAudibleEnd', 'transitions.fadeAudibleEndDb', 'transitions.effects']}
            />
          </>
        )}
        </SectionChromeProvider>
      </div>

      <V3AlertDialog
        open={gridOptIn !== null}
        onOpenChange={open => { if (!open) setGridOptIn(null); }}
        title="Enable whole-track Beat This grids?"
        description="New Style Stems needs whole-track beat grids to match transitions. The analyzer can prepare grids in the background, using CPU or GPU resources. You can pause background preparation or turn grids off again in Library settings, and manage transition preparation in Library → Stems. While grids are off, New Style Stems stand down to the normal transition."
        confirmLabel="Enable grids"
        cancelLabel="Cancel"
        onConfirm={() => { void confirmStemGridOptIn(); }}
      />
      <V3AlertDialog
        open={confirmStemCache}
        onOpenChange={setConfirmStemCache}
        title={STEM_CACHE_CONFIRM[form?.transitions.stemsStyle ?? 'legacy'].title}
        description={STEM_CACHE_CONFIRM[form?.transitions.stemsStyle ?? 'legacy'].description}
        confirmLabel="Enable cache"
        cancelLabel="Cancel"
        onConfirm={() => setForm(f => f ? { ...f, transitions: stemCacheWrite(f.transitions, true) } : f)}
      />
      <V3AlertDialog
        open={confirmStemBudget}
        onOpenChange={setConfirmStemBudget}
        title="Lower the stem cache budget"
        description={stemBudgetCut
          ? `The cache holds ${fmtGb(stemUsage?.bytes ?? 0)}. At ${form?.transitions.stemCacheGb} GB, the next hourly sweep deletes about ${fmtGb(stemBudgetCut.deleteBytes)} of Legacy stems: the stems of ~${stemBudgetCut.deleteTracks.toLocaleString('en-GB')} tracks, lowest stem priority first. Re-separating them later takes hours of analysis.`
          : ''}
        confirmLabel="save and delete"
        danger
        onConfirm={saveStems}
      />
      <V3AlertDialog
        open={confirmRestart}
        onOpenChange={setConfirmRestart}
        title="Restart mixer"
        description="Restart the mixer to apply pending settings? The broadcast will drop for roughly 3–5 seconds."
        confirmLabel="restart mixer"
        danger
        slideToConfirm
        onConfirm={restartMixer}
      />
      <V3AlertDialog
        open={confirmStop}
        onOpenChange={setConfirmStop}
        title="Stop stream"
        description="Take the station off air? The Icecast mount disconnects. Every current listener is dropped and new listeners get nothing until you start the stream again."
        confirmLabel="stop stream"
        danger
        slideToConfirm
        onConfirm={stopStream}
      />
    </div>
  );
}
