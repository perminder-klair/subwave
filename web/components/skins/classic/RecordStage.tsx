'use client';

// The classic skin's focus mode (F, or the button in the top bar): the song on
// air as a record with one ring for each part of it, and its name. It takes the
// place of CenterStage, the bars and the rail; the top bar, the deck and the
// drawers' keys stay.
//
// The record is the stem dial (components/stem-dial). What it may and may not
// say here is in recordFocus.ts. Its grooves go on over the page behind it
// (RecordGrooves.tsx), and one loop here draws the two together: straight to the
// elements, never through React state or a custom property, which would restyle
// every ring on every frame. It is hidden from a screen reader, so the words
// under it say everything it does: the song, and that the DJ is talking.

import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { StemDial, type StemDialHandle } from '@/components/stem-dial/StemDial';
import { useIsPresent } from 'motion/react';
import { useDjOnAir, useSkinCalm } from '@/components/skins/sharedHooks';
import { restPulse, stepPulse } from '@/components/skins/levels';
import { usePlayerAudio } from '@/components/player/PlayerCore';
import { useElapsed } from '@/hooks/useElapsed';
import { useAnalyser } from '@/lib/hooks';
import { fmtTime } from '@/lib/format';
import type { NowPlayingTrack } from '@/lib/types';
import { LikeHeart } from './CenterStage';
import RecordGrooves, { type RecordGroovesHandle } from './RecordGrooves';
import { BOX_TO_RADIUS, SPAN_SEC } from './grooves';
import {
  AT_REST,
  NO_RECORD,
  nextRecord,
  recordDial,
  recordHears,
  recordPace,
  recordScale,
  recordStill,
  settledRecord,
  stepRecord,
} from './recordFocus';
import styles from './RecordStage.module.css';

export interface RecordStageProps {
  nowPlaying: NowPlayingTrack | null;
  trackStartedAt: number | null;
  tunedIn: boolean;
  offline: boolean;
  coverSrc: string | null;
  djName?: string;
  /** Lyrics are showing (AmbientLyrics), so the stage makes room for them. */
  lyricsShown: boolean;
}

/** Where the lyrics are (AmbientLyrics' focus place): beside the stage where it
 *  gave up its right half, else in the band under it. */
function lyricsBox(stage: HTMLElement): DOMRect {
  const at = stage.getBoundingClientRect();
  const page = stage.offsetParent?.getBoundingClientRect() ?? at;
  return page.right - at.right > 40
    ? new DOMRect(at.right, at.top, page.right - at.right, at.height)
    : new DOMRect(page.left, at.bottom, page.width, 136);
}

