'use client';

// The hook siblings of shared.ts (which stays pure derivations). Everything
// here reads only the core contexts, per the skin contract (see types.ts);
// wording and layout stay with each skin.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { useReducedMotion } from 'motion/react';
import { usePlayerActions, usePlayerFeed } from '@/components/player/PlayerCore';
import { useLiteMode } from '@/hooks/useLiteMode';
import { isRefusedOutcome } from '@/lib/request-outcome';
import { requestsClosedMessage } from '@/lib/requestsOpen';
import { lastVoiceLine, voiceOnAirMs } from './shared';
import { crossfadeSettled, crossfadeStart, crossfadeTo, type Crossfade } from './crossfade';
import { fitSvgTexts } from './svgTextFit';
import { sayDeviceVolume } from './useDial';
import { useIsIOS } from '@/lib/hooks';

/** Whether a skin may run a JS-driven (motion) transition right now. Lite
 *  mode's `animation: none !important` reaches only CSS keyframes, so a skin
 *  that skips this gate stops honouring the low-power toggle.
 *
 *  Reduced motion is not this hook's job: MotionConfig's reducedMotion="user"
 *  drops transforms app-wide. It preserves opacity-only transitions, so those
 *  must also call useReducedMotion() (Subamp's LCD latch did, before Glass replaced it). */
export function useSkinMotion(): boolean {
  const { lite } = useLiteMode();
  return !lite;
}

/** True when a skin that runs its own JS motion (a rAF loop, a timeout chain)
 *  must stand it down and paint a still frame: lite mode, through
 *  useSkinMotion, or reduced motion, which no media query can reach inside a
 *  JS loop. */
export function useSkinCalm(): boolean {
  const reduced = useReducedMotion();
  const motion = useSkinMotion();
  return !motion || !!reduced;
}

// Poll cadence + give-up window for a submitted request's outcome. Past the
// deadline the accepted line stands.
const POLL_INTERVAL_MS = 1500;
const POLL_DEADLINE_MS = 60_000;

/** Copy for a request slip's three outcomes, when the controller doesn't
 *  supply its own line — each skin keeps its own voice. */
export interface RequestSlipCopy {
  /** Accepted, no ack line from the controller. */
  sent: string;
  /** Refused, no message from the controller. */
  refused: string;
  /** The network call itself failed. */
  failed: string;
}

/** How a submitted request ended, for skins that word success and refusal
 *  differently. Upgrades along with `ack` when the booth resolves the pick. */
export type RequestOutcome = 'sent' | 'refused' | 'failed';

export interface RequestSlip {
  text: string;
  setText: (v: string) => void;
  /** Optional "from" name (#1347); a skin that renders no field never calls
   *  setName and the request goes up unsigned. Deliberately not cleared by
   *  send(), so it carries to the next request in the session. */
  name: string;
  setName: (v: string) => void;
  /** Outcome line to show in place of the form, or null while composing.
   *  Upgrades in place once the pick resolves. */
  ack: string | null;
  /** What `ack` reports, null alongside it. */
  outcome: RequestOutcome | null;
  /** Clear the ack and return to the form. Cancels any in-flight polling. */
  reset: () => void;
  sending: boolean;
  /** Submit the current text, or `text` when a skin keeps its own (Cipher's
   *  tape). No-op while empty or already sending, and while closed. */
  send: (text?: string) => Promise<void>;
  /** Requests are closed on the station right now (lib/requestsOpen.ts):
   *  `ack` already carries the reason and `outcome` reads 'refused', so a skin
   *  that shows its ack in place of the form says so before anyone types.
   *  A skin hides its "send another" control while this holds. */
  closed: boolean;
}

/** The shared request-slip state machine: compose → send → show the
 *  controller's ack (or the skin's fallback copy) → reset. */
