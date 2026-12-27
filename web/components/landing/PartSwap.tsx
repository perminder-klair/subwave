'use client';

// "It changes songs one part at a time": the stem dial, large and leaning back.
// Scrolling past takes the record through a stem change, ring by ring. Hear it
// plays the same change, with the Stems page's made-up demo (admin/stems), so
// there is no file to fetch and nothing from anyone's library. Pressing a ring,
// or its name, mutes that part.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { STEM_NAMES, type StemName } from '../admin/mixing-desk/stem-preview';
import { DEMO_SWAPS, demoDial } from '../admin/stems/demo-dial';
import { DEMO_LEAD_SEC, demoChangeSec, type DemoMode } from '../admin/stems/stem-demo';
import { DEMO_MODES, useStemDemo } from '../admin/stems/useStemDemo';
import { StemDial, type StemDialHandle } from '../stem-dial/StemDial';
import styles from './landing.module.css';
import own from './PartSwap.module.css';

const PARTS: Record<StemName, string> = { vocals: 'Vocals', drums: 'Drums', bass: 'Bass', other: 'The rest' };
const clamp = (v: number) => Math.max(0, Math.min(1, v));

/** The stretch of the demo that scrolling runs through: around the swaps, so
 *  the rings go while the record is in the middle of the window. */
function scrollSpan(mode: DemoMode): [from: number, to: number] {
  const swaps = DEMO_SWAPS[mode];
  if (!swaps) return [DEMO_LEAD_SEC, DEMO_LEAD_SEC + demoChangeSec(mode)];
  const times = Object.values(swaps);
  return [DEMO_LEAD_SEC + Math.min(...times) - 2, DEMO_LEAD_SEC + Math.max(...times) + 1];
}

/** Which song each part is on, as one letter a part, to spare a render a frame. */
function songsAt(mode: DemoMode, at: number): string {
  const t = at - DEMO_LEAD_SEC;
  const swaps = DEMO_SWAPS[mode];
  return STEM_NAMES.map((stem) => (t >= (swaps?.[stem] ?? demoChangeSec(mode) / 2) ? 'B' : 'A')).join('');
}

export default function PartSwap({ children }: { children: ReactNode }) {
  const { mode, heard, playing, silent, position, playOrStop, pick, toggle } = useStemDemo('stem-beats');
  const stage = useRef<HTMLDivElement>(null);
  const dial = useRef<StemDialHandle>(null);
  const bars = useRef<HTMLDivElement>(null);
  const [hot, setHot] = useState<StemName | null>(null);
  const [songs, setSongs] = useState('AAAA');
  const shown = useRef<number | null>(null);
  // Once the demo stops, the record stays where it got to until the page moves.
  const held = useRef(false);

  useEffect(() => {
    const box = stage.current;
    if (!box) return;
    let frame = 0;
    let last = 0;
    let near = false;
    const [from, to] = scrollSpan(mode);
    const scrolled = () => {
      const { top, height } = box.getBoundingClientRect();
      // 0 with the record's middle low in the window, 1 with it near the top.
      return from + (to - from) * clamp((0.74 - (top + height / 2) / window.innerHeight) / 0.46);
    };
    const tick = (now: number) => {
      frame = 0;
      const heardAt = position();
      if (heardAt != null) held.current = true;
      const want = heardAt ?? (held.current && shown.current != null ? shown.current : scrolled());
      const was = shown.current ?? want;
      // It glides to where the scroll is, but keeps exact time with the sound.
      const at = heardAt ?? (Math.abs(want - was) < 0.004 ? want : was + (want - was) * (1 - Math.exp(-Math.min(0.1, (now - last) / 1000 || 0.016) * 9)));
      last = now;
      shown.current = at;
      const state = demoDial(mode, at, heard);
      dial.current?.draw(state);
      setSongs(songsAt(mode, at));
      STEM_NAMES.forEach((stem, i) => {
        const bar = bars.current?.children[i]?.querySelector<HTMLElement>('i');
        if (bar) bar.style.transform = `scaleX(${state.rings[stem].share.toFixed(4)})`;
      });
      if (heardAt != null || at !== want) wake();
      else last = 0;
    };
    const wake = () => { if (!frame && (near || position() != null)) frame = requestAnimationFrame(tick); };
    const seen = new IntersectionObserver(([entry]) => {
      near = !!entry?.isIntersecting;
      wake();
    }, { rootMargin: '10% 0px' });
    seen.observe(box);
    const onScroll = () => {
      held.current = false;
      wake();
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', wake);
    return () => {
      cancelAnimationFrame(frame);
      seen.disconnect();
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', wake);
    };
  }, [mode, heard, playing, position]);

  return (
    <div className={own.swap}>
      <div className={cn(styles.stack, own.words)}>
        {children}
        <div className={own.play}>
          <button type="button" className={styles.btn} onClick={playOrStop}>
            <span className={own.key} data-stop={playing || undefined} aria-hidden="true" />
            {playing ? 'Stop' : 'Hear it'}
          </button>
          <div role="group" aria-label="Ways to change songs" className={own.modes}>
            {DEMO_MODES.map((m) => (
              <button key={m.id} type="button" aria-pressed={mode === m.id} onClick={() => pick(m.id)}>
                {m.name}
              </button>
            ))}
          </div>
        </div>
        {silent ? (
          <p role="alert" className={own.listen}>This browser can&rsquo;t play the demo.</p>
        ) : (
          <p className={own.listen} aria-live="polite">
            <strong>Listen for:</strong> {DEMO_MODES.find((m) => m.id === mode)?.listen}
          </p>
        )}
      </div>
      <div ref={stage} className={own.stage}>
        <StemDial ref={dial} className={own.dial} songs={['SONG A', 'SONG B']} tilted loose hot={hot} onHover={setHot} onPress={toggle} />
      </div>
      <div className={own.foot}>
        <div ref={bars} role="group" aria-label="Parts of the song" className={own.parts}>
          {STEM_NAMES.map((stem, i) => {
            const on = heard.has(stem);
            return (
              <button
                key={stem}
                type="button"
                aria-pressed={on}
                title={on ? `Mute ${PARTS[stem].toLowerCase()}` : `Hear ${PARTS[stem].toLowerCase()}`}
                data-hot={hot === stem || undefined}
                onClick={() => toggle(stem)}
                onPointerEnter={(e) => { if (e.pointerType === 'mouse') setHot(stem); }}
                onPointerLeave={() => setHot(null)}
              >
                <b>{PARTS[stem]}</b>
                <small>{on ? `Song ${songs[i]}` : 'Muted'}</small>
                <span aria-hidden="true"><i /></span>
              </button>
            );
          })}
        </div>
        <p className={own.fine}>Press a ring or a name to mute that part. The tune is made up in your browser.</p>
      </div>
    </div>
  );
}
