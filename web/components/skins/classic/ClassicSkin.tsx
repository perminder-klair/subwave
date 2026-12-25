'use client';

// The reference consumer of the skin contract (see ../types.ts): everything
// here reads the core contexts; the shell owns the <audio> element, the root
// frame, and the toaster.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence } from 'motion/react';
import { toast } from 'sonner';
import { CalendarClock, History, Mic } from 'lucide-react';
import TopBar from './TopBar';
import CenterStage from './CenterStage';
import Waveform from './Waveform';
import { useVolumeNudge } from '../sharedHooks';
import TransportBar from './TransportBar';
import TuneInOverlay from './TuneInOverlay';
import DotRail from './DotRail';
import RecordStage from './RecordStage';
import CoverAmbient from './CoverAmbient';
import CoverZoom from './CoverZoom';
import { coverZoomDismissed, skinShortcutsDisabled } from './coverZoomPolicy';
import AmbientLyrics from './AmbientLyrics';
import CommandPalette, { type PlayerDrawer } from './CommandPalette';
import ShortcutsDialog from './ShortcutsDialog';
import TimelineDrawer from './drawers/TimelineDrawer';
import BoothDrawer from './drawers/BoothDrawer';
import RequestDrawer from './drawers/RequestDrawer';
import ScheduleDrawer from './drawers/ScheduleDrawer';
import { Sheet } from '@/components/ui/sheet';
import {
  usePlayerActions,
  usePlayerAudio,
  usePlayerFeed,
} from '@/components/player/PlayerCore';
import { useTuneInGate } from '@/components/player/useTuneInGate';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { useLyricsPreference, useTrackLyrics } from '@/components/skins/lyrics';
import { requestsClosedMessage } from '@/lib/requestsOpen';
import type { SkinProps } from '@/components/skins/types';
import type { QueueEntry, RequestResult } from '@/lib/types';
import { useCoverSrc } from '@/hooks/useCoverSrc';

const DRAWER_TITLES: Record<PlayerDrawer, string> = {
  timeline: 'Timeline',
  booth: 'Booth feed',
  request: 'Make a request',
  schedule: 'Schedule',
};


/** Focus mode is a listener's own preference, remembered per browser. */
const FOCUS_KEY = 'subwave:classic-focus';

// Hoisted so the DotRail counts memo below keeps stable element references —
// recreating these per render would defeat DotRail's React.memo.
const TIMELINE_ICON = <History size={18} strokeWidth={1.5} />;
const BOOTH_ICON = <Mic size={18} strokeWidth={1.5} />;
const SCHEDULE_ICON = <CalendarClock size={18} strokeWidth={1.5} />;