export function useRequestSlip(copy: RequestSlipCopy): RequestSlip {
  const { submitRequest, pollRequest } = usePlayerActions();
  const closedMessage = requestsClosedMessage(usePlayerFeed().state);
  const [text, setText] = useState('');
  const [name, setName] = useState('');
  const [ack, setAck] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<RequestOutcome | null>(null);
  const [sending, setSending] = useState(false);

  // Poll lifecycle held in refs so reset()/unmount can stop an in-flight loop
  // before a late tick setAck()s onto a torn-down slip.
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollStopRef = useRef(false);
  const stopPolling = useCallback(() => {
    pollStopRef.current = true;
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);
  useEffect(() => stopPolling, [stopPolling]);

  const startPolling = (requestId: string) => {
    pollStopRef.current = false;
    const deadline = Date.now() + POLL_DEADLINE_MS;
    const tick = async () => {
      if (pollStopRef.current) return;
      if (Date.now() > deadline) return;
      const data = await pollRequest(requestId);
      if (pollStopRef.current) return;
      if (data?.status === 'resolved') {
        const t = data.track;
        const pos =
          typeof data.queuePosition === 'number' && data.queuePosition > 0
            ? ` — #${data.queuePosition} in the queue`
            : '';
        const refused = isRefusedOutcome(data.outcome);
        const identity = t?.title ? `“${t.title}”${t.artist ? ` by ${t.artist}` : ''}` : '';
        setAck([data.ack || (identity ? `Lining up ${identity}${pos}.` : copy.sent), data.ack && identity ? identity : ''].filter(Boolean).join(' '));
        setOutcome(refused ? 'refused' : 'sent');
        return;
      }
      if (data?.status === 'failed') {
        setAck(data.message || copy.refused);
        setOutcome('refused');
        return;
      }
      if (data?.status === 'unknown') return;
      // pending, or a transient network null — keep polling.
      pollTimerRef.current = setTimeout(tick, POLL_INTERVAL_MS);
    };
    pollTimerRef.current = setTimeout(tick, POLL_INTERVAL_MS);
  };

  const send = async (override?: string) => {
    const trimmed = (override ?? text).trim();
    if (!trimmed || sending || closedMessage) return;
    stopPolling();
    setSending(true);
    try {
      const res = await submitRequest(trimmed, name.trim());
      setAck(res.success ? (res.ack || copy.sent) : (res.message || copy.refused));
      setOutcome(res.success ? 'sent' : 'refused');
      if (res.success) {
        setText('');
        // The match runs in the booth, so poll for the real pick and upgrade
        // the ack to the answer.
        if (res.requestId) startPolling(res.requestId);
      }
    } catch {
      setAck(copy.failed);
      setOutcome('failed');
    } finally {
      setSending(false);
    }
  };

  const reset = useCallback(() => {
    stopPolling();
    setAck(null);
    setOutcome(null);
  }, [stopPolling]);
  // Closing clears the slip, so the answer to a request sent before the close
  // never resurfaces when requests reopen: the form comes back empty. A send
  // still in flight finishes first, then is cleared.
  useEffect(() => {
    if (closedMessage && !sending) reset();
  }, [closedMessage, sending, reset]);
  // Closed wins over a finished slip too: an answer to an earlier request is
  // stale once the station has closed, and the form must not come back.
  if (closedMessage && !sending) {
    return { text, setText, name, setName, ack: closedMessage, outcome: 'refused', reset, sending, send, closed: true };
  }
  return { text, setText, name, setName, ack, outcome, reset, sending, send, closed: false };
}

export interface TrackLike {
  /** Likes are enabled on this station AND a likeable track is on air (jingles
   *  and spoken segments carry no id). Skins hide the heart when false. */
  available: boolean;
  /** This listener already liked the current airing (server-side dedup — no
   *  account, keyed on a hash of the connection). */
  liked: boolean;
  /** Total likes for the current song, all airings. */
  count: number;
  pending: boolean;
  /** Like the current track. No-op while unavailable, pending, or liked. */
  like: () => Promise<void>;
}

/** The heart button's state machine (#991). Wording and iconography stay with
 *  each skin. */
export function useTrackLike(): TrackLike {
  const { likeCurrent, likeStatus } = usePlayerActions();
  const feed = usePlayerFeed();
  const songId = feed.nowPlaying?.subsonic_id || null;

  // enabled starts false ("unknown") so stations with likes off never flash a
  // heart; the first status fetch flips it on.
  const [enabled, setEnabled] = useState(false);
  const [state, setState] = useState<{ songId: string | null; liked: boolean; count: number }>({
    songId: null,
    liked: false,
    count: 0,
  });
  const [pending, setPending] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setState({ songId, liked: false, count: 0 });
    if (!songId) return;
    likeStatus(songId).then(st => {
      if (cancelled || !st) return;
      setEnabled(st.enabled !== false);
      // Only apply if the answer is about the track we asked for; a status
      // racing a track change paints the wrong liked-state.
      if (st.songId && st.songId !== songId) return;
      setState({ songId, liked: !!st.liked, count: st.count ?? 0 });
    });
    return () => {
      cancelled = true;
    };
  }, [songId, likeStatus]);

  const like = useCallback(async () => {
    if (!songId || pending || (state.liked && state.songId === songId)) return;
    setPending(true);
    try {
      const res = await likeCurrent(songId);
      if (res && (res.ok || res.alreadyLiked)) {
        setState({ songId, liked: true, count: res.count ?? 0 });
      }
    } finally {
      setPending(false);
    }
  }, [songId, pending, state.liked, state.songId, likeCurrent]);

  return {
    available: enabled && !!songId,
    liked: state.liked && state.songId === songId,
    count: state.songId === songId ? state.count : 0,
    pending,
    like,
  };
}

