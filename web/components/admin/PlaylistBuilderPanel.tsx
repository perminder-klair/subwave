'use client';

// /admin/playlists: the crate (every playlist on the music server) and the set
// editor (a recipe rail beside the deck it fills).
//
// This file owns the state the two halves of the editor share and everything
// that crosses the network for one deck; the screens themselves are in
// playlist-builder/ (Crate, RecipeRail, TrackRow, SwapPanel, EnergyGraph) and
// the rules they follow are pure modules beside them (recipe, deck,
// draft-store), each with its own test.
//
// Three things here are easy to get wrong:
//
//  * The deck is an edit history (deck.ts), so every change is undoable,
//    generation included. Only a load or a new set starts a fresh history.
//  * "Unsaved" is the deck's signature against the one it was saved or loaded
//    with. An unsaved deck is written to this browser on every change
//    (draft-store.ts) and read back on the next visit, which is why leaving the
//    editor asks nothing: there is nothing to lose. Replacing it does ask.
//  * Opening a synced playlist restores the rail from its stored recipe, because
//    the next Update stores the rail back as that recipe. Saving a rail the
//    operator never saw is how a recipe was silently replaced by an empty one.
//
// Two request bodies, two forms. The recipe rail (RecipeFormValues) feeds both
// POST /playlists/generate and the `recipe` field of POST /playlists.
// `formState.isValid` on the recipe form is inert: the only whole-object rule,
// `playlistHasIntent`, reads the NESTED wire shape while this form is flat, so
// `playlistHasIntent(buildRecipeBody())` is the real Generate gate.
// The SAVE modal is a separate form bound to playlistSaveSchema; `saveMode`
// isn't a schema key and is read off raw form state.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useCopyToClipboard, useDebounceValue } from 'usehooks-ts';
import {
  ArrowLeft, ChevronDown, ChevronUp, ClipboardCopy, ListFilter, Redo2, RefreshCw, Save, Search, Plus,
  Sparkles, Undo2, X,
} from 'lucide-react';
import {
  DndContext,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import type { Announcements, DragEndEvent } from '@dnd-kit/core';
import { restrictToVerticalAxis } from '@dnd-kit/modifiers';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { Controller, useWatch } from 'react-hook-form';
import type { z } from 'zod';
import { useQueryClient } from '@tanstack/react-query';
import { useAdminAuth } from '../../lib/adminAuth';
import { AdminResponseError, adminJson, useAdminMutation } from '../../lib/admin-query';
import { notify } from '../../lib/notify';
import { useDynamicStyle } from '../../hooks/useDynamicStyle';
import { Button } from '../ui/button';
import { V3Alert } from '../ui/alert';
import { EmptyArt } from '../iso/EmptyArt';
import { V3AlertDialog } from '../ui/alert-dialog';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { ScrollArea } from '../ui/scroll-area';
import { cn } from '../../lib/cn';
import { useZodForm, applyServerFieldErrors } from '../../lib/form';
import { TextField, TextareaField, SwitchField } from '../../lib/form-fields';
import { PreviewBar, usePreviewControls } from './library/PreviewControls';
import type { Track } from './library/types';
import { Crate } from './playlist-builder/Crate';
import { EnergyGraph } from './playlist-builder/EnergyGraph';
import { RecipeRail } from './playlist-builder/RecipeRail';
import { SwapPanel } from './playlist-builder/SwapPanel';
import { Chip, IconBtn } from './playlist-builder/bits';
import { TrackRow } from './playlist-builder/TrackRow';
import { runGenerationJob } from './playlist-builder/generate';
import type { DeckSort, DeckState } from './playlist-builder/deck';
import {
  EMPTY_DECK, applyOrder, commit, dedupe, deckSignature, duplicateIds, flowStats, meanBpm, moveTrack,
  redo, removeAt, sortDeck, startTimes, tracklistText, undo,
} from './playlist-builder/deck';
import { clearDraft, loadDraft, saveDraft } from './playlist-builder/draft-store';
import type { RecipeFormValues, RecipePreset } from './playlist-builder/recipe';
import { RECIPE_DEFAULTS, buildRecipeBody, recipeToForm } from './playlist-builder/recipe';
import type {
  DraftTrack, GenMode, PlaylistSummary, RawTrackRow, Screen, ShowRef, SyncRun, View,
} from './playlist-builder/types';
import { fmtRun, relTime, rowToDraft } from './playlist-builder/types';
import {
  PLAYLIST_COMMENT_MAX,
  PLAYLIST_NAME_MAX,
  PLAYLIST_SYNC_CAP_MAX,
  isStationPlaylistId,
  playlistGenerateSchema,
  playlistHasIntent,
  playlistSaveSchema,
  type PlaylistStore,
} from '@/lib/schemas.generated';
import { useSettingsQuery } from './settings/queries';
import { refreshPlaylistCatalogues } from './playlist-cache';
import { Seg } from './ui';
import { leftOut, type PlaylistReceipt } from './playlist-receipt';
import {
  fetchDeckFlow,
  fetchPlaylistDetail,
  playlistKeys,
  useDeckFlowQuery,
  usePlaylistSearchQuery,
  usePlaylistStoresQuery,
} from './playlist-builder/queries';

interface SaveFormValues {
  name: string;
  comment: string;
  public: boolean;
  keepInSync: boolean;
  perSyncCap: number;
  saveMode: 'overwrite' | 'create';
  // Undefined until the operator picks one: the station's own default stands.
  store: PlaylistStore | undefined;
}

const SAVE_DEFAULTS: SaveFormValues = {
  name: '', comment: '', public: true, keepInSync: false, perSyncCap: 25, saveMode: 'create', store: undefined,
};

const SORTS: Array<{ id: DeckSort; label: string }> = [
  { id: 'bpm', label: 'Tempo, slow to fast' },
  { id: 'energy', label: 'Energy, low to high' },
  { id: 'year', label: 'Year, oldest first' },
  { id: 'artist', label: 'Artist, A to Z' },
  { id: 'duration', label: 'Length, shortest first' },
  { id: 'shuffle', label: 'Shuffle' },
];

function playlistWriteError(error: unknown, fallback: string): string {
  if (error instanceof AdminResponseError) {
    return typeof error.body.error === 'string' && error.body.error
      ? error.body.error
      : fallback;
  }
  return error instanceof Error ? error.message : fallback;
}

const isTyping = (el: EventTarget | null): boolean => {
  const node = el as HTMLElement | null;
  return !!node && (node.tagName === 'INPUT' || node.tagName === 'TEXTAREA' || node.isContentEditable);
};

export default function PlaylistBuilderPanel() {
  const { adminFetch, hydrated, needsAuth } = useAdminAuth();
  const queryClient = useQueryClient();
  const queryEnabled = hydrated && !needsAuth;

  // Both playlist schemas are `z.preprocess(...)`-wrapped, so their inferred
  // `_input` is `unknown`. Cast to the form's field shape; the resolver still
  // runs the real schema.
  const recipeForm = useZodForm(
    playlistGenerateSchema as unknown as z.ZodType<RecipeFormValues, RecipeFormValues>,
    RECIPE_DEFAULTS,
  );
  const recipeControl = recipeForm.control;
  const recipeValues = useWatch({ control: recipeControl }) as RecipeFormValues;

  const saveForm = useZodForm(
    playlistSaveSchema as unknown as z.ZodType<SaveFormValues, SaveFormValues>,
    SAVE_DEFAULTS,
  );
  const saveControl = saveForm.control;
  const saveNameValue = useWatch({ control: saveControl, name: 'name' });
  const saveSyncValue = useWatch({ control: saveControl, name: 'keepInSync' });
  const saveModeValue = useWatch({ control: saveControl, name: 'saveMode' });
  const saveStoreValue = useWatch({ control: saveControl, name: 'store' });

  const [screen, setScreen] = useState<Screen>('crate');
  const [seedArtist, setSeedArtist] = useState('');
  const [deck, setDeck] = useState<DeckState>(EMPTY_DECK);
  const tracks = deck.tracks;
  const edit = useCallback((change: (tracks: DraftTrack[]) => DraftTrack[]) => {
    setDeck(state => commit(state, change(state.tracks)));
  }, []);

  const [view, setView] = useState<View>('empty');
  const [name, setName] = useState('');
  const [description, setDescription] = useState<string | null>(null);
  const [reasons, setReasons] = useState<string[]>([]);
  const [usedFallback, setUsedFallback] = useState(false);
  const [poolSize, setPoolSize] = useState<number | null>(null);
  // Frozen at the last generation so manual deck edits don't rewrite the
  // "chose N from M in pool" line. 'more' reports 'added'.
  const [chosenCount, setChosenCount] = useState(0);
  const [poolVerb, setPoolVerb] = useState<'chose' | 'added'>('chose');
  const [errorMsg, setErrorMsg] = useState('');

  // What ties the deck to a saved playlist.
  const [existingId, setExistingId] = useState<string | undefined>();
  const [isPublic, setIsPublic] = useState(true);
  const [keepInSync, setKeepInSync] = useState(false);
  const [perSyncCap, setPerSyncCap] = useState(25);
  const [syncInfo, setSyncInfo] = useState<{ lastSyncedAt: string | null; history: SyncRun[] } | null>(null);
  const [usedBy, setUsedBy] = useState<ShowRef[]>([]);
  // The synced playlist whose recipe the rail was restored from.
  const [restoredFrom, setRestoredFrom] = useState<string | null>(null);
  // deckSignature at the last save or load; null for a deck never saved.
  const [savedSig, setSavedSig] = useState<string | null>(null);

  const [saveOpen, setSaveOpen] = useState(false);
  // An action waiting on "replace the unsaved draft?".
  const [pendingReplace, setPendingReplace] = useState<null | { run: () => void }>(null);
  const [graphOpen, setGraphOpen] = useState(true);
  const [caveatsOpen, setCaveatsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [hotRow, setHotRow] = useState<number | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const lastSelected = useRef<number | null>(null);
  const [swapFor, setSwapFor] = useState<string | null>(null);
  const [arranging, setArranging] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const hotTimer = useRef<number | null>(null);

  const [addQuery, setAddQuery] = useState('');
  const [debouncedAddQuery] = useDebounceValue(addQuery, 250);
  const addTerm = addQuery.trim().length < 2 ? '' : debouncedAddQuery.trim();
  const addQueryResult = usePlaylistSearchQuery(adminFetch, 'add', addTerm);
  const addResults = addTerm
    ? (addQueryResult.data ?? (addQueryResult.isError ? [] : null))
    : null;

  const settingsQuery = useSettingsQuery<{ tts?: { moods?: string[] } }>({
    adminFetch,
    enabled: queryEnabled,
  });
  const liveMoods = useMemo(() => settingsQuery.data?.tts?.moods ?? [], [settingsQuery.data]);
  // Already-selected moods union in, so retiring a mood at /admin/moods can't
  // make a picked chip vanish.
  const moodOptions = useMemo(() => {
    const out = [...liveMoods];
    for (const m of recipeValues.moods) if (!out.includes(m)) out.push(m);
    return out;
  }, [liveMoods, recipeValues.moods]);

  const { snap: preview, player, linkFor } = usePreviewControls();
  const [, copyToClipboard] = useCopyToClipboard();

  const lastMode = useRef<GenMode>('fresh');
  const generatingRef = useRef(false);

  // Header height and banners vary, so the frame top is measured and stretched
  // to the viewport bottom less the 24px gutter. The class-based calc() is only
  // the first-paint estimate.
  const frameRef = useRef<HTMLDivElement>(null);
  const [frameH, setFrameH] = useState<number | null>(null);
  useEffect(() => {
    if (screen !== 'editor') return;
    const measure = () => {
      const el = frameRef.current;
      if (!el) return;
      if (window.innerWidth < 1024) { setFrameH(null); return; }
      const top = el.getBoundingClientRect().top + window.scrollY;
      const fit = window.innerHeight - top - 24;
      setFrameH(Math.max(480, Math.round(fit)));
    };
    measure();
    window.addEventListener('resize', measure);
    const ro = new ResizeObserver(measure);
    ro.observe(document.body);
    return () => { window.removeEventListener('resize', measure); ro.disconnect(); };
  }, [screen]);
  useDynamicStyle(frameRef, { height: frameH ? `${frameH}px` : null });

  // ---- identity, selection ---------------------------------------------------

  // A track id can't be the sortable id: the same song can sit in the deck
  // twice, and an index-derived id renames every row below a move. The deck's
  // own objects are the stable identity (an undo restores the same objects), so
  // the uid is minted per object into a WeakMap and doubles as the React key.
  const uids = useRef(new WeakMap<DraftTrack, string>());
  const nextUid = useRef(0);
  const uidOf = (t: DraftTrack): string => {
    let u = uids.current.get(t);
    if (!u) { u = `row-${nextUid.current++}`; uids.current.set(t, u); }
    return u;
  };
  const rowIds = tracks.map(uidOf);
  const selectedIndexes = rowIds.flatMap((id, i) => (selected.has(id) ? [i] : []));

  const select = (i: number, range: boolean) => {
    setSelected(prev => {
      const next = new Set(prev);
      const anchor = lastSelected.current;
      if (range && anchor != null && anchor !== i) {
        for (let k = Math.min(anchor, i); k <= Math.max(anchor, i); k++) {
          const id = rowIds[k];
          if (id) next.add(id);
        }
      } else {
        const id = rowIds[i];
        if (id) { if (next.has(id)) next.delete(id); else next.add(id); }
      }
      return next;
    });
    lastSelected.current = i;
  };
  const clearSelection = () => { setSelected(new Set()); lastSelected.current = null; };

  // ---- what the deck says about itself ---------------------------------------

  const totalSec = useMemo(() => tracks.reduce((s, t) => s + (t.durationSec || 0), 0), [tracks]);
  const starts = useMemo(() => startTimes(tracks), [tracks]);
  const dupeIds = useMemo(() => duplicateIds(tracks), [tracks]);
  const dirty = tracks.length > 0 && deckSignature(name, tracks) !== savedSig;

  // The seams are read for the deck's order once it has settled, and shown only
  // for the exact order they were read for: a seam drawn between two rows that
  // are no longer neighbours is worse than none.
  const idsKey = useMemo(() => tracks.map(t => t.id).join(','), [tracks]);
  const [settledIdsKey] = useDebounceValue(idsKey, 350);
  const settledIds = useMemo(() => (settledIdsKey ? settledIdsKey.split(',') : []), [settledIdsKey]);
  const flowQuery = useDeckFlowQuery(adminFetch, settledIds, queryEnabled && screen === 'editor');
  const flow = flowQuery.data && settledIdsKey === idsKey ? flowQuery.data : null;
  const seams = flow?.seams ?? [];
  const bpmAt = (i: number): number | null => tracks[i]?.bpm ?? flow?.facts[i]?.bpm ?? null;
  const keyAt = (i: number): string | null => tracks[i]?.key ?? flow?.facts[i]?.key ?? null;
  const bpms = tracks.map((_, i) => bpmAt(i));
  const stats = flowStats(seams);
  const avgBpm = meanBpm(tracks.map((t, i) => ({ ...t, bpm: bpmAt(i) })));

  const buildBody = useCallback(
    (excludeTrackIds: string[] = []) => buildRecipeBody(recipeValues, seedArtist, excludeTrackIds),
    [recipeValues, seedArtist],
  );
  // Same intent rule the /generate route enforces; the Generate button needs
  // the answer before a request exists.
  const hasIntent = useMemo(() => playlistHasIntent(buildBody()), [buildBody]);
  const generating = view === 'generating';

  // ---- the draft kept in this browser ----------------------------------------

  const [draftRead, setDraftRead] = useState(false);
  // When the draft was last written: read by the crate's banner, and a ref
  // because writing it must not render (the write runs on every edit).
  const draftAt = useRef<string | null>(null);
  useEffect(() => {
    const draft = loadDraft();
    if (draft) {
      setDeck({ tracks: draft.tracks, past: [], future: [] });
      setName(draft.name);
      setDescription(draft.description);
      setExistingId(draft.existingId);
      setIsPublic(draft.isPublic);
      setKeepInSync(draft.keepInSync);
      setPerSyncCap(draft.perSyncCap);
      setSavedSig(draft.savedSig);
      setSeedArtist(draft.seedArtist);
      recipeForm.reset(draft.recipe);
      draftAt.current = draft.at;
      setView('result');
    }
    setDraftRead(true);
    // Once, on mount: the draft is read before anything can overwrite it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!draftRead) return;
    if (!dirty) { clearDraft(); return; }
    const at = new Date().toISOString();
    saveDraft({
      name, description, tracks, existingId, isPublic, keepInSync, perSyncCap,
      recipe: recipeValues, seedArtist, savedSig, at,
    });
    draftAt.current = at;
  }, [draftRead, dirty, name, description, tracks, existingId, isPublic, keepInSync, perSyncCap, recipeValues, seedArtist, savedSig]);

  // ---- starting, opening, leaving --------------------------------------------

  const resetDeck = useCallback((next: DraftTrack[] = []) => {
    setDeck({ tracks: next, past: [], future: [] });
    setSelected(new Set());
    lastSelected.current = null;
    setSwapFor(null);
    setReasons([]); setUsedFallback(false); setPoolSize(null); setChosenCount(0);
    setErrorMsg(''); setCaveatsOpen(false); setHistoryOpen(false);
  }, []);

  const startNew = useCallback((preset?: RecipePreset) => {
    resetDeck();
    setName(''); setDescription(null); setExistingId(undefined); setIsPublic(true);
    setKeepInSync(false); setPerSyncCap(25); setSyncInfo(null); setUsedBy([]);
    setRestoredFrom(null); setSavedSig(null); setSeedArtist('');
    recipeForm.reset({ ...RECIPE_DEFAULTS, ...preset?.values });
    setView('empty');
    setScreen('editor');
  }, [recipeForm, resetDeck]);

  const loadPlaylist = useCallback(async (p: PlaylistSummary) => {
    setOpening(p.id);
    try {
      const detail = await queryClient.fetchQuery({
        queryKey: playlistKeys.detail(p.id),
        queryFn: ({ signal }) => fetchPlaylistDetail(adminFetch, p.id, signal),
      });
      const loaded = detail.entries.map(rowToDraft);
      const loadedName = detail.name || p.name;
      resetDeck(loaded);
      setName(loadedName);
      setDescription(detail.comment || null);
      setExistingId(p.id);
      setIsPublic(detail.public);
      setKeepInSync(detail.synced);
      setUsedBy(detail.usedBy);
      setSavedSig(deckSignature(loadedName, loaded));
      if (detail.sync) {
        // The rail becomes the recipe this playlist syncs from, so an Update
        // stores what the operator can see (the header comment has the story).
        const restored = recipeToForm(detail.sync.recipe, detail.sync.seeds);
        recipeForm.reset(restored.values);
        setSeedArtist(restored.seedArtist);
        setPerSyncCap(detail.sync.perSyncCap);
        setSyncInfo({ lastSyncedAt: detail.sync.lastSyncedAt, history: detail.sync.history });
        setRestoredFrom(loadedName);
      } else {
        setSyncInfo(detail.synced ? { lastSyncedAt: p.lastSyncedAt ?? null, history: [] } : null);
        setRestoredFrom(null);
      }
      setView(loaded.length ? 'result' : 'empty');
      setScreen('editor');
    } catch (err) {
      notify.err(playlistWriteError(err, 'could not load playlist'));
    } finally {
      setOpening(null);
    }
  }, [adminFetch, queryClient, recipeForm, resetDeck]);

  // Replacing an unsaved deck asks first; anything else just happens.
  const guard = (run: () => void) => {
    if (dirty) setPendingReplace({ run });
    else run();
  };

  // ---- generation ------------------------------------------------------------

  const generate = useCallback(async (mode: GenMode) => {
    if (generatingRef.current) return;
    generatingRef.current = true;
    lastMode.current = mode;
    const exclude = mode === 'fresh' ? [] : tracks.map(t => t.id);
    setView('generating');
    try {
      const j = await runGenerationJob(adminFetch, buildBody(exclude));
      const got: DraftTrack[] = (j.tracks || []).map(rowToDraft);
      if (!got.length) {
        setView(mode === 'more' && tracks.length ? 'result' : 'nomatch');
        if (mode === 'more' && tracks.length) notify.info('nothing new matched — loosen the filters');
        return;
      }
      setReasons(j.reasons || []);
      setUsedFallback(!!j.usedFallback);
      setCaveatsOpen(!!j.usedFallback); // fallback matters — open the detail unprompted
      setPoolSize(typeof j.poolSize === 'number' ? j.poolSize : null);
      setChosenCount(got.length);
      setPoolVerb(mode === 'more' ? 'added' : 'chose');
      setSwapFor(null);
      if (mode === 'more') {
        edit(prev => [...prev, ...got]);
        notify.ok(`added ${got.length} more track${got.length === 1 ? '' : 's'}`);
      } else {
        // An edit, not a reset: a regenerate that came out worse is one undo away.
        edit(() => got);
        setSelected(new Set());
        if (j.name && (!name.trim() || mode === 'fresh')) setName(j.name);
        setDescription(j.description || null);
        notify.ok(`${got.length} tracks generated`);
      }
      setView('result');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'generation failed';
      setErrorMsg(msg);
      setView(mode === 'more' && tracks.length ? 'result' : 'error');
      if (mode === 'more' && tracks.length) notify.err(msg);
    } finally {
      generatingRef.current = false;
    }
  }, [tracks, adminFetch, buildBody, edit, name]);

  // ---- deck edits ------------------------------------------------------------

  const move = (from: number, to: number) => edit(prev => moveTrack(prev, from, to));
  const removeRow = (i: number) => {
    const id = rowIds[i];
    if (id && swapFor === id) setSwapFor(null);
    edit(prev => removeAt(prev, [i]));
  };
  const removeSelected = () => {
    edit(prev => removeAt(prev, selectedIndexes));
    clearSelection();
  };
  const addTrack = (t: RawTrackRow) => {
    edit(prev => [...prev, rowToDraft(t)]);
    setAddQuery('');
    setView('result');
  };
  const doUndo = useCallback(() => { setDeck(undo); setSwapFor(null); }, []);
  const doRedo = useCallback(() => { setDeck(redo); setSwapFor(null); }, []);

  // Undo and redo on the keys every editor uses, but never while typing: there
  // the browser's own undo belongs to the text.
  useEffect(() => {
    if (screen !== 'editor' || saveOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z' || isTyping(e.target)) return;
      e.preventDefault();
      if (e.shiftKey) doRedo(); else doUndo();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [screen, saveOpen, doUndo, doRedo]);

  // Reorders the deck by the station's own mix score, toward the rail's arc
  // (POST /playlists/flow). A read: the deck changes only here, as one edit.
  const arrange = async () => {
    if (arranging || tracks.length < 3) return;
    setArranging(true);
    const sent = tracks;
    try {
      const answer = await queryClient.fetchQuery({
        queryKey: [...playlistKeys.flow(sent.map(t => t.id)), 'arranged', recipeValues.arc] as const,
        queryFn: ({ signal }) => fetchDeckFlow(adminFetch, { songIds: sent.map(t => t.id), arrange: true, arc: recipeValues.arc }, signal),
        staleTime: 0,
      });
      const next = applyOrder(sent, answer.order);
      if (next === sent) {
        notify.info(answer.order.length === sent.length ? 'This order already flows as well as these tracks can.' : 'This set is too long to arrange in one pass.');
        return;
      }
      setDeck(state => (state.tracks === sent ? commit(state, next) : state));
      setSwapFor(null);
      notify.undo('Rearranged for flow', doUndo);
    } catch (err) {
      notify.err(playlistWriteError(err, 'could not arrange the set'));
    } finally {
      setArranging(false);
    }
  };

  const sortBy = (by: DeckSort) => { edit(prev => sortDeck(prev, by)); setSwapFor(null); };

  const copyTracklist = async () => {
    const ok = await copyToClipboard(tracklistText(name, tracks));
    if (ok) notify.ok('Tracklist copied');
    else notify.err('This browser would not copy the tracklist.');
  };

  // Mouse and touch are separate sensors: one PointerSensor would have to claim
  // the touch gesture on finger-down to drag, costing the list its scroll.
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = rowIds.indexOf(String(active.id));
    const to = rowIds.indexOf(String(over.id));
    if (from < 0 || to < 0) return;
    move(from, to);
  };

  // dnd-kit announces "item 3" by default. Positions are 1-based to match the
  // number column on screen.
  const announce = (id: string, at: number | null): string => {
    const i = rowIds.indexOf(id);
    const title = tracks[i]?.title || 'Track';
    return at == null ? title : `${title}, position ${at + 1} of ${tracks.length}`;
  };
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${announce(String(active.id), rowIds.indexOf(String(active.id)))}.`,
    onDragOver: ({ active, over }) => (over
      ? `${announce(String(active.id), null)} moved to position ${rowIds.indexOf(String(over.id)) + 1} of ${tracks.length}.`
      : undefined),
    onDragEnd: ({ active, over }) => (over
      ? `${announce(String(active.id), null)} dropped at position ${rowIds.indexOf(String(over.id)) + 1} of ${tracks.length}.`
      : `${announce(String(active.id), null)} returned to its place.`),
    onDragCancel: ({ active }) => `Reordering cancelled. ${announce(String(active.id), null)} returned to its place.`,
  };

  // Centres the row inside the LIST's own scroll context; scrollIntoView would
  // drag the page along.
  const jumpToRow = useCallback((i: number) => {
    // ScrollArea scrolls its internal radix viewport, not the Root listRef
    // points at.
    const root = listRef.current;
    const list = root?.querySelector<HTMLElement>('[data-radix-scroll-area-viewport]') ?? root;
    const row = list?.querySelector<HTMLElement>(`[data-row="${i}"]`);
    if (!list || !row) return;
    if (list.scrollHeight > list.clientHeight) {
      const delta = row.getBoundingClientRect().top - list.getBoundingClientRect().top;
      list.scrollTo({ top: list.scrollTop + delta - list.clientHeight / 2 + row.clientHeight / 2, behavior: 'smooth' });
    } else {
      row.scrollIntoView({ behavior: 'smooth', block: 'center' }); // mobile: list flows with the page
    }
    setHotRow(i);
    if (hotTimer.current) window.clearTimeout(hotTimer.current);
    hotTimer.current = window.setTimeout(() => setHotRow(null), 1600);
  }, []);

  // ---- preview ---------------------------------------------------------------

  const previewTrack = (t: DraftTrack) => { void player?.toggle(t.id, linkFor(t.id)); };
  const previewStatusOf = (id: string) => (preview.id === id ? preview.status : null);
  // The bar belongs to whichever track is playing, in the deck or in a swap list.
  const [previewMeta, setPreviewMeta] = useState<DraftTrack | null>(null);
  const startPreview = (t: DraftTrack) => { setPreviewMeta(t); previewTrack(t); };
  const previewing = preview.id && previewMeta?.id === preview.id ? previewMeta : null;

  // ---- save and sync ---------------------------------------------------------

  const stores = usePlaylistStoresQuery(adminFetch, saveOpen).data;
  // A new playlist goes where the operator says, else where the station would
  // put it; an existing one stays where it is.
  const creating = !existingId || saveModeValue === 'create';
  const saveTo: PlaylistStore = creating
    ? saveStoreValue ?? stores?.default ?? 'server'
    : isStationPlaylistId(existingId) ? 'station' : 'server';

  const openSave = useCallback(() => {
    if (!tracks.length) { notify.info('nothing to save'); return; }
    saveForm.reset({
      name: name.trim() || '',
      comment: (description || '').slice(0, PLAYLIST_COMMENT_MAX),
      public: isPublic,
      keepInSync,
      perSyncCap,
      saveMode: existingId ? 'overwrite' : 'create',
      store: undefined,
    });
    // reset() doesn't validate, so an empty default would leave `isValid`
    // stale-true and the Save button wrongly enabled on first paint.
    void saveForm.trigger();
    setSaveOpen(true);
  }, [tracks.length, name, description, isPublic, existingId, keepInSync, perSyncCap, saveForm]);

  // Document-level, not on the dialog, so Escape fires wherever focus is.
  useEffect(() => {
    if (!saveOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setSaveOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [saveOpen]);

  const modalPanelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!saveOpen) return;
    const restoreTo = document.activeElement as HTMLElement | null;
    modalPanelRef.current?.focus();
    return () => restoreTo?.focus?.();
  }, [saveOpen]);

  const savePlaylistMutation = useAdminMutation<PlaylistReceipt & {
    playlist?: { id?: string } | null;
    // Absent from an older controller, which stored whatever recipe it was sent.
    synced?: boolean;
  }, {
    name: string;
    songIds: string[];
    playlistId?: string;
    store?: PlaylistStore;
    keepInSync: boolean;
    recipe?: ReturnType<typeof buildBody>;
    comment?: string;
    public?: boolean;
    perSyncCap?: number;
  }>({
    adminFetch,
    request: (body, fetcher) => adminJson(fetcher, '/playlists', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    onDone: async (result, vars, client) => {
      const detailId = vars.playlistId || result.playlist?.id;
      await refreshPlaylistCatalogues(client, detailId ? [detailId] : []);
    },
    toastOnError: false,
  });
  const saving = savePlaylistMutation.isPending;

  const onSaveSubmit = saveForm.handleSubmit(async (values) => {
    try {
      // Read off raw form state, NOT `values`: `saveMode` is not a key of
      // playlistSaveSchema, so the resolver's parsed output drops it.
      const saveMode = saveForm.getValues('saveMode');
      const overwrite = saveMode === 'overwrite' && existingId;
      const saved = tracks;
      const j = await savePlaylistMutation.mutateAsync({
        name: values.name,
        songIds: saved.map(t => t.id),
        playlistId: overwrite ? existingId : undefined,
        // Sent only when picked: left out, the station can still keep a set the server refuses.
        store: overwrite ? undefined : saveForm.getValues('store'),
        keepInSync: values.keepInSync,
        recipe: values.keepInSync ? buildBody() : undefined,
        comment: values.comment ?? '',
        public: values.public,
        perSyncCap: values.keepInSync ? values.perSyncCap : undefined,
      });
      const id = j.playlist?.id || (overwrite ? existingId : undefined);
      const synced = j.synced ?? values.keepInSync;
      setName(values.name);
      setDescription(values.comment || null);
      setIsPublic(values.public !== false);
      setExistingId(id);
      setKeepInSync(synced);
      if (values.perSyncCap) setPerSyncCap(values.perSyncCap);
      setSyncInfo(synced ? (overwrite && syncInfo ? syncInfo : { lastSyncedAt: null, history: [] }) : null);
      setRestoredFrom(synced ? values.name : null);
      if (!overwrite) setUsedBy([]);
      setSavedSig(deckSignature(values.name, saved));
      setSaveOpen(false);
      const missed = leftOut(j);
      if (missed) {
        notify.info(`Saved “${values.name}”. ${missed}`);
      }
      if (values.keepInSync && !synced) {
        notify.info(`Saved “${values.name}”, without sync: the recipe has nothing to match on. Add a vibe, a seed or a filter and save again.`);
      } else if (!missed) {
        notify.ok(`Saved “${values.name}” to ${isStationPlaylistId(id) ? 'the station' : 'the music server'}${synced ? ' · sync on' : ''}`);
      }
    } catch (err) {
      if (err instanceof AdminResponseError && applyServerFieldErrors(saveForm, err.body.fieldErrors)) {
        return;
      }
      notify.err(playlistWriteError(err, 'save failed'));
    }
  });

  const syncPlaylistMutation = useAdminMutation<{ added?: number }, string>({
    adminFetch,
    request: (id, fetcher) => adminJson(
      fetcher,
      `/playlists/${encodeURIComponent(id)}/sync`,
      { method: 'POST' },
    ),
    onDone: async (_result, id, client) => {
      await refreshPlaylistCatalogues(client, [id]);
    },
    toastOnError: false,
  });
  const syncing = syncPlaylistMutation.isPending;

  const syncNow = useCallback(async () => {
    if (!existingId || syncing) return;
    try {
      const j = await syncPlaylistMutation.mutateAsync(existingId);
      const at = new Date().toISOString();
      setSyncInfo(prev => ({ lastSyncedAt: at, history: [{ added: j.added ?? 0, at }, ...(prev?.history ?? [])] }));
      notify.ok(j.added ? `Sync complete · added ${j.added} new track${j.added === 1 ? '' : 's'}` : 'Sync complete · nothing new');
      if (j.added) {
        const detail = await queryClient.fetchQuery({
          queryKey: playlistKeys.detail(existingId),
          queryFn: ({ signal }) => fetchPlaylistDetail(adminFetch, existingId, signal),
        });
        const loaded = detail.entries.map(rowToDraft);
        // The server appended to the saved playlist; an unsaved reshuffle of
        // the deck would be lost under it, so it is kept and the new tracks
        // are added to its end instead.
        if (dirty) {
          const have = new Set(tracks.map(t => t.id));
          edit(prev => [...prev, ...loaded.filter(t => !have.has(t.id))]);
        } else {
          setDeck({ tracks: loaded, past: [], future: [] });
          setSavedSig(deckSignature(name, loaded));
        }
      }
    } catch (err) {
      notify.err(playlistWriteError(err, 'sync failed'));
    }
  }, [existingId, syncing, syncPlaylistMutation, queryClient, adminFetch, dirty, tracks, edit, name]);

  // ---- render ----------------------------------------------------------------

  const showResult = view === 'result' && tracks.length > 0;
  const showEmpty = view === 'empty' || (view === 'result' && tracks.length === 0);
  const saveDisabled = !showResult || saving;
  const swapIndex = swapFor ? rowIds.indexOf(swapFor) : -1;
  const deckIds = useMemo(() => tracks.map(t => t.id), [tracks]);

  const replaceDialog = (
    <V3AlertDialog
      open={!!pendingReplace}
      onOpenChange={open => { if (!open) setPendingReplace(null); }}
      title="Replace the unsaved set?"
      description={`“${name.trim() || 'Untitled set'}” has ${tracks.length} track${tracks.length === 1 ? '' : 's'} that ${existingId ? 'differ from the saved playlist' : 'were never saved'}. Opening something else discards them.`}
      confirmLabel="discard and continue"
      cancelLabel="keep editing"
      danger
      onConfirm={() => { pendingReplace?.run(); setPendingReplace(null); }}
    />
  );

  if (screen === 'crate') {
    return (
      <div className="min-w-0">
        <Crate
          adminFetch={adminFetch}
          enabled={queryEnabled}
          draft={dirty ? { name, tracks: tracks.length, at: draftAt.current } : null}
          onOpen={p => { if (opening) return; guard(() => { void loadPlaylist(p); }); }}
          onNew={preset => guard(() => startNew(preset))}
          onResumeDraft={() => setScreen('editor')}
          onDiscardDraft={() => setPendingReplace({ run: () => { startNew(); setScreen('crate'); } })}
          onDeleted={id => {
            // The deck keeps the tracks as an unsaved draft; only the server tie is gone.
            if (existingId === id) {
              setExistingId(undefined); setKeepInSync(false); setSyncInfo(null);
              setUsedBy([]); setRestoredFrom(null); setSavedSig(null);
            }
          }}
        />
        {replaceDialog}
      </div>
    );
  }

  return (
    <div className="min-w-0">
      <div ref={frameRef} className="flex min-w-0 flex-col border border-ink bg-[var(--card-bg)] lg:h-[calc(100dvh-146px)] lg:min-h-[480px] lg:flex-row">

        <RecipeRail
          adminFetch={adminFetch}
          queryEnabled={queryEnabled}
          control={recipeControl}
          values={recipeValues}
          seedArtist={seedArtist}
          onSeedArtist={setSeedArtist}
          moodOptions={moodOptions}
          generating={generating}
          hasIntent={hasIntent}
          hasTracks={tracks.length > 0}
          restoredFrom={restoredFrom}
          onPreset={preset => {
            for (const [key, value] of Object.entries(preset.values)) {
              recipeForm.setValue(key as keyof RecipeFormValues, value as never, { shouldDirty: true });
            }
          }}
          onReset={() => { recipeForm.reset(RECIPE_DEFAULTS); setSeedArtist(''); }}
          onGenerate={mode => { void generate(mode); }}
        />

        <section className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex flex-none flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-ink bg-bar px-4 pt-1.5 pb-2.5 sm:px-6">
            <Button variant="solid" size="sm" className="h-8" onClick={() => setScreen('crate')} title="back to every playlist · this set is kept">
              <ArrowLeft data-icon="inline-start" />All playlists
            </Button>
            <input
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder="Untitled set"
              aria-label="Playlist name"
              maxLength={PLAYLIST_NAME_MAX}
              className="min-w-0 flex-1 basis-full border-b border-transparent bg-transparent py-0.5 text-[22px] font-extrabold tracking-[-0.02em] text-ink outline-none placeholder:text-muted/50 hover:border-separator-soft focus:border-[var(--accent)] sm:basis-0"
            />
            <div className="flex flex-none items-center gap-1.5">
              {dirty && (
                <span className="mr-1 flex items-center gap-1.5 font-mono text-[10px] font-bold tracking-[0.1em] text-vermilion uppercase" title="kept in this browser until you save">
                  <span className="inline-block size-1.5 rounded-full bg-[var(--accent)]" />unsaved
                </span>
              )}
              <IconBtn onClick={doUndo} disabled={!deck.past.length} title="Undo (Ctrl+Z)"><Undo2 className="size-4" /></IconBtn>
              <IconBtn onClick={doRedo} disabled={!deck.future.length} title="Redo (Ctrl+Shift+Z)"><Redo2 className="size-4" /></IconBtn>
              <Button variant="accent" size="sm" className="h-8" disabled={saveDisabled} onClick={openSave} title="save this set">
                <Save data-icon="inline-start" />{existingId ? 'Update' : 'Save'}
              </Button>
            </div>
          </div>

          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">

            {showResult && (
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="flex-none border-b border-separator-soft px-4 pt-2 pb-2.5 sm:px-6">
                  {description && (
                    <p className="mb-1.5 line-clamp-1 text-[13px] text-muted italic" title={description}>{description}</p>
                  )}
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-ink">
                    {poolSize !== null && (usedFallback ? (
                      <Chip>▲ Fallback</Chip>
                    ) : (
                      <Chip accent>✦ AI-curated</Chip>
                    ))}
                    <span><b>{tracks.length}</b> tracks</span>
                    <span className="text-separator-strong">/</span>
                    <span><b>{fmtRun(totalSec)}</b></span>
                    {avgBpm != null && (
                      <>
                        <span className="text-separator-strong">/</span>
                        <span title="mean tempo of the tracks the station has measured">~<b>{avgBpm}</b> bpm</span>
                      </>
                    )}
                    {stats.mean != null && (
                      <>
                        <span className="text-separator-strong">/</span>
                        <span title={`mean mix fit across ${stats.scored} scored seam${stats.scored === 1 ? '' : 's'}, out of 5`}>
                          flow <b>{stats.mean.toFixed(1)}</b>
                          {stats.rough > 0 && <span className="text-vermilion"> · {stats.rough} rough seam{stats.rough === 1 ? '' : 's'}</span>}
                        </span>
                      </>
                    )}
                    {poolSize !== null && (
                      <>
                        <span className="text-separator-strong">/</span>
                        <span className="text-muted">{poolVerb} {chosenCount} from {poolSize} in pool</span>
                      </>
                    )}
                    {(reasons.length > 0 || usedFallback) && (
                      <button
                        type="button"
                        onClick={() => setCaveatsOpen(v => !v)}
                        className={cn(
                          'flex items-center gap-1 border px-1.5 py-px text-[10px] font-bold uppercase transition',
                          caveatsOpen ? 'border-ink text-ink' : 'border-separator-strong text-muted hover:border-ink hover:text-ink',
                        )}
                      >
                        △ {usedFallback ? 'no-AI details' : `${reasons.length} caveat${reasons.length === 1 ? '' : 's'}`}
                        {caveatsOpen ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
                      </button>
                    )}
                    {existingId && (keepInSync || syncInfo) && (
                      <span className="flex items-center gap-2 text-muted">
                        <span className="text-separator-strong">/</span>
                        <button
                          type="button"
                          onClick={() => setHistoryOpen(v => !v)}
                          disabled={!syncInfo?.history.length}
                          className="underline-offset-2 enabled:hover:text-ink enabled:hover:underline"
                          title={syncInfo?.history.length ? 'show past syncs' : undefined}
                        >
                          synced {syncInfo?.lastSyncedAt ? relTime(syncInfo.lastSyncedAt) : '· not yet'}
                        </button>
                        <button
                          type="button"
                          onClick={() => { void syncNow(); }}
                          disabled={syncing}
                          title="check the library for new matches now"
                          className="flex items-center gap-1 border border-separator-strong px-1.5 py-px text-[10px] font-bold uppercase transition hover:border-ink hover:text-ink disabled:opacity-40"
                        >
                          <RefreshCw className={cn('size-3', syncing && 'animate-spin')} />
                          {syncing ? 'syncing…' : 'sync now'}
                        </button>
                      </span>
                    )}
                    {usedBy.length > 0 && (
                      <span className="flex items-center gap-1.5 text-muted">
                        <span className="text-separator-strong">/</span>
                        on {usedBy.map(s => s.name).join(', ')}
                      </span>
                    )}
                  </div>
                </div>

                {caveatsOpen && (reasons.length > 0 || usedFallback) && (
                  <div className="flex-none border-b border-separator-soft bg-ink-soft px-4 py-2 font-mono text-[11px] leading-[1.6] text-muted sm:px-6">
                    {usedFallback && (
                      <div className="font-bold text-vermilion">
                        arranged without AI — the curation model was unreachable, so this set was ordered by rules (energy + relevance). Regenerate to retry the curator.
                      </div>
                    )}
                    {reasons.map((r, i) => <div key={i}>· {r}</div>)}
                  </div>
                )}

                {historyOpen && syncInfo && syncInfo.history.length > 0 && (
                  <div className="flex-none border-b border-separator-soft bg-ink-soft px-4 py-2 font-mono text-[11px] leading-[1.6] text-muted sm:px-6">
                    <div className="font-bold text-ink">Past syncs · up to {perSyncCap} new tracks each</div>
                    {syncInfo.history.map((h, i) => (
                      <div key={`${h.at}-${i}`}>
                        · {new Date(h.at).toLocaleString()} — {h.added ? `added ${h.added}` : 'nothing new'}
                      </div>
                    ))}
                  </div>
                )}

                <EnergyGraph
                  tracks={tracks}
                  arc={recipeValues.arc}
                  open={graphOpen}
                  onToggle={() => setGraphOpen(v => !v)}
                  onBarClick={jumpToRow}
                  bpms={bpms}
                  seams={seams}
                />

                <div className="relative flex flex-none flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-separator-soft px-4 py-2 sm:px-6">
                  {selectedIndexes.length > 0 ? (
                    <>
                      <span className="font-mono text-[11px] font-bold text-ink">{selectedIndexes.length} selected</span>
                      <Button variant="secondary" size="sm" className="h-7" onClick={removeSelected}>
                        <X data-icon="inline-start" />Remove
                      </Button>
                      <Button variant="ghost" size="sm" className="h-7" onClick={() => setSelected(new Set(rowIds))}>Select all</Button>
                      <Button variant="ghost" size="sm" className="h-7" onClick={clearSelection}>Clear</Button>
                    </>
                  ) : (
                    <>
                      <label className="flex min-w-[180px] flex-1 items-center gap-2.5">
                        <Search className="size-4 flex-none text-muted" />
                        <input
                          value={addQuery}
                          onChange={e => setAddQuery(e.target.value)}
                          placeholder="Add any track from your library…"
                          aria-label="Add a track"
                          className="w-full bg-transparent text-sm text-ink outline-none placeholder:text-muted/60 focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                        />
                      </label>
                      <div className="flex flex-none items-center gap-1.5">
                        {dupeIds.size > 0 && (
                          <Button variant="secondary" size="sm" className="h-7" onClick={() => edit(dedupe)} title="keep the first of each repeated track">
                            Remove duplicates
                          </Button>
                        )}
                        <Button
                          variant="secondary"
                          size="sm"
                          className="h-7"
                          disabled={arranging || tracks.length < 3}
                          onClick={() => { void arrange(); }}
                          title="reorder so neighbours mix: tempo and key first, then the energy arc on the left"
                        >
                          <Sparkles data-icon="inline-start" />{arranging ? 'Arranging…' : 'Arrange for flow'}
                        </Button>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="sm" className="h-7" disabled={tracks.length < 2}>
                              <ListFilter data-icon="inline-start" />Sort
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            {SORTS.map(s => (
                              <DropdownMenuItem key={s.id} onSelect={() => sortBy(s.id)}>{s.label}</DropdownMenuItem>
                            ))}
                          </DropdownMenuContent>
                        </DropdownMenu>
                        <IconBtn onClick={() => { void copyTracklist(); }} title="Copy the tracklist as text">
                          <ClipboardCopy className="size-4" />
                        </IconBtn>
                      </div>
                    </>
                  )}
                  {addResults && addResults.length > 0 && selectedIndexes.length === 0 && (
                    <div className="absolute top-full right-4 left-4 z-30 max-h-64 overflow-auto border border-ink bg-bg shadow-drawer sm:right-6 sm:left-6">
                      {addResults.map(s => (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => addTrack(s)}
                          className="flex w-full items-center justify-between gap-2 border-b border-separator-soft px-[11px] py-2 text-left last:border-b-0 hover:bg-ink-soft"
                        >
                          <span className="min-w-0">
                            <span className="block truncate text-[13px]">{s.title}</span>
                            <span className="block truncate font-mono text-[10px] text-muted">{s.artist}{s.album ? ` · ${s.album}` : ''}</span>
                          </span>
                          <Plus className="size-3.5 flex-none text-muted" />
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <ScrollArea ref={listRef} className="flex-1">
                  <div className="pb-8">
                    <DndContext
                      sensors={sensors}
                      collisionDetection={closestCenter}
                      modifiers={[restrictToVerticalAxis]}
                      onDragEnd={onDragEnd}
                      accessibility={{ announcements }}
                    >
                      <SortableContext items={rowIds} strategy={verticalListSortingStrategy}>
                        {tracks.map((t, i) => {
                          const uid = uidOf(t);
                          return (
                            <TrackRow
                              key={uid}
                              id={uid}
                              track={t}
                              index={i}
                              total={tracks.length}
                              duplicate={dupeIds.has(t.id)}
                              hot={hotRow === i}
                              selected={selected.has(uid)}
                              startSec={starts[i] ?? 0}
                              // With nothing measured there is no seam to show: forty "not
                              // scored" marks say one thing forty times.
                              seam={i < tracks.length - 1 && flow && stats.scored > 0 ? (seams[i] ?? null) : undefined}
                              bpm={bpmAt(i)}
                              musicalKey={keyAt(i)}
                              previewStatus={previewStatusOf(t.id)}
                              swapOpen={swapFor === uid}
                              onSelect={select}
                              onPreview={startPreview}
                              onSwap={() => setSwapFor(cur => (cur === uid ? null : uid))}
                              onMove={move}
                              onRemove={removeRow}
                            >
                              {swapFor === uid && swapIndex === i && (
                                <SwapPanel
                                  adminFetch={adminFetch}
                                  track={t}
                                  afterId={tracks[i - 1]?.id ?? ''}
                                  exclude={deckIds}
                                  previewStatusOf={previewStatusOf}
                                  onPreview={startPreview}
                                  onUse={next => {
                                    edit(prev => prev.map((row, at) => (at === i ? next : row)));
                                    setSwapFor(null);
                                  }}
                                  onClose={() => setSwapFor(null)}
                                />
                              )}
                            </TrackRow>
                          );
                        })}
                      </SortableContext>
                    </DndContext>
                  </div>
                </ScrollArea>

                {previewing && player && (
                  <div className="flex-none border-t border-ink bg-bar px-4 py-2 sm:px-6">
                    <div className="mb-1 truncate font-mono text-[10px] text-muted">
                      previewing <b className="text-ink">{previewing.title}</b>{previewing.artist ? ` · ${previewing.artist}` : ''}
                    </div>
                    <PreviewBar
                      track={{ id: previewing.id, title: previewing.title, artist: previewing.artist, duration: previewing.durationSec } as Track}
                      snap={preview}
                      player={player}
                    />
                  </div>
                )}
              </div>
            )}

            {showEmpty && (
              <div className="flex flex-1 items-center justify-center p-8 lg:p-10">
                <div className="w-full max-w-[520px]">
                  {/* The drawing every admin "nothing here yet" carries, in
                      construction lines: not built yet. */}
                  <EmptyArt kind="tapes" className="mb-4 w-[150px] max-w-full" />
                  <div className="mb-2.5 font-mono text-[10px] font-bold tracking-[0.2em] text-vermilion uppercase">New set</div>
                  <h2 className="mb-2.5 text-[26px] font-extrabold tracking-[-0.02em]">
                    Nothing in the set yet.
                  </h2>
                  <p className="mb-[26px] text-sm leading-[1.55] text-muted">
                    The station reads its music library and returns an ordered set you can hear, reshape by hand and save.
                  </p>
                  <div className="grid gap-3">
                    <div className="flex gap-3.5 border border-ink p-4">
                      <div className="grid size-[26px] flex-none place-items-center border border-ink bg-[var(--accent)] font-mono text-xs font-bold text-white">1</div>
                      <div>
                        <div className="mb-0.5 text-sm font-bold">Describe a vibe, then Generate</div>
                        <div className="text-[13px] leading-[1.5] text-muted">Type a mood on the left or pick a starting point, add seeds and filters if you like, and let the curator assemble the set.</div>
                      </div>
                    </div>
                    <div className="border border-separator-strong p-4">
                      <div className="flex gap-3.5">
                        <div className="grid size-[26px] flex-none place-items-center border border-ink font-mono text-xs font-bold">2</div>
                        <div className="min-w-0 flex-1">
                          <div className="mb-0.5 text-sm font-bold">Or build it by hand</div>
                          <div className="mb-2.5 text-[13px] leading-[1.5] text-muted">Search the library and add tracks one at a time.</div>
                          <div className="relative">
                            <input
                              value={addQuery}
                              onChange={e => setAddQuery(e.target.value)}
                              placeholder="Add any track from your library…"
                              aria-label="Add a track"
                              className="w-full border border-separator-strong bg-field px-[11px] py-[9px] text-sm text-ink outline-none placeholder:text-muted/60 focus:border-ink"
                            />
                            {addResults && addResults.length > 0 && (
                              <div className="absolute z-20 max-h-64 w-full overflow-auto border border-t-0 border-ink bg-bg">
                                {addResults.map(s => (
                                  <button
                                    key={s.id}
                                    type="button"
                                    onClick={() => addTrack(s)}
                                    className="flex w-full items-center justify-between gap-2 border-b border-separator-soft px-[11px] py-2 text-left last:border-b-0 hover:bg-ink-soft"
                                  >
                                    <span className="min-w-0">
                                      <span className="block truncate text-[13px]">{s.title}</span>
                                      <span className="block truncate font-mono text-[10px] text-muted">{s.artist}{s.album ? ` · ${s.album}` : ''}</span>
                                    </span>
                                    <Plus className="size-3.5 flex-none text-muted" />
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {view === 'generating' && (
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="flex flex-none items-center justify-center gap-4 px-6 pt-10 pb-[26px]">
                  <div className="size-[34px] flex-none animate-spin rounded-full border-2 border-separator-strong border-t-[var(--accent)]" />
                  <div>
                    <div className="text-[20px] font-extrabold tracking-[-0.02em]">Assembling your set…</div>
                    <div className="mt-1 font-mono text-[11px] text-muted">Scanning candidate tracks · sequencing by energy arc</div>
                  </div>
                </div>
                <div className="flex-1 overflow-hidden px-4 sm:px-6">
                  <div className="grid gap-[9px]">
                    {[0, 1, 2, 3, 4].map(i => (
                      <div key={i} className="h-[60px] animate-pulse border border-separator-soft bg-ink-soft" />
                    ))}
                  </div>
                </div>
              </div>
            )}

            {view === 'nomatch' && (
              <div className="flex flex-1 items-center justify-center p-8 lg:p-10">
                <div className="max-w-[460px] text-center">
                  <div className="mb-2.5 font-mono text-[10px] font-bold tracking-[0.2em] text-muted uppercase">0 results</div>
                  <h2 className="mb-2.5 text-[24px] font-extrabold tracking-[-0.02em]">
                    Nothing matched this recipe.
                  </h2>
                  <p className="mb-[22px] text-sm leading-[1.55] text-muted">
                    The filters were too tight for your library. Try widening the era, allowing more moods or energy levels, turning off <span className="text-ink">Instrumental only</span>, or dropping a genre.
                  </p>
                  <Button variant="accent" className="h-10" onClick={() => { void generate(lastMode.current); }}>Try again</Button>
                </div>
              </div>
            )}

            {view === 'error' && (
              <div className="flex flex-1 items-center justify-center p-8 lg:p-10">
                <div className="w-full max-w-[480px]">
                  <V3Alert tone="error" title="generation failed">
                    {errorMsg || 'The request to the curation service failed.'} Your recipe is untouched. Try again in a moment.
                  </V3Alert>
                  <div className="mt-4 flex gap-2.5">
                    <Button variant="accent" className="h-10" onClick={() => { void generate(lastMode.current); }}>Retry</Button>
                    <Button variant="ghost" className="h-10" onClick={() => setView(tracks.length ? 'result' : 'empty')}>Back to the set</Button>
                  </div>
                </div>
              </div>
            )}
          </div>

        </section>
      </div>

      {replaceDialog}

      {saveOpen && <div aria-hidden className="screen-edges fixed inset-0 z-[79] bg-[rgba(20,18,14,0.42)]" />}
      {saveOpen && (
        <div
          // No role/tabIndex on the backdrop: `role="button"` would put a
          // full-viewport control ahead of the dialog's real controls. Escape is
          // handled at the document level.
          className="fixed inset-0 z-[80] flex items-start justify-center overflow-y-auto p-5 pt-16"
          // Only a click on the backdrop itself closes.
          onClick={e => { if (e.target === e.currentTarget) setSaveOpen(false); }}
        >
          <div
            ref={modalPanelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="pb-save-title"
            tabIndex={-1}
            className="w-full max-w-[480px] border border-ink bg-bg shadow-drawer outline-none"
          >
            <div className="flex items-center justify-between border-b border-ink bg-bar px-5 py-4">
              <div>
                <div className="font-mono text-[10px] font-bold tracking-[0.18em] text-muted uppercase">
                  {tracks.length} tracks · {fmtRun(totalSec)}
                </div>
                <h3 id="pb-save-title" className="mt-0.5 text-xl font-extrabold tracking-[-0.02em]">Save playlist</h3>
              </div>
              <IconBtn onClick={() => setSaveOpen(false)} title="close"><X className="size-4" /></IconBtn>
            </div>
            <div className="grid gap-4 px-5 py-[18px]">
              <TextField
                control={saveControl}
                name="name"
                label="Name"
                placeholder="Untitled set"
                description={`1–${PLAYLIST_NAME_MAX} characters`}
              />
              <TextareaField
                control={saveControl}
                name="comment"
                label="Description"
                rows={2}
                maxLength={PLAYLIST_COMMENT_MAX}
                placeholder="What this set is for"
                description="Saved with the playlist."
              />
              {existingId && (
                <Controller
                  control={saveControl}
                  name="saveMode"
                  render={({ field }) => (
                    <div className="grid gap-2">
                      {([
                        { id: 'overwrite' as const, label: 'Overwrite existing', hint: `updates “${name || saveNameValue || 'this playlist'}” in place` },
                        { id: 'create' as const, label: 'Create a new playlist', hint: 'leaves the original untouched' },
                      ]).map(opt => {
                        const on = field.value === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => field.onChange(opt.id)}
                            className={cn('flex items-center gap-[11px] border p-3 text-left', on ? 'border-[var(--accent)]' : 'border-separator-strong')}
                          >
                            <span className={cn('grid size-3.5 flex-none place-items-center rounded-full border', on ? 'border-[var(--accent)]' : 'border-separator-strong')}>
                              {on && <span className="size-[7px] rounded-full bg-[var(--accent)]" />}
                            </span>
                            <span>
                              <span className="block text-[13px] font-semibold">{opt.label}</span>
                              <span className="block font-mono text-[10px] text-muted">{opt.hint}</span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                />
              )}
              {creating && stores && (
                <Controller
                  control={saveControl}
                  name="store"
                  render={({ field }) => (
                    <div className="grid gap-2">
                      <Seg
                        aria-label="Where to keep it"
                        value={saveTo}
                        options={[
                          { id: 'station', label: 'On the station' },
                          ...(stores.server ? [{ id: 'server', label: 'On the music server' }] : []),
                        ]}
                        onChange={v => field.onChange(v)}
                      />
                      <p className="text-[12px] leading-[1.45] text-muted">
                        {saveTo === 'station'
                          ? 'Holds tracks from every library you play, and survives a change of music source. Your other music apps don’t see it.'
                          : 'Your other music apps see it too. It only holds tracks from its own library.'}
                        {!stores.server && ' This music source can’t save playlists.'}
                      </p>
                    </div>
                  )}
                />
              )}
              {saveTo === 'server' && <SwitchField
                control={saveControl}
                name="public"
                label="Visible to every user of the music server"
                description="Off keeps it to the station's own account, on a server with private playlists."
              />}
              <SwitchField
                control={saveControl}
                name="keepInSync"
                label="Keep in sync"
                description="Remembers the recipe on the left and appends new matching songs after library tagging."
              />
              {saveSyncValue && (
                <>
                  {!hasIntent && (
                    <p className="border border-[var(--accent)] px-2.5 py-2 font-mono text-[10px] leading-[1.5] text-vermilion">
                      The recipe on the left is empty, so there is nothing for sync to follow. {restoredFrom ? 'The recipe already stored for this playlist is kept.' : 'Add a vibe, a seed or a filter first, or this saves without sync.'}
                    </p>
                  )}
                  <TextField
                    control={saveControl}
                    name="perSyncCap"
                    label="New tracks per sync"
                    numeric
                    min={1}
                    max={PLAYLIST_SYNC_CAP_MAX}
                    description={`1–${PLAYLIST_SYNC_CAP_MAX} · the most one sync may append`}
                  />
                </>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-ink bg-bar px-5 py-3.5">
              <span className="font-mono text-[10px] text-muted">
                Then pin it to a show in <a href="/admin/shows" className="text-vermilion hover:text-ink">Shows</a> →
              </span>
              <div className="flex flex-none gap-2.5">
                <Button variant="ghost" className="h-10" onClick={() => setSaveOpen(false)}>Cancel</Button>
                <Button
                  variant="accent"
                  className="h-10"
                  disabled={saving || !saveForm.formState.isValid}
                  onClick={() => { void onSaveSubmit(); }}
                >
                  {saving ? 'Saving…' : 'Save playlist'}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
