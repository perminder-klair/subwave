'use client';

import { useEffect } from 'react';
import { ListMusic, Telescope, ArrowRight, AudioLines } from 'lucide-react';
import { useAdminAuth } from '../../lib/adminAuth';
import TaggingPanel from './LibraryTaggingPanel';
import { LibraryProvider, useLibrary } from './library/LibraryContext';
import { useLibraryUrlState } from './library/useLibraryUrlState';
import { useTaggerControls } from './library/useTaggerControls';
import BrowseTab from './library/tabs/BrowseTab';
import SearchTab from './library/tabs/SearchTab';
import EraReviewSection from './library/EraReviewSection';
import SceneVocabSection from './library/SceneVocabSection';
import TracksTab from './library/tabs/TracksTab';
import HistoryTabContainer from './library/tabs/HistoryTabContainer';
import BlockedTabContainer from './library/tabs/BlockedTabContainer';
import CatalogueTab from './library/tabs/CatalogueTab';
import MixesTab from './library/tabs/MixesTab';
import SuspectBpmTab from './library/tabs/SuspectBpmTab';
import { Tabs, TidySwitch, isTidyTab } from './library/Tabs';
import { AddToPlaylistBar } from './library/AddToPlaylistBar';

export default function LibraryPanel() {
  return <LibraryPanelInner />;
}

// Owns the Library feature boundary. Split from the body so every tab consumes
// the same LibraryProvider while useAdminAuth mirrors the shell's shared store.
function LibraryPanelInner() {
  const { adminFetch, needsAuth, hydrated } = useAdminAuth();
  return (
    <LibraryProvider adminFetch={adminFetch} ready={hydrated && !needsAuth}>
      <LibraryBody />
    </LibraryProvider>
  );
}