/** True while the DJ's latest spoken line is plausibly still on air for this
 *  listener (see voiceOnAirMs). Keyed on the line itself, so a later poll that
 *  appends a track or an event never stretches the window. */
export function useDjOnAir(): boolean {
  const { session } = usePlayerFeed();
  const line = useMemo(() => lastVoiceLine(session.messages), [session.messages]);
  const text = line?.text ?? null;
  const t = line?.t;
  const [onAir, setOnAir] = useState(false);

  useEffect(() => {
    const ms = voiceOnAirMs(text == null ? null : { text, t }, Date.now());
    if (ms <= 0) {
      setOnAir(false);
      return;
    }
    setOnAir(true);
    const id = window.setTimeout(() => setOnAir(false), ms);
    return () => window.clearTimeout(id);
  }, [text, t]);

  return onAir;
}

/** Which of two stacked layers shows `value`, for a colour change done as an
 *  opacity crossfade (see crossfade.ts). `fadeMs` must match the layers' CSS
 *  opacity transition; 0 means they have none (lite, reduced motion) and the
 *  swap is instant. */
export function useCrossfade<T>(value: T, fadeMs: number): Crossfade<T> {
  const [state, setState] = useState(() => crossfadeStart(value));
  // Adjusted during render, not in an effect, so the new layer is painted in
  // the same commit that starts its fade.
  const next = crossfadeTo(state, value, fadeMs <= 0);
  if (next !== state) setState(next);
  // Keyed on `front` as well: a fade queued behind another starts in the same
  // render that settles the first, so `fading` alone would never re-arm.
  const { fading, front } = next;
  useEffect(() => {
    if (!fading) return;
    const id = window.setTimeout(() => setState(crossfadeSettled), fadeMs);
    return () => window.clearTimeout(id);
  }, [fading, front, fadeMs]);
  return next;
}

/** Keyboard/button volume nudge — clamps to [0, 1] on whole-percent steps. On
 *  iOS, where the page can't move the level, it says so instead. */
export function useVolumeNudge(): (delta: number) => void {
  const { setVolume } = usePlayerActions();
  const ios = useIsIOS();
  return useCallback(
    (delta: number) => {
      if (ios) sayDeviceVolume();
      else setVolume(v => Math.min(1, Math.max(0, Math.round((v + delta) * 100) / 100)));
    },
    [setVolume, ios],
  );
}

/** Squeeze any SVG `<text>` under `rootRef` that carries `data-fit="<room>"`
 *  and runs past that room (svgTextFit.ts). A skin that sets legends inside a
 *  drawing lays them out by character budget, which can't know the theme's
 *  face, so each row is measured once drawn. Re-measures when `key` changes,
 *  and again once web fonts land if they haven't yet; an empty key skips.
 *  Key it on what the fitted rows say, never on a running clock: a pass
 *  forces a layout and rewrites the squeezed rows, which repaints them and
 *  re-runs any filter over them. Measuring isn't motion, so this runs in lite
 *  and reduced motion too. A hidden tree measures zero and is left alone. */
export function useSvgTextFit(rootRef: RefObject<Element | null>, key: string): void {
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || !key) return;
    const fit = () => fitSvgTexts(Array.from(root.querySelectorAll<SVGTextElement>('[data-fit]')));
    fit();
    const fonts = document.fonts;
    if (!fonts || fonts.status === 'loaded') return;
    let alive = true;
    void fonts.ready.then(() => { if (alive) fit(); });
    return () => { alive = false; };
  }, [rootRef, key]);
}
