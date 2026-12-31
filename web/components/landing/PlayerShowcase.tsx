'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import PlayerApp from '../PlayerApp';
import {
  DEFAULT_STATION_ORIGIN,
  StationOriginProvider,
  originForStation,
} from '@/lib/stationOrigin';
import type { ShowcaseStation } from '@/lib/stations';
import styles from './landing.module.css';

// The live player in a receiver's face: a line saying what it is tuned to, a
// bank of numbered preset keys (one per station on air), and the screen.
// Contained PlayerApp portals overlays into the frame. Changing stations remounts it to reset feed,
// audio, and tune-in state.

export interface PlayerShowcaseProps {
  stations?: ShowcaseStation[];
}

function hostLabel(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return 'getsubwave.com';
  }
}

// Probe timeout — a station that can't answer /now-playing in this window is
// treated as off air and never gets a tab.
const LIVENESS_TIMEOUT_MS = 5000;

export default function PlayerShowcase({ stations = [] }: PlayerShowcaseProps) {
  const [activeSlug, setActiveSlug] = useState<string | null>(null);

  // Add remote tabs after a successful probe and retain them. Start with the local tab for consistent hydration.
  const [liveSlugs, setLiveSlugs] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    for (const s of stations) {
      if (s.isLocal) continue;
      void (async () => {
        try {
          const base = s.url.replace(/\/+$/, '');
          const res = await fetch(`${base}/api/now-playing`, {
            cache: 'no-store',
            signal: AbortSignal.timeout(LIVENESS_TIMEOUT_MS),
          });
          if (!res.ok) return;
          const data: unknown = await res.json();
          const online = (data as { streamOnline?: unknown } | null)?.streamOnline;
          if (online === false) return;
          setLiveSlugs((prev) => new Set(prev).add(s.slug));
        } catch {
          // Unreachable / CORS-blocked / timed out — leave it off the strip.
        }
      })();
    }
  }, [stations]);

  const visible = stations.filter((s) => s.isLocal || liveSlugs.has(s.slug));
  const active =
    visible.find((s) => s.slug === activeSlug) ?? visible[0] ?? null;

  const origin =
    !active || active.isLocal ? DEFAULT_STATION_ORIGIN : originForStation(active.url);

  return (
    <div className={styles.rx}>
      <div className={styles.rxHead}>
        <p className={styles.rxTuned}>
          <span className={styles.rxLabel}>Tuned to</span>
          <span className={styles.rxName}>{active?.name ?? 'This station'}</span>
          {active?.genre ? <span className={styles.rxLabel}>{active.genre}</span> : null}
        </p>
        <span className={styles.rxHost}>{active ? hostLabel(active.url) : 'getsubwave.com'}</span>
        <span className={styles.rxLive} aria-hidden="true">
          <span className={styles.dot} />
          Live
        </span>
      </div>

      {/* Up from the start when there are stations to try: it used to arrive with
          the first answer and push the page down under a reader. */}
      {stations.length > 1 && (
        <div className={styles.rxBank}>
          <div className={styles.rxKeys} role="tablist" aria-label="Stations">
            {visible.map((s, i) => {
              const selected = s.slug === active?.slug;
              return (
                <button
                  key={s.slug}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  tabIndex={selected ? 0 : -1}
                  className={styles.rxKey}
                  onClick={() => setActiveSlug(s.slug)}
                  onKeyDown={(e) => {
                    // Roving-tabindex tablist: arrows move between the preset
                    // keys, selection follows focus (each swap is cheap — a
                    // remount of the embedded player).
                    const delta =
                      e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
                    const next =
                      delta !== 0
                        ? (i + delta + visible.length) % visible.length
                        : e.key === 'Home'
                          ? 0
                          : e.key === 'End'
                            ? visible.length - 1
                            : null;
                    const target = next === null ? undefined : visible[next];
                    if (next === null || !target) return;
                    e.preventDefault();
                    setActiveSlug(target.slug);
                    const tabs =
                      e.currentTarget.parentElement?.querySelectorAll<HTMLElement>(
                        '[role="tab"]',
                      );
                    tabs?.[next]?.focus();
                  }}
                  title={s.genre || s.name}
                >
                  <i aria-hidden="true">{String(i + 1).padStart(2, '0')}</i>
                  {s.name}
                </button>
              );
            })}
          </div>
          <Link href="/stations" className={styles.rxAll}>
            All stations <span aria-hidden="true">→</span>
          </Link>
        </div>
      )}

      <div className="bs-frame-screen">
        <StationOriginProvider value={origin}>
          <PlayerApp key={active?.slug ?? 'local'} contained />
        </StationOriginProvider>
      </div>
    </div>
  );
}
