'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import {
  createRadioStatic,
  radioStaticEnabled,
  setRadioStaticEnabled,
  type DialSound,
  type RadioStatic,
} from '@/lib/radioStatic';
import styles from './landing.module.css';

// The site footer, on the landing page and every public page under the shared
// header, as the glass of a radio dial: three bands of
// links under one frequency scale, and a needle that follows the pointer (or
// the focused link). On a link the readout names it; between links it reads
// static and the big wordmark breaks into scan lines, and the dial hisses
// (lib/radioStatic.ts; a whistle as a link tunes in, a switch to turn it off). The dial is decoration
// over ordinary links: without a mouse, and on a narrow screen, they are three
// plain rows and the needle, scale and readout are gone.
//
// The press kit, the supplement and the one advertisement show only on the
// project's own site (`official`): every install serves these pages, and
// they have no business on another operator's domain. The ad is a plain link,
// labelled, with rel="sponsored". Server pages render this through
// DialFooter.tsx, which reads `official` from the runtime SITE_URL; a client
// caller (app/error.tsx) imports this directly and gets none of them, since
// SITE_URL never reaches the browser bundle.

interface FootLink {
  href: string;
  label: string;
  /** Set on a link that leaves the site. */
  rel?: string;
  /** Set on a link that shows only on the project's own site. */
  official?: boolean;
}

const BANDS: { tag: string; name: string; links: FootLink[] }[] = [
  {
    tag: 'FM',
    name: 'Station',
    links: [
      { href: '/listen', label: 'Open the player' },
      { href: '/stations', label: 'Stations on air' },
      { href: '/news', label: 'Dispatches' },
      { href: '/changelog', label: 'Changelog' },
      { href: '/manual', label: 'Manual' },
      { href: '/setup', label: 'Setup' },
      { href: '/press', label: 'Press kit', official: true },
    ],
  },
  {
    tag: 'MW',
    name: 'Community',
    links: [
      { href: '/community', label: 'Everything' },
      { href: '/skills', label: 'Skills' },
      { href: '/personas', label: 'Personas' },
      { href: '/shows', label: 'Shows' },
      { href: '/apps', label: 'Apps' },
      { href: '/plugins', label: 'Plugins' },
    ],
  },
  {
    tag: 'SW',
    name: 'Elsewhere',
    links: [
      { href: 'https://github.com/perminder-klair/subwave', label: 'GitHub', rel: 'noreferrer' },
      { href: 'https://discord.gg/vjVbVKnMBa', label: 'Discord', rel: 'noreferrer' },
      { href: 'https://www.reddit.com/r/getsubwave/', label: 'Reddit', rel: 'noreferrer' },
      { href: 'https://x.com/getsubwave', label: 'X', rel: 'noreferrer' },
      { href: 'https://ko-fi.com/pklair', label: 'Buy me a coffee', rel: 'noreferrer' },
      { href: 'https://gta.getsubwave.com/', label: 'Steal the Radio', rel: 'noopener', official: true },
    ],
  },
];

// The arrow on a link that leaves. The headline face has no such glyph, and iOS
// falls back to its emoji for it unless the text form is asked for (U+FE0E).
const OUT = '↗\uFE0E';

const SCALE = [88, 90, 92, 94, 96, 98, 100, 102, 104, 106, 108];
const LOW = 88;
const SPAN = 20;