export default memo(function RecordStage({ nowPlaying, trackStartedAt, tunedIn, offline, coverSrc, djName, lyricsShown }: RecordStageProps) {
  const elapsed = useElapsed(trackStartedAt);
  const present = useIsPresent();
  const live = !!nowPlaying?.title && !offline;
  const duration = nowPlaying?.duration ?? 0;
  const talking = useDjOnAir() && live;
  const playing = tunedIn && live;
  const calm = useSkinCalm();
  const { audioRef, status } = usePlayerAudio();
  const sounding = playing && status === 'playing';
  const { read } = useAnalyser(audioRef, sounding && !calm);
  const bpm = nowPlaying?.bpm;

  const [pair, setPair] = useState(NO_RECORD);
  const title = live ? nowPlaying?.title ?? '' : '';
  // Adjusted during render, not in an effect, so the new rings are painted in
  // the same commit that starts their fade.
  const next = nextRecord(pair, title ? nowPlaying?.subsonic_id || title : null, title);
  if (next !== pair) setPair(next);

  const dial = useRef<StemDialHandle>(null);
  const swell = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLElement>(null);
  const words = useRef<HTMLDivElement>(null);
  const grooves = useRef<RecordGroovesHandle>(null);
  /** Seconds until the last ring is off the page. */
  const left = useRef(0);
  const wake = useRef(() => {});
  const motion = useRef(AT_REST);
  const pulse = useRef(restPulse());
  // Before paint, so the new song never shows for a frame ahead of its fade.
  useLayoutEffect(() => {
    if (pair.changed) motion.current = { ...motion.current, fade: 0 };
    dial.current?.draw(recordDial(pair.changed, motion.current));
  }, [pair]);

  useEffect(() => {
    const now = { playing, talking, pace: recordPace(bpm) };
    /** Paints both, and says whether the record is off its rest. */
    const paint = (): boolean => {
      const { kick } = pulse.current;
      dial.current?.draw(recordDial(pair.changed, motion.current));
      if (!swell.current || !stage.current) return false;
      swell.current.style.transform = kick > 0.004 ? `scale(${recordScale(kick).toFixed(4)})` : 'none';
      const box = swell.current.getBoundingClientRect();
      const lean = dial.current?.lean() ?? null;
      grooves.current?.draw({
        centre: [box.left + box.width / 2, box.top + box.height / 2],
        radius: box.width * BOX_TO_RADIUS,
        lean,
        kick,
        words: words.current?.getBoundingClientRect() ?? null,
        lyrics: lyricsShown ? lyricsBox(stage.current) : null,
      });
      return lean != null;
    };
    if (calm) {
      motion.current = settledRecord(motion.current, talking);
      pulse.current = restPulse();
      grooves.current?.clear();
    }
    let frame = 0;
    let last = 0;
    const tick = (at: number) => {
      // Capped, so a tab coming back doesn't jump.
      const dt = last ? Math.min(0.1, Math.max(0, at - last) / 1000) : 0;
      last = at;
      let still = true;
      if (!calm) {
        motion.current = stepRecord(motion.current, dt, now);
        stepPulse(pulse.current, recordHears(sounding, sounding ? read() : null, at / 1000, bpm), dt);
        // The last ring runs off the page before the loop rests.
        left.current = sounding ? SPAN_SEC : Math.max(0, left.current - dt);
        still = recordStill(motion.current, now) && left.current === 0;
        if (still) pulse.current = restPulse();
        grooves.current?.cut(pulse.current.kick, dt);
      }
      const tipped = paint();
      frame = still && !tipped ? 0 : requestAnimationFrame(tick);
      if (!frame) last = 0;
    };
    wake.current = () => { if (!frame) frame = requestAnimationFrame(tick); };
    wake.current();
    return () => {
      wake.current = () => {};
      cancelAnimationFrame(frame);
    };
  }, [pair, playing, talking, calm, sounding, bpm, read, lyricsShown]);
  const onStale = useCallback(() => wake.current(), []);

  return (<>
    <RecordGrooves ref={grooves} coverSrc={offline ? null : coverSrc} onStale={onStale} />
    <section
      ref={stage}
      aria-label="Now playing"
      className={styles.stage}
      data-lyrics={lyricsShown || undefined}
      data-leaving={!present || undefined}
      data-offline={offline || undefined}
    >
      <div className={styles.inner}>
        <div ref={swell} className={styles.record}>
          <StemDial ref={dial} className={styles.dial} songs={pair.key ? pair.songs : undefined} warm={pair.warm} loose gives onTip={onStale} />
        </div>
        <div ref={words} className={styles.words}>
          <div className="v3-caption mb-[10px] text-muted">
            {offline ? 'Off air' : live ? (
              <>
                <span className="v3-tab-num">
                  {duration > 0 ? `${fmtTime(elapsed)} / ${fmtTime(duration)}` : fmtTime(elapsed)}
                </span>
                {talking && <span className="text-vermilion"> · {djName || 'The DJ'} is talking</span>}
              </>
            ) : 'Now playing'}
          </div>
          {live ? (
            <>
              <h1 className="v3-title m-0 line-clamp-2 text-[clamp(20px,2.6vw,38px)]! text-ink" title={nowPlaying?.title}>
                {nowPlaying?.title}
              </h1>
              <div className="mt-[6px] text-[clamp(13px,1.3vw,17px)] leading-snug font-medium text-ink">
                {nowPlaying?.artist || 'Unknown artist'}
                <LikeHeart />
              </div>
            </>
          ) : (
            <h1 className="v3-title m-0 text-[clamp(20px,2.6vw,38px)]! text-muted">
              {offline ? 'off air' : 'scanning the dial'}
              <span className="v3-blink ml-[0.1em]">_</span>
            </h1>
          )}
        </div>
      </div>
    </section>
  </>);
});
