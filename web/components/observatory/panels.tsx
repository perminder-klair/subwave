/* Library Observatory -- right-rail panels. StatsView aggregates recompute from
   the filtered set. The Dossier draws its header/strip from the in-hand node and
   enrichment/embeddings/mix-next from the lazy detail fetch. */
'use client';

import { Fragment, useMemo, useState, type ReactNode } from 'react';
import {
  genreText,
  tally,
  trackGenres,
  arcPath,
  embeddingVector,
  decadeOf,
  keyRangeColor,
  loudnessToVal,
  CAMELOT_KEYS,
  type BlockRef,
  type ObsFlag,
  type ObsTrack,
  type ObservatoryStats,
  type TrackDetail,
} from './data';

// On the page, not the night sky: a quiet track is the muted ink, a hot one
// the accent, so the dot flips with the theme like the bars beside it.
const energyDot = (v: number) => `color-mix(in oklab, var(--accent) ${Math.round(v * 100)}%, var(--muted))`;

// A count bar. Given `onClick`, it is a filter toggle: pressing it narrows the
// map to that value, and `on` says it is narrowing now.
function Bar({
  label,
  value,
  max,
  accent,
  onClick,
  on,
}: {
  label: string;
  value: number;
  max: number;
  accent?: boolean;
  onClick?: () => void;
  on?: boolean;
}) {
  const pct = max ? Math.round((value / max) * 100) : 0;
  const body = (
    <>
      <span className="obs-bar-l">{label}</span>
      <span className="obs-bar-track">
        <span className="obs-bar-fill" style={{ width: pct + '%', background: accent || on ? 'var(--accent)' : 'var(--ink)' }} />
      </span>
      <span className="obs-bar-n t-nums">{value.toLocaleString()}</span>
    </>
  );
  if (!onClick) return <div className="obs-bar">{body}</div>;
  return (
    <button
      type="button"
      className={'obs-bar obs-bar-btn' + (on ? ' on' : '')}
      onClick={onClick}
      aria-pressed={!!on}
      title={on ? `Stop filtering by ${label}` : `Show only ${label}`}
    >
      {body}
    </button>
  );
}

export function Card({
  title,
  sub,
  right,
  children,
  flush,
}: {
  title: string;
  sub?: string;
  right?: React.ReactNode;
  children: React.ReactNode;
  flush?: boolean;
}) {
  return (
    <div className="ad-card obs-card">
      <div className="ad-card-head">
        <span className="ad-card-title">{title}</span>
        {sub && <span className="ad-card-sub">{sub}</span>}
        {right && <span className="ad-card-right">{right}</span>}
      </div>
      <div className={'ad-card-body' + (flush ? ' flush' : '')}>{children}</div>
    </div>
  );
}