export default function DialFooterView({ official = false }: { official?: boolean }) {
  const dialRef = useRef<HTMLDivElement>(null);
  const scaleRef = useRef<HTMLDivElement>(null);
  const freqRef = useRef<HTMLSpanElement>(null);
  // The link under the needle, and whether a pointer is on the dial at all.
  const [tuned, setTuned] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const dialState: DialSound = tuned ? 'tuned' : live ? 'static' : 'rest';

  // The sound follows the same three states the glass shows. Made on mount,
  // silent until the page has had a click or a key press (lib/radioStatic.ts).
  const sound = useRef<RadioStatic | null>(null);
  const [soundOn, setSoundOn] = useState(true);
  useEffect(() => {
    setSoundOn(radioStaticEnabled());
    const s = createRadioStatic();
    sound.current = s;
    return () => {
      s.dispose();
      sound.current = null;
    };
  }, []);
  useEffect(() => {
    sound.current?.set(dialState);
  }, [dialState]);

  // Move the needle to a screen x, kept on the scale, and print its frequency.
  // Written straight to the DOM: this runs on every pointer move, and the
  // inline `style` prop is lint-banned anyway.
  const place = (clientX: number) => {
    const dial = dialRef.current;
    const scale = scaleRef.current;
    if (!dial || !scale) return;
    const d = dial.getBoundingClientRect();
    const s = scale.getBoundingClientRect();
    if (s.width === 0) return;
    const x = Math.min(Math.max(clientX, s.left), s.right);
    dial.style.setProperty('--x', `${x - d.left}px`);
    if (freqRef.current) {
      freqRef.current.textContent = (LOW + ((x - s.left) / s.width) * SPAN).toFixed(1);
    }
    sound.current?.tune((x - s.left) / s.width);
  };

  const linkProps = (label: string) => ({
    onPointerEnter: () => setTuned(label),
    onPointerLeave: () => setTuned(null),
    onFocus: (e: React.FocusEvent<HTMLAnchorElement>) => {
      const r = e.currentTarget.getBoundingClientRect();
      place(r.left + r.width / 2);
      setLive(true);
      setTuned(label);
    },
    onBlur: () => {
      setLive(false);
      setTuned(null);
    },
  });

  return (
    <footer className={styles.inkOuter} data-state={tuned ? 'tuned' : live ? 'static' : 'rest'}>
      <div className={`${styles.footer} ${styles.inkInner} ${styles.inkRule}`}>
        <div className={styles.footTop}>
          <p className={styles.h2}>End of the dial.</p>
          <p className={styles.dialRead} aria-hidden="true">
            <span className={styles.dialFreq}>
              <span ref={freqRef}>100.4</span> <small>MHz</small>
            </span>
            <span className={styles.dialName}>
              {tuned ?? (live ? 'Static' : 'Turn the dial')}
            </span>
          </p>
        </div>

        <div
          ref={dialRef}
          className={styles.tuner}
          onPointerEnter={(e) => {
            if (e.pointerType === 'mouse') setLive(true);
          }}
          onPointerMove={(e) => {
            if (e.pointerType === 'mouse') place(e.clientX);
          }}
          onPointerLeave={() => {
            setLive(false);
            setTuned(null);
          }}
        >
          <div ref={scaleRef} className={styles.dialScale} aria-hidden="true">
            {SCALE.map((n) => (
              <span key={n}>{n}</span>
            ))}
          </div>
          {BANDS.map((band) => (
            <nav key={band.tag} aria-label={band.name} className={styles.band}>
              <span className={styles.bandTag} aria-hidden="true">
                <b>{band.tag}</b> {band.name}
              </span>
              <span className={styles.bandLinks}>
                {band.links.filter((l) => official || !l.official).map((l) =>
                  l.rel ? (
                    <a key={l.href} href={l.href} target="_blank" rel={l.rel} {...linkProps(l.label)}>
                      {l.label} <span aria-hidden="true">{OUT}</span>
                    </a>
                  ) : (
                    <Link key={l.href} href={l.href} {...linkProps(l.label)}>
                      {l.label}
                    </Link>
                  ),
                )}
              </span>
            </nav>
          ))}
          <span className={styles.needle} aria-hidden="true" />
        </div>

        <div className={styles.footEnd}>
          <span>SUB/WAVE, est. 2026</span>
          {official && (
            <a href="https://www.porch.email/?ref=subwave" target="_blank" rel="sponsored noopener">
              Advertisement, from the maker of SUB/WAVE: Porch Mail ↗
            </a>
          )}
          <span className={styles.footLegal}>
            <button
              type="button"
              className={styles.footSound}
              aria-pressed={soundOn}
              onClick={() => {
                const next = !soundOn;
                setRadioStaticEnabled(next);
                setSoundOn(next);
                if (!next) sound.current?.set('rest');
              }}
            >
              Dial static: {soundOn ? 'on' : 'off'}
            </button>
            <Link href="/privacy">Privacy</Link>
            <Link href="/terms">Terms</Link>
          </span>
        </div>

        <p className={styles.footMark} aria-hidden="true">
          SUB<i>/</i>WAVE
        </p>
      </div>
    </footer>
  );
}