function LibraryBody() {
  const { clearSelection, selected, playlists, plBusy, addSelectedToPlaylist } = useLibrary();

  // Tab, browse filters and the search query live in the query string; the
  // hook owns the restore-on-mount and write-back effects.
  const {
    tab, setTab, trackMode, setTrackMode,
    moods, setMoods, energy, setEnergy, vocal, setVocal, genre, setGenre,
    yearFrom, setYearFrom, yearTo, setYearTo, q, setQ, sort, setSort,
    searchQuery, setSearchQuery, searchMode, setSearchMode,
    restored: urlRestored,
  } = useLibraryUrlState();

  const tag = useTaggerControls();

  // A lean analyzer can't serve sound search, so fall back to metadata mode —
  // the toggle that would switch back is hidden in that case.
  useEffect(() => {
    if (tag.coverage && tag.coverage.soundSearchAvailable !== true && searchMode === 'sound') {
      setSearchMode('library');
    }
  }, [tag.coverage, searchMode, setSearchMode]);

  // Selection is per-view: ids from another tab would be invisible, and
  // "Add 12" with 9 off-screen rows is a foot-gun. Lives here rather than in
  // the provider because only the panel knows the tab changed.
  useEffect(() => { clearSelection(); }, [tab, clearSelection]);

  // The figures the tab strip shows beside a name. Only what waits on the
  // operator is an alert; the never-play total is just a size.
  const overview = tag.coverage?.overview;
  const tabCounts = {
    tracks: { n: tag.remaining ?? 0, alert: true, label: 'need tags' },
    era: { n: overview?.attention.eraAlbums ?? 0, alert: true, label: 'albums to review' },
    blocked: { n: overview?.blocked.total ?? 0, label: 'tracks never play' },
  };

  return (
    // grid-cols-1: the implicit `auto` track is sized by min-content, so a
    // doorway card's un-shrinkable copy blew the column past a phone viewport.
    <div className="grid grid-cols-1 gap-5">
      {/* On a phone the library doors are one row of icon + name, so the page starts
          with the library and not with the way out of it. */}
      <div className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-1 sm:gap-3 lg:grid-cols-4">
        <a href="/admin/library/sub-flow" className="group flex min-w-0 items-center gap-3.5 border border-ink bg-bg p-3.5 transition-colors hover:bg-ink-soft max-sm:flex-col max-sm:gap-2 max-sm:px-1.5 max-sm:py-3 max-sm:text-center">
          <span className="grid size-9 flex-none place-items-center border border-ink bg-[var(--accent)] text-white"><AudioLines size={18} /></span>
          <span className="min-w-0 flex-1"><span className="block text-sm font-bold text-ink max-sm:text-xs">Flows</span><span className="hidden font-mono text-[10px] text-muted sm:block">Keep album tracks together</span></span>
          <ArrowRight className="size-4 flex-none text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-ink max-sm:hidden" />
        </a>
        <a href="/admin/library/stems" className="group flex min-w-0 items-center gap-3.5 border border-ink bg-bg p-3.5 transition-colors hover:bg-ink-soft max-sm:flex-col max-sm:gap-2 max-sm:px-1.5 max-sm:py-3 max-sm:text-center">
          <span className="grid size-9 flex-none place-items-center border border-ink bg-[var(--accent)] text-white"><AudioLines size={18} /></span>
          <span className="min-w-0 flex-1"><span className="block text-sm font-bold text-ink max-sm:text-xs">Stems</span><span className="hidden font-mono text-[10px] text-muted sm:block">Stem Blend · Stem Beats · transition data</span></span>
          <ArrowRight className="size-4 flex-none text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-ink max-sm:hidden" />
        </a>
        <a
          href="/admin/playlists"
          className="group flex min-w-0 items-center gap-3.5 border border-ink bg-bg p-3.5 transition-colors hover:bg-ink-soft max-sm:flex-col max-sm:gap-2 max-sm:px-1.5 max-sm:py-3 max-sm:text-center"
        >
          <span className="grid size-9 flex-none place-items-center border border-ink bg-[var(--accent)] text-white">
            <ListMusic size={18} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-bold text-ink max-sm:text-xs">Playlist Builder</span>
            <span className="hidden font-mono text-[10px] text-muted sm:block">
              describe a vibe → an ordered set · edit by hand · save to your music server
            </span>
          </span>
          <ArrowRight className="size-4 flex-none text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-ink max-sm:hidden" />
        </a>
        <a
          href="/observatory"
          className="group flex min-w-0 items-center gap-3.5 border border-ink bg-bg p-3.5 transition-colors hover:bg-ink-soft max-sm:flex-col max-sm:gap-2 max-sm:px-1.5 max-sm:py-3 max-sm:text-center"
        >
          <span className="grid size-9 flex-none place-items-center border border-ink bg-ink text-bg">
            <Telescope size={18} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-bold text-ink max-sm:text-xs">Observatory</span>
            <span className="hidden font-mono text-[10px] text-muted sm:block">
              fly the library as a starfield — moods, clusters, outliers
            </span>
          </span>
          <ArrowRight className="size-4 flex-none text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-ink max-sm:hidden" />
        </a>
      </div>

      <TaggingPanel
        coverage={tag.coverage}
        libStats={tag.libStats}
        tagger={tag.tagger}
        batch={tag.batch}
        setBatch={tag.setBatch}
        busy={tag.busy}
        logOpen={tag.logOpen}
        setLogOpen={tag.setLogOpen}
        onStart={tag.startTagger}
        onStop={tag.stopTagger}
        onRescan={tag.rescanTagger}
        onReconcile={tag.reconcile}
        onConfirmPrune={tag.confirmPrune}
        pruning={tag.pruning}
        onCountLibrary={tag.countLibrary}
        onOpenTab={setTab}
        musicServerUrl={tag.musicServerUrl}
        countingLibrary={tag.countingLibrary}
        onMarkStaleSound={tag.markStaleSound}
        markingStaleSound={tag.markingStaleSound}
        onReset={tag.resetLibrary}
        audioEnabled={tag.audioEnabled}
        onToggleAudio={tag.toggleAudio}
        onAnalyzeAudio={tag.analyzeAudio}
        vocalEnabled={tag.vocalEnabled}
        discogsTagsOn={tag.discogsTagsOn}
        onToggleVocal={tag.toggleVocal}
        onVocalBackfill={tag.vocalBackfill}
        wholeFileEnabled={tag.wholeFileEnabled}
        wholeFileLocked={tag.wholeFileLocked}
        onToggleWholeFile={tag.toggleWholeFile}
        quietEnabled={tag.quietEnabled}
        quietMinutes={tag.quietMins}
        onToggleQuiet={tag.toggleQuiet}
        onQuietMinutes={tag.saveQuietMinutes}
        budgetMode={tag.budgetMode}
        llmLabel={tag.llmLabel}
        embedLabel={tag.embedLabel}
        failures={tag.failures}
        onLoadFailures={tag.loadFailures}
        onClearFailures={tag.clearFailures}
      />

      <Tabs tab={tab} setTab={setTab} counts={tabCounts} />

      <div className="lib-tabpanel" role="tabpanel" aria-label={tab}>
      {isTidyTab(tab) && <TidySwitch tab={tab} setTab={setTab} counts={tabCounts} />}

      {tab === 'browse' && (
        <BrowseTab
          moods={moods} setMoods={setMoods}
          energy={energy} setEnergy={setEnergy}
          vocal={vocal} setVocal={setVocal}
          genre={genre} setGenre={setGenre}
          yearFrom={yearFrom} setYearFrom={setYearFrom}
          yearTo={yearTo} setYearTo={setYearTo}
          q={q} setQ={setQ}
          sort={sort} setSort={setSort}
          libStats={tag.libStats}
        />
      )}

      {tab === 'search' && (
        <SearchTab
          searchQuery={searchQuery} setSearchQuery={setSearchQuery}
          searchMode={searchMode} setSearchMode={setSearchMode}
          urlRestored={urlRestored}
        />
      )}

      {(tab === 'albums' || tab === 'artists') && <CatalogueTab mode={tab} />}

      {tab === 'mixes' && <MixesTab />}

      {tab === 'suspect-bpm' && <SuspectBpmTab />}
      {tab === 'era' && <EraReviewSection />}

      {tab === 'genres' && <SceneVocabSection />}

      {tab !== 'blocked' && tab !== 'history' && tab !== 'genres' && selected.size > 0 && (
        <AddToPlaylistBar
          count={selected.size}
          playlists={playlists}
          busy={plBusy}
          onAdd={addSelectedToPlaylist}
          onClear={clearSelection}
        />
      )}

      {tab === 'blocked' && <BlockedTabContainer />}

      {tab === 'history' && <HistoryTabContainer />}

      {tab === 'tracks' && (
        <TracksTab
          trackMode={trackMode}
          setTrackMode={setTrackMode}
          remaining={tag.remaining}
          onTagAll={() => tag.startTagger()}
          taggerRunning={!!tag.tagger?.running}
          taggerBusy={tag.busy}
        />
      )}
      </div>

    </div>
  );
}