function KeyWheel({ list, active, onPick }: { list: ObsTrack[]; active?: Set<string>; onPick?: (key: string) => void }) {
  const counts = useMemo(() => {
    const m: Record<string, number> = {};
    CAMELOT_KEYS.forEach((k) => (m[k] = 0));
    list.forEach((t) => {
      if (t.musicalKey != null && m[t.musicalKey] != null) m[t.musicalKey] = (m[t.musicalKey] ?? 0) + 1;
    });
    return m;
  }, [list]);
  const max = Math.max(1, ...Object.values(counts));
  const cx = 130;
  const cy = 130;
  const R0 = 44;
  const R1 = 86;
  const R2 = 124;
  const seg = (Math.PI * 2) / 12;
  const [hover, setHover] = useState<{ key: string; n: number } | null>(null);

  const ring = (r0: number, r1: number, suffix: string) =>
    Array.from({ length: 12 }, (_, i) => {
      const n = i + 1;
      const key = n + suffix;
      const a0 = -Math.PI / 2 + (i - 0.5) * seg;
      const a1 = a0 + seg;
      const v = (counts[key] ?? 0) / max;
      const op = 0.08 + v * 0.92;
      const on = active?.has(key) ?? false;
      return (
        <path
          key={key}
          d={arcPath(cx, cy, r0, r1, a0, a1)}
          fill={counts[key] ? 'var(--accent)' : 'var(--field)'}
          fillOpacity={counts[key] ? op : 1}
          stroke="var(--ink)"
          strokeWidth={on ? 2.4 : 0.6}
          onMouseEnter={() => setHover({ key, n: counts[key] ?? 0 })}
          onMouseLeave={() => setHover(null)}
          onClick={onPick ? () => onPick(key) : undefined}
          style={{ cursor: onPick ? 'pointer' : 'default', transition: 'fill-opacity .2s' }}
        />
      );
    });

  return (
    <div className="keywheel-wrap">
      <svg viewBox="0 0 260 260" className="keywheel">
        {ring(R0, R1, 'A')}
        {ring(R1, R2, 'B')}
        {Array.from({ length: 12 }, (_, i) => {
          const a = -Math.PI / 2 + i * seg;
          const x = cx + (R2 + 9) * Math.cos(a);
          const y = cy + (R2 + 9) * Math.sin(a);
          return (
            <text key={i} x={x} y={y + 3} textAnchor="middle" className="kw-num">
              {i + 1}
            </text>
          );
        })}
        <text x={cx} y={cy - 4} textAnchor="middle" className="kw-c1">
          {hover ? hover.key : 'KEY'}
        </text>
        <text x={cx} y={cy + 12} textAnchor="middle" className="kw-c2">
          {hover ? hover.n + ' TRK' : 'WHEEL'}
        </text>
      </svg>
      <div className="kw-legend t-caption ad-muted">INNER · A (MINOR) — OUTER · B (MAJOR)</div>
      {onPick && (
        // The wheel's segments are paths, so the keyboard picks keys here.
        <label className="kw-pick t-caption ad-muted">
          FILTER BY KEY{' '}
          <select
            className="obs-maxsel"
            value=""
            onChange={(e) => e.target.value && onPick(e.target.value)}
            aria-label="filter the map by Camelot key"
          >
            <option value="">—</option>
            {CAMELOT_KEYS.map((k) => (
              <option key={k} value={k}>
                {active?.has(k) ? `✓ ${k}` : k} · {counts[k] ?? 0}
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}

function TempoRiver({ list }: { list: ObsTrack[] }) {
  const bins = useMemo(() => {
    const edges = [60, 80, 90, 100, 110, 120, 128, 140, 160, 200];
    const b = edges.slice(0, -1).map((lo, i) => ({ lo, hi: edges[i + 1] ?? Infinity, n: 0 }));
    list.forEach((t) => {
      if (t.bpm == null) return;
      for (const bin of b)
        if (t.bpm >= bin.lo && t.bpm < bin.hi) {
          bin.n++;
          break;
        }
    });
    return b;
  }, [list]);
  const max = Math.max(1, ...bins.map((b) => b.n));
  return (
    <div className="tempo-river">
      <div className="tr-bars">
        {bins.map((b, i) => (
          <div key={i} className="tr-col" title={`${b.lo}–${b.hi} BPM · ${b.n}`}>
            <div className="tr-bar" style={{ height: Math.round((b.n / max) * 100) + '%' }} />
            <span className="tr-x t-nums">{b.lo}</span>
          </div>
        ))}
      </div>
      <div className="t-caption ad-muted" style={{ marginTop: 6 }}>
        BEATS PER MINUTE →
      </div>
    </div>
  );
}

function LoudnessRiver({ list }: { list: ObsTrack[] }) {
  const bins = useMemo(() => {
    // Lower edges, in LUFS. Quieter masters on the left, hotter on the right.
    const edges = [-Infinity, -24, -18, -14, -10, -6, Infinity];
    const labels = ['≤−24', '−24', '−18', '−14', '−10', '−6'];
    const b = edges.slice(0, -1).map((lo, i) => ({ lo, hi: edges[i + 1] ?? Infinity, label: labels[i] ?? '', n: 0 }));
    list.forEach((t) => {
      if (t.loudnessLufs == null) return;
      for (const bin of b)
        if (t.loudnessLufs >= bin.lo && t.loudnessLufs < bin.hi) {
          bin.n++;
          break;
        }
    });
    return b;
  }, [list]);
  const max = Math.max(1, ...bins.map((b) => b.n));
  return (
    <div className="tempo-river">
      <div className="tr-bars">
        {bins.map((b, i) => (
          <div key={i} className="tr-col" title={`${b.label} LUFS · ${b.n}`}>
            <div className="tr-bar" style={{ height: Math.round((b.n / max) * 100) + '%' }} />
            <span className="tr-x t-nums">{b.label}</span>
          </div>
        ))}
      </div>
      <div className="t-caption ad-muted" style={{ marginTop: 6 }}>
        INTEGRATED LOUDNESS (LUFS) →
      </div>
    </div>
  );
}

// Song shape -- one shared time axis (0..duration) across three lanes: pace
// curve, vocal presence, key bands. Percent-based HTML so it stays crisp at any
// panel width; only the pace curve is SVG.
function SongShape({ detail, durationSec }: { detail: TrackDetail; durationSec: number | null }) {
  const d = detail.track;
  const pace = d.pace ?? [];
  const structure = d.structure ?? [];
  const vocal = d.vocalRanges; // null = not analysed, [] = instrumental
  const keys = d.keyRanges ?? [];

  // Prefer real duration, else the furthest analysed endMs.
  const spans = [...pace, ...structure, ...(vocal ?? []), ...keys];
  const total = Math.max(1, durationSec != null ? durationSec * 1000 : 0, ...spans.map((s) => s.endMs));
  const pct = (ms: number) => Math.max(0, Math.min(100, (ms / total) * 100));

  const outro = d.outro ?? null;

  if (!pace.length && !structure.length && vocal == null && !keys.length && !outro) {
    return <span className="t-caption ad-muted">no acoustic analysis</span>;
  }

  let pacePath = '';
  if (pace.length) {
    const pts = pace.map((p) => {
      const mx = pct((p.startMs + p.endMs) / 2);
      const my = 96 - Math.max(0, Math.min(1, p.value)) * 88;
      return [mx, my] as const;
    });
    pacePath = `M${pts[0]![0]} 96 ` + pts.map(([px, py]) => `L${px} ${py}`).join(' ') + ` L${pts[pts.length - 1]![0]} 96 Z`;
  }

  const introPct = d.introMs != null ? pct(d.introMs) : null;
  const keyLegend = Array.from(new Map(keys.map((k) => [`${k.tonic} ${k.mode}`, k])).values()).slice(0, 6);

  return (
    <div className="songshape">
      <div className="ss-row">
        <span className="ss-label">PACE</span>
        <div className="ss-lane ss-lane-pace">
          {pacePath && (
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="ss-pace-svg">
              <path d={pacePath} className="ss-pace" />
            </svg>
          )}
          {structure.map((s, i) => (i === 0 ? null : <span key={i} className="ss-sect" style={{ left: pct(s.startMs) + '%' }} />))}
          {introPct != null && <span className="ss-intro" style={{ left: introPct + '%' }} title="intro ends" />}
          {outro && (
            <span
              className={outro.ending === 'fade' ? 'ss-outro ss-outro-fade' : 'ss-outro'}
              style={{ left: pct(outro.startMs) + '%', width: 100 - pct(outro.startMs) + '%' }}
              title={`${outro.ending} ending${outro.lufs != null ? ` · tail ${outro.lufs.toFixed(1)} LUFS` : ''}${outro.bpm != null ? ` · tail ${outro.bpm} bpm` : ''}`}
            />
          )}
        </div>
      </div>

      <div className="ss-row">
        <span className="ss-label">VOICE</span>
        <div className="ss-lane ss-lane-thin">
          {vocal == null ? (
            <span className="ss-note">not analysed</span>
          ) : vocal.length === 0 ? (
            <span className="ss-note">instrumental</span>
          ) : (
            vocal.map((v, i) => (
              <span
                key={i}
                className="ss-vox"
                style={{ left: pct(v.startMs) + '%', width: Math.max(0.5, pct(v.endMs) - pct(v.startMs)) + '%' }}
              />
            ))
          )}
        </div>
      </div>

      <div className="ss-row">
        <span className="ss-label">KEY</span>
        <div className="ss-lane ss-lane-thin">
          {keys.length ? (
            keys.map((k, i) => (
              <span
                key={i}
                className="ss-key"
                style={{
                  left: pct(k.startMs) + '%',
                  width: Math.max(0.5, pct(k.endMs) - pct(k.startMs)) + '%',
                  background: keyRangeColor(k.tonic, k.mode),
                }}
                title={`${k.tonic} ${k.mode}`}
              />
            ))
          ) : (
            <span className="ss-note">—</span>
          )}
        </div>
      </div>

      {keyLegend.length > 0 && (
        <div className="ss-legend">
          {keyLegend.map((k) => (
            <span key={`${k.tonic}-${k.mode}`} className="ss-legend-item">
              <span className="ss-swatch" style={{ background: keyRangeColor(k.tonic, k.mode) }} />
              {k.tonic} {k.mode === 'major' ? 'maj' : 'min'}
            </span>
          ))}
        </div>
      )}

      {outro && (
        <div className="ss-legend">
          <span className="ss-legend-item">
            <span className={outro.ending === 'fade' ? 'ss-swatch ss-swatch-outro fade' : 'ss-swatch ss-swatch-outro'} />
            {outro.ending === 'fade' ? 'fade-out ending' : 'cold ending'}
            {outro.lufs != null ? ` · tail ${outro.lufs.toFixed(1)} LUFS` : ''}
            {outro.bpm != null ? ` · tail ${outro.bpm} bpm` : ''}
          </span>
        </div>
      )}
    </div>
  );
}

function Fingerprint({
  vector,
  seed,
  dim,
  cols,
  label,
  meta,
}: {
  vector?: number[] | null;
  seed: number;
  dim: number;
  cols: number;
  label: string;
  meta: string;
}) {
  // `vector` is the controller's peak-scaled fingerprint, whole numbers in [-127, 127].
  const cells = useMemo(
    () => (vector && vector.length ? vector.map((v) => Math.max(-1, Math.min(1, v / 127))) : embeddingVector(seed, dim)),
    [vector, seed, dim],
  );
  return (
    <div className="fp">
      <div className="fp-head">
        <span className="t-caption" style={{ fontWeight: 700 }}>
          {label}
        </span>
        <span className="t-caption ad-muted">{meta}</span>
      </div>
      <div className="fp-grid" style={{ gridTemplateColumns: `repeat(${cols}, 1fr)` }}>
        {cells.map((v, i) => (
          <span
            key={i}
            className="fp-cell"
            style={{ background: v >= 0 ? 'var(--accent)' : 'var(--ink)', opacity: 0.12 + Math.abs(v) * 0.88 }}
          />
        ))}
      </div>
    </div>
  );
}

function Meter({ value, label, cells = 20, display }: { value: number; label: string; cells?: number; display?: string }) {
  const on = Math.round(value * cells);
  return (
    <div className="meter-row">
      <span className="meter-l t-caption ad-muted">{label}</span>
      <span className="meter-cells">
        {Array.from({ length: cells }, (_, i) => (
          <span key={i} className={'meter-cell' + (i < on ? ' on' : '')} />
        ))}
      </span>
      <span className="meter-v t-nums">{display ?? value.toFixed(2)}</span>
    </div>
  );
}

// "3 days ago" for an epoch-ms time; the dossier and lists read it.
export function agoText(ms: number | null | undefined, now = Date.now()): string {
  if (ms == null || !Number.isFinite(ms)) return 'never';
  const s = Math.max(0, (now - ms) / 1000);
  if (s < 90) return 'just now';
  const m = s / 60;
  if (m < 90) return `${Math.round(m)} min ago`;
  const h = m / 60;
  if (h < 36) return `${Math.round(h)} h ago`;
  const d = h / 24;
  if (d < 60) return `${Math.round(d)} days ago`;
  const mo = d / 30.4;
  if (mo < 18) return `${Math.round(mo)} months ago`;
  return `${(d / 365).toFixed(1)} years ago`;
}

export type StatKind = 'energy' | 'mood' | 'genre' | 'key' | 'decade' | 'flag';

// What the map is narrowed by now, so a pressed bar reads as pressed.
export interface StatFilters {
  energy: Set<string>;
  moods: Set<string>;
  genres: Set<string>;
  keys: Set<string>;
  decades: Set<number>;
  flags: Set<ObsFlag>;
}

// STATS VIEW — library overview, recomputed from the filtered list. Given
// `onToggle`, every count is also a filter: press a bar to narrow the map.
export function StatsView({
  stats,
  list,
  filtered,
  filters,
  onToggle,
  hasHistory = false,
  onSelect,
  now,
}: {
  stats: ObservatoryStats;
  list: ObsTrack[];
  filtered: boolean;
  filters?: StatFilters;
  onToggle?: (kind: StatKind, value: string) => void;
  hasHistory?: boolean;
  onSelect?: (t: ObsTrack) => void;
  // What "this week" counts back from: the map's load time, so a re-render
  // never moves it.
  now?: number;
}) {
  const moods = useMemo(() => tally(list, (t) => t.moods).slice(0, 8), [list]);
  const genres = useMemo(() => tally(list, (t) => trackGenres(t)), [list]);
  const moodTagCount = useMemo(() => tally(list, (t) => t.moods).length, [list]);
  const energy = useMemo(() => {
    const o = { low: 0, medium: 0, high: 0 };
    list.forEach((t) => {
      if (t.energy) o[t.energy]++;
    });
    return o;
  }, [list]);
  const artists = useMemo(() => new Set(list.map((t) => (t.artist || '').trim().toLowerCase()).filter(Boolean)).size, [list]);
  const analysed = list.filter((t) => t.analysed).length;
  const loudnessCount = useMemo(() => list.filter((t) => t.loudnessLufs != null).length, [list]);
  const voice = useMemo(() => {
    const o = { vocal: 0, instrumental: 0, unknown: 0 };
    list.forEach((t) => {
      if (t.vocal === 'vocal') o.vocal++;
      else if (t.vocal === 'instrumental') o.instrumental++;
      else o.unknown++;
    });
    return o;
  }, [list]);
  const mode = useMemo(() => {
    const o = { major: 0, minor: 0 };
    list.forEach((t) => {
      if (!t.musicalKey) return;
      if (t.musicalKey.endsWith('B')) o.major++;
      else if (t.musicalKey.endsWith('A')) o.minor++;
    });
    return o;
  }, [list]);
  const airplay = useMemo(() => {
    const o = { never: 0, aired: 0, liked: 0, week: 0 };
    const weekAgo = now == null ? Infinity : now - 7 * 86_400_000;
    list.forEach((t) => {
      if ((t.plays ?? 0) > 0) o.aired++;
      else if (t.plays === 0) o.never++;
      if ((t.likes ?? 0) > 0 || t.likedByOperator) o.liked++;
      if (t.lastPlayedAt != null && t.lastPlayedAt >= weekAgo) o.week++;
    });
    return o;
  }, [list, now]);
  const mostAired = useMemo(
    () =>
      hasHistory
        ? list
            .filter((t) => (t.plays ?? 0) > 0)
            .sort((a, b) => (b.plays ?? 0) - (a.plays ?? 0))
            .slice(0, 5)
        : [],
    [list, hasHistory],
  );
  const decades = useMemo(() => {
    const m = new Map<number, number>();
    list.forEach((t) => {
      const d = decadeOf(t);
      if (d != null) m.set(d, (m.get(d) ?? 0) + 1);
    });
    return [...m.entries()].sort((a, b) => a[0] - b[0]);
  }, [list]);

  const voiceMax = Math.max(1, voice.vocal, voice.instrumental, voice.unknown);
  const modeMax = Math.max(1, mode.major, mode.minor);
  const moodMax = Math.max(1, ...moods.map((m) => m[1]));
  const genreMax = Math.max(1, ...genres.map((g) => g[1]));
  const eMax = Math.max(1, energy.low, energy.medium, energy.high);
  const airMax = Math.max(1, airplay.never, airplay.aired, airplay.liked);
  const decMax = Math.max(1, ...decades.map((d) => d[1]));
  const pct = (n: number) => (list.length ? Math.round((n / list.length) * 100) : 0);
  const embeddedPct = stats.total ? Math.round((stats.withEmbedding / stats.total) * 100) : 0;
  const tog = (kind: StatKind, value: string) => (onToggle ? () => onToggle(kind, value) : undefined);

  return (
    <div className="obs-stack">
      <div className="ad-strip obs-strip">
        <div className="ad-strip-cell">
          <span className="ad-strip-v t-nums">{list.length.toLocaleString()}</span>
          <span className="t-caption ad-muted">{filtered ? 'IN VIEW' : 'TRACKS'}</span>
        </div>
        <div className="ad-strip-cell">
          <span className="ad-strip-v t-nums acc">{pct(analysed)}%</span>
          <span className="t-caption ad-muted">ANALYSED</span>
        </div>
        <div className="ad-strip-cell">
          <span className="ad-strip-v t-nums">{artists.toLocaleString()}</span>
          <span className="t-caption ad-muted">ARTISTS</span>
        </div>
        <div className="ad-strip-cell">
          {hasHistory ? (
            <>
              <span className="ad-strip-v t-nums">{pct(airplay.aired)}%</span>
              <span className="t-caption ad-muted">AIRED</span>
            </>
          ) : (
            <>
              <span className="ad-strip-v t-nums">{embeddedPct}%</span>
              <span className="t-caption ad-muted">EMBEDDED</span>
            </>
          )}
        </div>
      </div>

      {hasHistory && (
        <Card title="AIRPLAY" sub={`${airplay.week.toLocaleString()} AIRED THIS WEEK`}>
          <Bar label="NEVER AIRED" value={airplay.never} max={airMax} accent onClick={tog('flag', 'never-aired')} on={filters?.flags.has('never-aired')} />
          <Bar label="AIRED" value={airplay.aired} max={airMax} onClick={tog('flag', 'aired')} on={filters?.flags.has('aired')} />
          <Bar label="LIKED" value={airplay.liked} max={airMax} onClick={tog('flag', 'liked')} on={filters?.flags.has('liked')} />
          {mostAired.length > 0 && (
            <div className="mixlist" style={{ marginTop: 10 }}>
              <div className="t-caption ad-muted" style={{ marginBottom: 4 }}>
                MOST AIRED IN VIEW
              </div>
              {mostAired.map((t) => (
                <button key={t.idx} className="mix-row" onClick={onSelect ? () => onSelect(t) : undefined} disabled={!onSelect}>
                  <span className="mix-tt">
                    <span className="mix-title">{t.title || 'Untitled'}</span>
                    <span className="mix-artist">{t.artist || 'Unknown'}</span>
                  </span>
                  <span className="mix-meta t-nums">{t.plays}×</span>
                </button>
              ))}
            </div>
          )}
        </Card>
      )}

      <Card title="ENERGY" sub="LOW · MED · HIGH">
        <Bar label="LOW" value={energy.low} max={eMax} onClick={tog('energy', 'low')} on={filters?.energy.has('low')} />
        <Bar label="MEDIUM" value={energy.medium} max={eMax} onClick={tog('energy', 'medium')} on={filters?.energy.has('medium')} />
        <Bar label="HIGH" value={energy.high} max={eMax} accent onClick={tog('energy', 'high')} on={filters?.energy.has('high')} />
      </Card>

      <Card title="MOOD FIELD" sub={`${moodTagCount} TAGS`}>
        {moods.length ? (
          moods.map(([m, n]) => (
            <Bar
              key={m}
              label={m}
              value={n}
              max={moodMax}
              accent={m === moods[0]?.[0]}
              onClick={tog('mood', m)}
              on={filters?.moods.has(m)}
            />
          ))
        ) : (
          <span className="t-caption ad-muted">no moods in view</span>
        )}
      </Card>

      <Card title="TEMPO" sub="ACOUSTIC PASS">
        <TempoRiver list={list} />
      </Card>

      <Card title="LOUDNESS" sub={`${pct(loudnessCount)}% MEASURED`}>
        <LoudnessRiver list={list} />
      </Card>

      <Card title="HARMONIC WHEEL" sub={onToggle ? 'CAMELOT · PRESS A KEY' : 'CAMELOT'}>
        <KeyWheel list={list} active={filters?.keys} onPick={onToggle ? (k) => onToggle('key', k) : undefined} />
      </Card>

      <Card title="MODE" sub="MAJOR · MINOR">
        <Bar label="MAJOR" value={mode.major} max={modeMax} accent />
        <Bar label="MINOR" value={mode.minor} max={modeMax} />
      </Card>

      <Card title="VOICE" sub="VOCAL · INSTRUMENTAL">
        <Bar label="VOCAL" value={voice.vocal} max={voiceMax} accent onClick={tog('flag', 'vocal')} on={filters?.flags.has('vocal')} />
        <Bar
          label="INSTRUMENTAL"
          value={voice.instrumental}
          max={voiceMax}
          onClick={tog('flag', 'instrumental')}
          on={filters?.flags.has('instrumental')}
        />
        {voice.unknown > 0 && <Bar label="UNANALYSED" value={voice.unknown} max={voiceMax} />}
      </Card>

      {decades.length > 0 && (
        <Card title="ERA" sub="BY RECORDING YEAR">
          {decades.map(([d, n]) => (
            <Bar key={d} label={`${d}s`} value={n} max={decMax} onClick={tog('decade', String(d))} on={filters?.decades.has(d)} />
          ))}
        </Card>
      )}

      <Card title="SCENES" sub={`${genres.length} GENRES`}>
        {genres.slice(0, 10).map(([g, n]) => (
          <Bar
            key={g}
            label={g}
            value={n}
            max={genreMax}
            accent={g === genres[0]?.[0]}
            onClick={tog('genre', g)}
            on={filters?.genres.has(g)}
          />
        ))}
      </Card>
    </div>
  );
}

// One row of a dossier neighbour list. `node` is the star on this map, or
// null when the track is not on it (a sampled map, a filtered-out archive).
export interface NeighbourRow {
  id: string;
  title: string | null;
  artist: string | null;
  meta: string;
  energyVal: number | null;
  node: ObsTrack | null;
}

export type NeighbourMode = 'sound' | 'text' | 'mix';

// Stars already on the map as neighbour rows (the showcase's spatial nearest).
export function nodeRows(nodes: ObsTrack[]): NeighbourRow[] {
  return nodes.map((n) => ({
    id: n.id,
    title: n.title,
    artist: n.artist,
    meta: `${n.bpm != null ? Math.round(n.bpm) : '—'} · ${n.musicalKey ?? '—'}`,
    energyVal: n.energyVal,
    node: n,
  }));
}

const NEIGHBOUR_TABS: Array<[NeighbourMode, string, string]> = [
  ['sound', 'SOUNDS LIKE', 'nearest by audio (CLAP), the space this map is drawn from'],
  ['text', 'READS LIKE', 'nearest by text: tags, scene and crowd words'],
  ['mix', 'MIXES INTO', 'best tempo and key fits after this track (the Library\'s Mixes)'],
];

function blockText(b: BlockRef): string {
  if (b.kind === 'entry') return `never-play ${b.type}${b.name ? `: ${b.name}` : ''}`;
  return `never-play rule${b.label ? `: ${b.label}` : ''}${b.seasonal ? ' (seasonal)' : ''}`;
}

// DOSSIER — one inspected track, full record. `cover` and `toolbar` are the
// console's own controls (preview, queue, like, block), passed in so the
// landing page's showcase renders this without the admin session behind them.
export function Dossier({
  track,
  detail,
  loading,
  onClose,
  cover,
  toolbar,
  neighbours,
  neighbourMode = 'sound',
  onNeighbourMode,
  onSelect,
}: {
  track: ObsTrack;
  detail: TrackDetail | null;
  loading: boolean;
  onClose: () => void;
  cover?: ReactNode;
  toolbar?: ReactNode;
  neighbours: NeighbourRow[];
  neighbourMode?: NeighbourMode;
  onNeighbourMode?: (m: NeighbourMode) => void;
  onSelect: (t: ObsTrack) => void;
}) {
  const dur = (s: number | null) => (s == null ? '—' : `${Math.floor(s / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}`);
  const d = detail?.track;
  const lastfm = d?.lastfmTags ?? null;
  const crowd = d?.crowdTagGroups ?? (lastfm && lastfm.length ? [{ label: 'Last.fm', tags: lastfm }] : []);
  const discogsUrl = d?.discogsRef && /^(master|release)\/\d+$/.test(d.discogsRef)
    ? `https://www.discogs.com/${d.discogsRef}`
    : null;
  const lyric = d?.lyricExcerpt ?? null;
  const plays = d?.plays ?? track.plays;
  const lastPlayedAt = d?.lastPlayedAt ?? track.lastPlayedAt ?? null;
  const likeCount = d?.likeCount ?? track.likes;
  const likedByOperator = d?.likedByOperator ?? track.likedByOperator;
  const explicit = d?.explicitStatus ?? (track.explicit === true ? 'explicit' : track.explicit === false ? 'clean' : null);
  const year = track.eraYear ?? track.year;
  const tab = NEIGHBOUR_TABS.find(([m]) => m === neighbourMode) ?? NEIGHBOUR_TABS[0]!;
  const missing = neighbourMode === 'mix' && detail?.mixesMissing?.length ? detail.mixesMissing : null;

  return (
    <div className="obs-stack dossier">
      <div className="dossier-head">
        <button className="dossier-back" onClick={onClose}>
          ← BACK
        </button>
        <span className="t-caption ad-muted">TRACK DOSSIER{loading ? ' · LOADING…' : ''}</span>
      </div>

      <div className={'dossier-title-block' + (cover ? ' with-cover' : '')}>
        {cover && <div className="dossier-cover">{cover}</div>}
        <div className="dossier-title-text">
          <div className="t-caption ad-muted">
            {(genreText(track) || 'UNFILED')}
            {year ? ` · ${year}` : ''}
            {explicit === 'explicit' ? ' · EXPLICIT' : ''}
          </div>
          <h2 className="dossier-title">{track.title || 'Untitled'}</h2>
          <div className="dossier-artist">{track.artist || 'Unknown artist'}</div>
          {track.album && (
            <div className="t-caption ad-muted" style={{ marginTop: 4 }}>
              {track.album}
            </div>
          )}
        </div>
      </div>
      {d?.blockedBy && (
        <div className="dossier-blocked t-caption" role="status">
          OFF AIR · {blockText(d.blockedBy)}
        </div>
      )}
      {toolbar}

      <div className="ad-strip dossier-strip">
        <div className="ad-strip-cell">
          <span className="ad-strip-v t-nums">{track.bpm != null ? Math.round(track.bpm) : '—'}</span>
          <span className="t-caption ad-muted">BPM</span>
        </div>
        <div className="ad-strip-cell">
          <span className="ad-strip-v t-nums acc">{track.musicalKey ?? '—'}</span>
          <span className="t-caption ad-muted">KEY</span>
        </div>
        <div className="ad-strip-cell">
          <span className="ad-strip-v t-nums" style={{ textTransform: 'uppercase', fontSize: 13 }}>
            {track.energy ?? '—'}
          </span>
          <span className="t-caption ad-muted">ENERGY</span>
        </div>
        <div className="ad-strip-cell">
          <span className="ad-strip-v t-nums">{dur(track.durationSec)}</span>
          <span className="t-caption ad-muted">LENGTH</span>
        </div>
      </div>

      {plays != null && (
        <div className="ad-strip dossier-strip">
          <div className="ad-strip-cell">
            <span className="ad-strip-v t-nums">{plays.toLocaleString()}</span>
            <span className="t-caption ad-muted">AIRED</span>
          </div>
          <div className="ad-strip-cell" style={{ gridColumn: 'span 2' }}>
            <span className="ad-strip-v" style={{ fontSize: 13 }} title={lastPlayedAt ? new Date(lastPlayedAt).toLocaleString() : undefined}>
              {agoText(lastPlayedAt)}
            </span>
            <span className="t-caption ad-muted">LAST AIRED</span>
          </div>
          <div className="ad-strip-cell">
            <span className={'ad-strip-v t-nums' + (likedByOperator ? ' acc' : '')}>{(likeCount ?? 0).toLocaleString()}</span>
            <span className="t-caption ad-muted">{likedByOperator ? 'LIKES · ♥' : 'LIKES'}</span>
          </div>
        </div>
      )}

      <Card title="TAGS" sub={(track.source ?? '—').toUpperCase()}>
        <div className="t-caption ad-muted" style={{ marginBottom: 8 }}>
          MOOD
        </div>
        <div className="pill-row">
          {track.moods.length ? (
            track.moods.map((m) => (
              <span key={m} className="ad-pill acc">
                {m}
              </span>
            ))
          ) : (
            <span className="t-caption ad-muted">—</span>
          )}
        </div>
        {d?.audioMoods && d.audioMoods.length > 0 && (
          <>
            <div className="t-caption ad-muted" style={{ margin: '12px 0 8px' }}>
              SOUNDS LIKE
            </div>
            <div className="pill-row">
              {d.audioMoods.map((m) => (
                <span
                  key={m}
                  className="ad-pill"
                  title={d.audioMoodScores?.[m] != null ? `cosine ${d.audioMoodScores[m]}` : undefined}
                >
                  {m}
                </span>
              ))}
            </div>
          </>
        )}
        {d?.audioDescriptors && d.audioDescriptors.length > 0 && (
          <>
            <div className="t-caption ad-muted" style={{ margin: '12px 0 8px' }}>
              HEARD
            </div>
            <div className="pill-row">
              {d.audioDescriptors.map((m) => (
                <span
                  key={m}
                  className="ad-pill"
                  title={d.audioDescriptorScores?.[m] != null ? `CLAP guess, cosine ${d.audioDescriptorScores[m]}` : 'CLAP guess'}
                >
                  {m}
                </span>
              ))}
            </div>
          </>
        )}
        {crowd.filter((g) => g.tags.length > 0).map((g) => (
          <Fragment key={g.label}>
            <div className="t-caption ad-muted" style={{ margin: '12px 0 8px' }}>
              {g.label.toUpperCase()}
              {g.label === 'Discogs' && discogsUrl && (
                <>
                  {' · '}
                  <a href={discogsUrl} target="_blank" rel="noreferrer">
                    {d?.discogsRef}
                  </a>
                </>
              )}
            </div>
            <div className="pill-row">
              {g.tags.map((m) => (
                <span key={m} className="ad-pill">
                  {m}
                </span>
              ))}
            </div>
          </Fragment>
        ))}
        <div style={{ marginTop: 14 }}>
          <Meter value={track.energyVal} label="ENERGY" />
          {track.confidence != null && <Meter value={track.confidence} label="TAG CONF" />}
          {track.analysisConfidence != null && <Meter value={track.analysisConfidence} label="ACOUSTIC" />}
          {d?.loudnessLufs != null && (
            <Meter
              value={loudnessToVal(d.loudnessLufs)}
              label="LOUDNESS"
              display={`${d.loudnessLufs.toFixed(1)} LUFS${d.peakDb != null ? ` · ${d.peakDb.toFixed(1)} dB PK` : ''}`}
            />
          )}
        </div>
      </Card>

      <Card
        title="NEIGHBOURS"
        sub={tab[2].toUpperCase()}
        right={
          onNeighbourMode ? (
            <span className="nb-tabs" role="tablist" aria-label="neighbour list">
              {NEIGHBOUR_TABS.map(([m, label]) => (
                <button
                  key={m}
                  role="tab"
                  aria-selected={m === neighbourMode}
                  className={'nb-tab' + (m === neighbourMode ? ' on' : '')}
                  onClick={() => onNeighbourMode(m)}
                >
                  {label}
                </button>
              ))}
            </span>
          ) : undefined
        }
      >
        {neighbours.length ? (
          <div className="mixlist">
            {neighbours.map((n) => (
              <button
                key={n.id}
                className="mix-row"
                onClick={n.node ? () => onSelect(n.node!) : undefined}
                disabled={!n.node}
                title={n.node ? undefined : 'not on this map (sampled or filtered out)'}
              >
                <span className="mix-dot" style={{ background: energyDot(n.energyVal ?? 0.5) }} />
                <span className="mix-tt">
                  <span className="mix-title">{n.title || 'Untitled'}</span>
                  <span className="mix-artist">{n.artist || 'Unknown'}</span>
                </span>
                <span className="mix-meta t-nums">{n.meta}</span>
              </button>
            ))}
          </div>
        ) : (
          <span className="t-caption ad-muted">
            {loading
              ? 'finding neighbours…'
              : missing
                ? `no mixes: this track has no measured ${missing.join(' or ')}`
                : neighbourMode === 'sound'
                  ? 'no audio vector yet'
                  : 'no neighbours'}
          </span>
        )}
      </Card>

      {detail && (
        <Card title="SONG SHAPE" sub="ACOUSTIC TIMELINE">
          <SongShape detail={detail} durationSec={track.durationSec} />
        </Card>
      )}

      {lyric && (
        <Card title="LYRIC" sub="EXCERPT">
          <blockquote className="dossier-lyric">“{lyric}”</blockquote>
        </Card>
      )}

      <Card title="EMBEDDINGS" sub="LEARNED VECTORS">
        <Fingerprint
          vector={detail?.textFingerprint}
          seed={track._eseed}
          dim={768}
          cols={48}
          label="TEXT"
          meta={detail?.textFingerprint ? `${detail.textFingerprint.length}d · ${d?.model || 'model'}` : 'no vector'}
        />
        {detail?.audioFingerprint ? (
          <>
            <div style={{ height: 14 }} />
            <Fingerprint
              vector={detail.audioFingerprint}
              seed={track._eseed ^ 0x9e37}
              dim={512}
              cols={48}
              label="AUDIO"
              meta={`${detail.audioFingerprint.length}d · laion-clap`}
            />
          </>
        ) : null}
      </Card>

      <div className="dossier-foot t-caption ad-muted">
        <div>ID {track.id.slice(0, 16)}…</div>
        <div>
          SOURCE {track.source ?? '—'}
          {d?.taggerVersion ? ` · v${d.taggerVersion}` : ''}
          {d?.model ? ` · ${d.model}` : ''}
        </div>
        {d?.taggedAt && <div>TAGGED {agoText(Date.parse(d.taggedAt))}</div>}
        {d?.introMs != null && (
          <div>
            INTRO {(d.introMs / 1000).toFixed(1)}s
            {d?.analysisVersion != null ? ` · ANALYSIS v${d.analysisVersion}` : ''}
          </div>
        )}
      </div>
    </div>
  );
}

// SELECTION — a lassoed set: what it is, and what to do with it. The actions
// are the console's (`actions`), so this panel holds no server state itself.
export function SelectionPanel({
  tracks,
  onClear,
  onSelect,
  actions,
}: {
  tracks: ObsTrack[];
  onClear: () => void;
  onSelect: (t: ObsTrack) => void;
  actions?: ReactNode;
}) {
  const artists = useMemo(() => new Set(tracks.map((t) => (t.artist || '').trim().toLowerCase()).filter(Boolean)).size, [tracks]);
  const bpms = tracks.map((t) => t.bpm).filter((b): b is number => b != null);
  const bpmLo = bpms.length ? Math.round(Math.min(...bpms)) : null;
  const bpmHi = bpms.length ? Math.round(Math.max(...bpms)) : null;
  const minutes = Math.round(tracks.reduce((a, t) => a + (t.durationSec ?? 0), 0) / 60);
  const genres = useMemo(() => tally(tracks, (t) => trackGenres(t)).slice(0, 6), [tracks]);
  const moods = useMemo(() => tally(tracks, (t) => t.moods).slice(0, 6), [tracks]);
  const never = tracks.filter((t) => t.plays === 0).length;
  const LIST_CAP = 60;
  return (
    <div className="obs-stack">
      <div className="dossier-head">
        <button className="dossier-back" onClick={onClear}>
          × CLEAR
        </button>
        <span className="t-caption ad-muted">SELECTION</span>
      </div>
      <div className="ad-strip obs-strip">
        <div className="ad-strip-cell">
          <span className="ad-strip-v t-nums acc">{tracks.length.toLocaleString()}</span>
          <span className="t-caption ad-muted">TRACKS</span>
        </div>
        <div className="ad-strip-cell">
          <span className="ad-strip-v t-nums">{artists.toLocaleString()}</span>
          <span className="t-caption ad-muted">ARTISTS</span>
        </div>
        <div className="ad-strip-cell">
          <span className="ad-strip-v t-nums" style={{ fontSize: 13 }}>
            {bpmLo == null ? '—' : bpmLo === bpmHi ? bpmLo : `${bpmLo}–${bpmHi}`}
          </span>
          <span className="t-caption ad-muted">BPM</span>
        </div>
        <div className="ad-strip-cell">
          <span className="ad-strip-v t-nums">{minutes.toLocaleString()}</span>
          <span className="t-caption ad-muted">MINUTES</span>
        </div>
      </div>
      {actions}
      <Card title="WHAT IT IS" sub={never ? `${never} NEVER AIRED` : undefined}>
        <div className="pill-row">
          {genres.map(([g, n]) => (
            <span key={g} className="ad-pill">
              {g} · {n}
            </span>
          ))}
        </div>
        {moods.length > 0 && (
          <div className="pill-row" style={{ marginTop: 8 }}>
            {moods.map(([m, n]) => (
              <span key={m} className="ad-pill acc">
                {m} · {n}
              </span>
            ))}
          </div>
        )}
      </Card>
      <Card title="TRACKS" sub={tracks.length > LIST_CAP ? `FIRST ${LIST_CAP}` : undefined}>
        <div className="mixlist">
          {tracks.slice(0, LIST_CAP).map((t) => (
            <button key={t.idx} className="mix-row" onClick={() => onSelect(t)}>
              <span className="mix-dot" style={{ background: energyDot(t.energyVal) }} />
              <span className="mix-tt">
                <span className="mix-title">{t.title || 'Untitled'}</span>
                <span className="mix-artist">{t.artist || 'Unknown'}</span>
              </span>
              <span className="mix-meta t-nums">
                {t.bpm != null ? Math.round(t.bpm) : '—'} · {t.musicalKey ?? '—'}
              </span>
            </button>
          ))}
        </div>
      </Card>
    </div>
  );
}