export default function ClassicSkin({ portalNode }: SkinProps) {
  const {
    nowPlaying, context, dj, activeShow, listeners, llmTokens,
    state, session, trackStartedAt, timezone, locale,
  } = usePlayerFeed();
  const boothFeed = session.messages;
  const { audioRef, tunedIn, status, volume, muted, offline, signal } = usePlayerAudio();
  const { tune, toggleMute, setVolume, submitRequest: coreSubmitRequest, pollRequest } =
    usePlayerActions();
  const { showOverlay, tuneInFromOverlay, handleTune } = useTuneInGate();

  // Normalise the feed's number | { current } | null shape to a plain count.
  const listenerCount =
    listeners == null ? null : typeof listeners === 'number' ? listeners : (listeners.current ?? null);

  // Same coverSrc shape as CenterStage so the extraction hits the controller's
  // cached proxy.
  const coverSubsonicId = nowPlaying?.subsonic_id ?? null;
  const coverSrc = useCoverSrc(coverSubsonicId);

  const [requestText, setRequestText] = useState('');
  const [requesterName, setRequesterName] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [drawer, setDrawer] = useState<PlayerDrawer | null>(null);
  // The enlarged cover (CoverZoom): the thumbnail it grows out of while open.
  const [zoomFrom, setZoomFrom] = useState<HTMLElement | null>(null);
  const openCover = useCallback((thumbnail: HTMLElement) => setZoomFrom(thumbnail), []);
  const closeCover = useCallback(() => setZoomFrom(null), []);

  // Stable handlers + counts for the memoized layout components, so a feed
  // update that doesn't touch them costs no re-render.
  const openSchedule = useCallback(() => setDrawer('schedule'), []);
  const openBooth = useCallback(() => setDrawer('booth'), []);
  const openTimeline = useCallback(() => setDrawer('timeline'), []);
  const upcomingCount = state.upcoming?.length ?? 0;
  const dotRailCounts = useMemo(
    () => ({
      timeline: upcomingCount || TIMELINE_ICON,
      booth: BOOTH_ICON,
      schedule: SCHEDULE_ICON,
    }),
    [upcomingCount],
  );
  // Queue head for CenterStage's "up next" tease, reduced to the two fields it
  // renders so the fresh array each /state poll doesn't re-render the stage.
  const nextTitle = state.upcoming?.[0]?.title;
  const nextArtist = state.upcoming?.[0]?.artist;
  const upNext = useMemo<QueueEntry | null>(
    () => (nextTitle ? { title: nextTitle, artist: nextArtist } : null),
    [nextTitle, nextArtist],
  );
  const [tickerOn, setTickerOn] = useState(true);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  // Nothing left to show (off air, no art), or a drawer or the palette opening
  // over it: the enlarged cover simply goes (coverZoomDismissed).
  useEffect(() => {
    if (coverZoomDismissed({ hasCover: !!coverSrc, offline, drawerOpen: drawer != null, paletteOpen })) setZoomFrom(null);
  }, [coverSrc, offline, drawer, paletteOpen]);

  // Lyrics show on the stage itself (AmbientLyrics), never in a drawer. The
  // operator's switch rides GET /state; within it, L toggles this listener's
  // own choice, and the stage makes room only while lines are showing.
  // One answer per track feeds both the stage and the lyrics settings that
  // the button beside the heart opens.
  const lyricsOn = state.lyrics?.enabled === true;
  const lyricsPref = useLyricsPreference();
  const [lyricsPresent, setLyricsPresent] = useState(false);
  const showLyrics = lyricsOn && lyricsPref.shown && !offline;
  const lyricsTrack = useTrackLyrics(showLyrics ? nowPlaying?.subsonic_id : null);
  const { toggle: flipLyrics } = lyricsPref;
  const toggleLyrics = useCallback(() => {
    toast(flipLyrics() ? 'Lyrics on' : 'Lyrics hidden', { duration: 1600 });
  }, [flipLyrics]);
  // Stable while nothing changes, for the memoized stage. The settings' own
  // switch shows what it did, so it needs no toast.
  const stageLyrics = useMemo(
    () => (lyricsOn ? { shown: lyricsPref.shown, onToggle: flipLyrics, track: lyricsTrack } : null),
    [lyricsOn, lyricsPref.shown, flipLyrics, lyricsTrack],
  );

  // Haptics live here rather than at each call site so every entry point
  // (DotRail, shortcut, palette, swipe-dismiss) feels the same.
  const prevDrawerRef = useRef<PlayerDrawer | null>(drawer);
  useEffect(() => {
    const prev = prevDrawerRef.current;
    prevDrawerRef.current = drawer;
    if (prev === drawer) return;
    if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
    if (prev == null && drawer != null) navigator.vibrate(8);
    else if (prev != null && drawer == null) navigator.vibrate(5);
    else navigator.vibrate(6);
  }, [drawer]);

  // Hydrate ticker preference from localStorage (avoids SSR hydration mismatch).
  useEffect(() => {
    try {
      const v = localStorage.getItem('subwave:ticker');
      if (v != null) setTickerOn(v === '1');
    } catch {}
  }, []);

  // Focus mode (RecordStage), hydrated the same way.
  const [focus, setFocus] = useState(false);
  useEffect(() => {
    try {
      if (localStorage.getItem(FOCUS_KEY) === '1') setFocus(true);
    } catch {}
  }, []);
  const toggleFocus = useCallback(() => {
    const next = !focus;
    setFocus(next);
    try { localStorage.setItem(FOCUS_KEY, next ? '1' : '0'); } catch {}
  }, [focus]);

  // One set of bars, two canvases: the band, and the glow inside the deck.
  const underglowRef = useRef<HTMLCanvasElement | null>(null);

  // Increments only on keyboard-driven adjusts (TransportBar pulses off it).
  // Knob drags must NOT tick it: the cells track the finger during a drag.
  const [volumePulse, setVolumePulse] = useState(0);
  const nudgeVolume = useVolumeNudge();
  const adjustVolume = (delta: number) => {
    nudgeVolume(delta);
    setVolumePulse(n => n + 1);
  };

  // Global keyboard shortcuts. Bare keys are suppressed while a text field
  // is focused or while the palette/help dialog owns input; ⌘K always works.
  useKeyboardShortcuts(
    {
      space: handleTune,
      k: handleTune,
      arrowup: () => adjustVolume(0.05),
      arrowdown: () => adjustVolume(-0.05),
      m: toggleMute,
      '1': () => setDrawer('timeline'),
      '2': () => setDrawer('booth'),
      '3': () => setDrawer('request'),
      '4': () => setDrawer('schedule'),
      ...(lyricsOn ? { l: toggleLyrics } : {}),
      f: toggleFocus,
      r: () => setDrawer('request'),
      '?': () => setShortcutsOpen(true),
      'mod+k': () => setPaletteOpen(o => !o),
    },
    { disabled: skinShortcutsDisabled({ paletteOpen, shortcutsOpen, coverOpen: zoomFrom != null }) },
  );

  // The controller returns a request id immediately; matching runs in the booth
  // and the drawer polls pollRequest() for the outcome.
  const submitRequest = async (): Promise<RequestResult | null> => {
    if (!requestText.trim() || isSubmitting) return null;
    setIsSubmitting(true);
    try {
      const data = await coreSubmitRequest(requestText.trim(), requesterName.trim());
      if (data.success) setRequestText('');
      return data;
    } catch {
      toast.error('Request failed. Is the controller up?');
      return { success: false, message: 'Network error.' };
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <>
      <CoverAmbient coverSrc={coverSrc} />

      <TopBar
        tunedIn={tunedIn}
        context={context}
        stationName={typeof dj?.station === 'string' ? dj.station : undefined}
        djName={typeof dj?.name === 'string' ? dj.name : undefined}
        activeShow={activeShow}
        onOpenSchedule={openSchedule}
        lyricsLive={showLyrics && lyricsPresent}
        focus={focus}
        onToggleFocus={toggleFocus}
      />

      {focus ? (
        <RecordStage
          nowPlaying={nowPlaying}
          trackStartedAt={trackStartedAt}
          tunedIn={tunedIn}
          offline={offline}
          coverSrc={coverSrc}
          djName={activeShow?.persona?.name || (typeof dj?.name === 'string' ? dj.name : undefined)}
          lyricsShown={showLyrics && lyricsPresent}
        />
      ) : (
        <CenterStage
          nowPlaying={nowPlaying}
          trackStartedAt={trackStartedAt}
          llmTokens={llmTokens}
          feed={boothFeed}
          djLineOn={tickerOn}
          boothBuddyOn={state.ui?.boothBuddy === true}
          offline={offline}
          upNext={upNext}
          lyricsShown={showLyrics && lyricsPresent}
          lyrics={stageLyrics}
          onOpenBooth={openBooth}
          onOpenTimeline={openTimeline}
          onOpenCover={openCover}
        />
      )}

      {showLyrics && (
        <AmbientLyrics
          track={lyricsTrack}
          trackStartedAt={trackStartedAt}
          focus={focus}
          onPresenceChange={setLyricsPresent}
        />
      )}

      <Waveform
        audioRef={audioRef}
        tunedIn={tunedIn}
        trackStartedAt={trackStartedAt}
        duration={nowPlaying?.duration ?? 0}
        underglowRef={underglowRef}
        hidden={focus}
      />

      {!focus && <DotRail counts={dotRailCounts} active={drawer} onSelect={setDrawer} />}

      <TransportBar
        tunedIn={tunedIn}
        status={status}
        onTune={tune}
        offline={offline}
        volume={volume}
        setVolume={setVolume}
        volumePulse={volumePulse}
        muted={muted}
        onToggleMute={toggleMute}
        latencyMs={signal.latencyMs}
        signalQuality={signal.quality}
        listeners={listenerCount}
        underglowRef={underglowRef}
      />

      <Sheet
        open={drawer != null}
        onOpenChange={(v: boolean) => { if (!v) setDrawer(null); }}
        title={drawer ? DRAWER_TITLES[drawer] : ''}
        container={portalNode}
      >
        {drawer === 'timeline' && (
          <TimelineDrawer upcoming={state.upcoming} history={state.history} />
        )}
        {drawer === 'booth'   && <BoothDrawer items={boothFeed} timezone={timezone} locale={locale} />}
        {drawer === 'request' && (
          <RequestDrawer
            requestText={requestText} setRequestText={setRequestText}
            requesterName={requesterName} setRequesterName={setRequesterName}
            isSubmitting={isSubmitting}
            onSubmit={submitRequest}
            onPoll={pollRequest}
            onClose={() => setDrawer(null)}
            nowPlaying={nowPlaying}
            context={context}
            closedMessage={requestsClosedMessage(state)}
          />
        )}
        {drawer === 'schedule' && <ScheduleDrawer activeShow={activeShow} context={context} />}
      </Sheet>

      {zoomFrom && coverSrc && !offline && (
        <CoverZoom
          src={coverSrc}
          title={nowPlaying?.title}
          artist={nowPlaying?.artist}
          album={nowPlaying?.album}
          origin={zoomFrom}
          onClosed={closeCover}
        />
      )}

      <AnimatePresence>
        {showOverlay && !offline && (
          <TuneInOverlay key="tune-in" onTune={tuneInFromOverlay} nowPlaying={nowPlaying} />
        )}
      </AnimatePresence>

      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        container={portalNode}
        tunedIn={tunedIn}
        muted={muted}
        onTune={handleTune}
        onOpenDrawer={setDrawer}
        onToggleMute={toggleMute}
        onShowShortcuts={() => setShortcutsOpen(true)}
        lyrics={lyricsOn}
        lyricsShown={lyricsPref.shown}
        onToggleLyrics={toggleLyrics}
        focus={focus}
        onToggleFocus={toggleFocus}
      />

      <ShortcutsDialog
        open={shortcutsOpen}
        onOpenChange={setShortcutsOpen}
        container={portalNode}
        lyrics={lyricsOn}
      />
    </>
  );
}
