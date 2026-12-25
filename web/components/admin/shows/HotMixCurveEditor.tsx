'use client';

// The Hot Mix tempo curve as a graph: % of the show across, BPM up, the tempo
// step as a band around the line. Every edit has more than one way in, because
// a phone has no right-click and a keyboard has no drag: a point drags or takes
// the arrow keys, a press on empty graph or Add point adds one, and right-click,
// Delete or its ✕ removes it. The rules are hot-mix-curve.ts.

import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { cn } from '@/lib/cn';
import { HOT_MIX_BPM_MAX, HOT_MIX_BPM_MIN, HOT_MIX_CURVE_POINTS_MAX } from '@/lib/schemas.generated';
import { Input } from '../../ui/input';
import { Btn } from '../ui';
import {
  addPoint,
  bpmText,
  CURVE_PRESETS,
  curveTempoAt,
  movePoint,
  nextCurvePoint,
  orderPoints,
  plotPoints,
  tempoSpan,
  tempoTicks,
  validAt,
  validBpm,
  type CurvePoint,
} from './hot-mix-curve';

const LEFT = 44;
const RIGHT = 16;
const TOP = 14;
const BOTTOM = 30;
const ARROWS: Record<string, readonly [number, number]> = {
  ArrowUp: [0, 1],
  ArrowDown: [0, -1],
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
};

export function HotMixCurveEditor({
  curve,
  stepPct,
  disabled,
  numberOrText,
  onChange,
}: {
  curve: CurvePoint[];
  stepPct: number;
  disabled: boolean;
  numberOrText: (raw: string) => number | string;
  onChange: (next: CurvePoint[]) => void;
}) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const pointer = useRef('mouse');
  const refocus = useRef<number | null>(null);
  const [width, setWidth] = useState(720);
  const [hover, setHover] = useState<number | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  // The BPM span is held while a point is dragged, or the graph would rescale
  // under the pointer.
  const [drag, setDrag] = useState<{ i: number; span: [number, number] } | null>(null);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const observer = new ResizeObserver(() => setWidth(svg.clientWidth || 720));
    observer.observe(svg);
    // Chromium ignores touch-action on an SVG shape, so a finger on a point has
    // to stop the scroll here. A finger anywhere else still scrolls the page.
    const hold = (e: TouchEvent) => {
      if ((e.target as Element).closest('[data-curve-point]')) e.preventDefault();
    };
    svg.addEventListener('touchstart', hold, { passive: false });
    return () => {
      observer.disconnect();
      svg.removeEventListener('touchstart', hold);
    };
  }, []);

  // Delete on a focused point would otherwise drop the keyboard's place.
  useEffect(() => {
    if (refocus.current == null) return;
    svgRef.current?.querySelector<SVGGElement>(`[data-curve-point="${refocus.current}"]`)?.focus();
    refocus.current = null;
  }, [curve]);

  const points = plotPoints(curve);
  const narrow = width < 560;
  const height = narrow ? 240 : 300;
  const span = drag?.span ?? tempoSpan(points, stepPct);
  const [lo, hi] = span;
  const innerW = Math.max(1, width - LEFT - RIGHT);
  const innerH = height - TOP - BOTTOM;
  const x = (at: number) => LEFT + (innerW * at) / 100;
  const y = (bpm: number) => TOP + (innerH * (hi - bpm)) / (hi - lo);
  const boundedY = (bpm: number) => Math.min(height - BOTTOM, Math.max(TOP, y(bpm)));
  const full = curve.length >= HOT_MIX_CURVE_POINTS_MAX;

  const place = (e: { clientX: number; clientY: number }) => {
    const box = svgRef.current!.getBoundingClientRect();
    const across = Math.min(1, Math.max(0, (e.clientX - box.left - LEFT) / innerW));
    const down = Math.min(1, Math.max(0, (e.clientY - box.top - TOP) / innerH));
    return { at: across * 100, bpm: hi - (hi - lo) * down };
  };

  const addAt = (e: { clientX: number; clientY: number }): number | null => {
    const { at, bpm } = place(e);
    const added = addPoint(curve, at, bpm);
    if (!added) return null;
    onChange(added.curve);
    setSelected(added.index);
    return added.index;
  };

  const remove = (i: number, next: number | null = null) => {
    onChange(curve.filter((_, j) => j !== i));
    setSelected(next);
    setDrag(null);
  };

  const pointOf = (target: EventTarget): number | null => {
    const el = (target as Element).closest('[data-curve-point]');
    return el ? Number(el.getAttribute('data-curve-point')) : null;
  };

  const onPointerDown = (e: PointerEvent<SVGSVGElement>) => {
    pointer.current = e.pointerType;
    // ctrl + press is a Mac's right-click.
    if (disabled || e.button !== 0 || e.ctrlKey) return;
    const hit = pointOf(e.target);
    // A finger adds on a tap (onClick), never as it lands: it may be scrolling.
    if (hit == null && e.pointerType === 'touch') return;
    const i = hit ?? addAt(e);
    if (i == null) return;
    setSelected(i);
    setDrag({ i, span });
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    if (disabled) return;
    const { at, bpm } = place(e);
    if (drag) onChange(movePoint(curve, drag.i, at, bpm));
    else if (e.pointerType === 'mouse') setHover(Math.round(at));
  };

  const onClick = (e: MouseEvent<SVGSVGElement>) => {
    if (!disabled && pointer.current === 'touch' && pointOf(e.target) == null) addAt(e);
  };

  const onContextMenu = (e: MouseEvent<SVGSVGElement>) => {
    const hit = pointOf(e.target);
    if (hit == null) return;
    e.preventDefault();
    // A long press on a phone raises this too, and must not delete.
    if (!disabled && pointer.current !== 'touch' && (e.button === 2 || e.ctrlKey)) remove(hit);
  };

  const onPointKey = (e: KeyboardEvent, p: (typeof points)[number]) => {
    if (disabled) return;
    const arrow = ARROWS[e.key];
    if (arrow) {
      e.preventDefault();
      const by = e.shiftKey ? 5 : 1;
      onChange(movePoint(curve, p.i, p.at + arrow[0] * by, p.bpm + arrow[1] * by));
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      const next = curve.length > 1 ? Math.max(0, p.i - 1) : null;
      refocus.current = next;
      remove(p.i, next);
    }
  };

  const setPoint = (i: number, key: keyof CurvePoint, raw: string) =>
    onChange(curve.map((p, j) => (j === i ? { ...p, [key]: numberOrText(raw) } : p)));

  // Flat to both edges, as the controller reads it.
  const line = [0, ...points.map(p => p.at), 100].map(at => ({ at, bpm: curveTempoAt(points, at) ?? 0 }));
  const outline = (scale: number) => line.map(p => [x(p.at), boundedY(p.bpm * scale)]);
  const path = (pairs: number[][]) => pairs.map(p => p.join(',')).join(' ');

  const active = drag ? drag.i : selected;
  const readAt = (drag ? null : hover) ?? points.find(p => p.i === active)?.at ?? 50;
  const readBpm = curveTempoAt(points, readAt);

  return (
    <div className={cn('grid grid-cols-1 gap-3', disabled && 'opacity-50')}>
      <div className="border border-ink bg-[var(--field)]">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${width} ${height}`}
          height={height}
          role="group"
          aria-label="Tempo curve"
          className={cn('block w-full touch-pan-y select-none', !disabled && !full && 'cursor-crosshair')}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={() => setDrag(null)}
          onPointerCancel={() => setDrag(null)}
          onPointerLeave={() => setHover(null)}
          onClick={onClick}
          onContextMenu={onContextMenu}
        >
          {tempoTicks(span).map(b => (
            <g key={b}>
              <line x1={LEFT} x2={width - RIGHT} y1={y(b)} y2={y(b)} stroke="var(--separator-strong)" />
              <text x={LEFT - 8} y={y(b) + 4} textAnchor="end" className="fill-muted font-mono text-[11px]">{b}</text>
            </g>
          ))}
          {[0, 25, 50, 75, 100].map(at => (
            <g key={at}>
              <line x1={x(at)} x2={x(at)} y1={TOP} y2={height - BOTTOM} stroke="var(--separator-strong)" />
              <text
                x={x(at)}
                y={height - 10}
                textAnchor={at === 0 ? 'start' : at === 100 ? 'end' : 'middle'}
                className="fill-muted font-mono text-[11px]"
              >
                {at === 0 ? 'Start' : at === 100 ? 'End' : `${at}%`}
              </text>
            </g>
          ))}
          {points.length === 0 ? (
            <text x={LEFT + innerW / 2} y={height / 2 - 10} textAnchor="middle" className="fill-muted text-[12px]">
              {narrow ? 'No curve: free within the step' : 'No curve: each track stays within the step of the one before'}
            </text>
          ) : (
            <>
              <polygon points={path([...outline(1 + stepPct / 100), ...outline(1 - stepPct / 100).reverse()])} fill="var(--accent)" fillOpacity={0.14} />
              <polyline points={path(outline(1))} fill="none" stroke="var(--accent)" strokeWidth={2.5} strokeLinejoin="round" />
              {hover != null && !drag && (
                <line x1={x(hover)} x2={x(hover)} y1={TOP} y2={height - BOTTOM} stroke="var(--muted)" strokeDasharray="3 4" />
              )}
              {points.map((p, n) => (
                <g
                  key={p.i}
                  data-curve-point={p.i}
                  role="slider"
                  tabIndex={disabled ? -1 : 0}
                  aria-label={`Point ${n + 1}`}
                  aria-disabled={disabled || undefined}
                  aria-valuemin={HOT_MIX_BPM_MIN}
                  aria-valuemax={HOT_MIX_BPM_MAX}
                  aria-valuenow={p.bpm}
                  aria-valuetext={`${p.at} % of the show, ${bpmText(p.bpm)} BPM`}
                  className={cn('group/point outline-none', !disabled && 'cursor-grab active:cursor-grabbing')}
                  onFocus={() => setSelected(p.i)}
                  onKeyDown={e => onPointKey(e, p)}
                >
                  <circle cx={x(p.at)} cy={y(p.bpm)} r={22} fill="transparent" />
                  <circle
                    cx={x(p.at)}
                    cy={y(p.bpm)}
                    r={13}
                    fill="none"
                    stroke="var(--ink)"
                    strokeWidth={2}
                    className="opacity-0 group-focus-visible/point:opacity-100"
                  />
                  <circle
                    cx={x(p.at)}
                    cy={y(p.bpm)}
                    r={p.i === active ? 8 : 6}
                    fill={p.i === active ? 'var(--accent)' : 'var(--bg)'}
                    stroke="var(--accent)"
                    strokeWidth={2.5}
                  />
                  <text
                    x={Math.min(width - RIGHT - 14, Math.max(LEFT + 16, x(p.at)))}
                    y={y(p.bpm) < TOP + 26 ? y(p.bpm) + 26 : y(p.bpm) - 15}
                    textAnchor="middle"
                    className="pointer-events-none fill-ink font-mono text-[11px] font-semibold"
                  >
                    {bpmText(p.bpm)}
                  </text>
                </g>
              ))}
            </>
          )}
        </svg>
      </div>

      {curve.length === 0 ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
          <span>Start with</span>
          {CURVE_PRESETS.map(preset => (
            <Btn key={preset.label} sm disabled={disabled} onClick={() => onChange(preset.curve.map(p => ({ ...p })))}>
              {preset.label}
            </Btn>
          ))}
        </div>
      ) : readBpm != null && (
        <p className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted">
          <span>At <b className="text-ink tabular-nums">{readAt}%</b> of the show: <b className="text-ink tabular-nums">{bpmText(readBpm)} BPM</b></span>
          <span>
            the DJ picks from{' '}
            <b className="text-ink tabular-nums">
              {bpmText(readBpm * (1 - stepPct / 100))} to {bpmText(readBpm * (1 + stepPct / 100))} BPM
            </b>
          </span>
        </p>
      )}

      {curve.length > 0 && (
        <div
          className="flex flex-wrap gap-2"
          // Typed positions fall into show order once the boxes are left, never
          // between them: a press on another point's ✕ must remove that point.
          onBlur={e => {
            if (e.currentTarget.contains(e.relatedTarget)) return;
            const ordered = orderPoints(curve);
            if (ordered.some((p, i) => p !== curve[i])) onChange(ordered);
          }}
        >
          {curve.map((p, i) => (
            <div
              key={i}
              className={cn(
                'flex items-center gap-1.5 border bg-[var(--field)] py-1 pr-1 pl-2 text-xs text-muted max-sm:w-full',
                i === active ? 'border-[var(--accent)]' : 'border-separator-strong',
              )}
              onFocus={() => setSelected(i)}
            >
              <Input
                aria-label={`Point ${i + 1} position (% of the show)`}
                aria-invalid={!validAt(p.at) || undefined}
                className="h-8 w-16 max-sm:flex-1"
                type="number"
                min={0}
                max={100}
                disabled={disabled}
                value={p.at ?? ''}
                onChange={e => setPoint(i, 'at', e.target.value)}
              />
              <span>%</span>
              <Input
                aria-label={`Point ${i + 1} tempo (BPM)`}
                aria-invalid={!validBpm(p.bpm) || undefined}
                className="h-8 w-16 max-sm:flex-1"
                type="number"
                min={HOT_MIX_BPM_MIN}
                max={HOT_MIX_BPM_MAX}
                disabled={disabled}
                value={p.bpm ?? ''}
                onChange={e => setPoint(i, 'bpm', e.target.value)}
              />
              <span>BPM</span>
              <button
                type="button"
                aria-label={`Remove point ${i + 1}`}
                disabled={disabled}
                className="v3-focus grid size-8 cursor-pointer place-items-center text-muted hover:text-ink disabled:cursor-default"
                onClick={() => remove(i)}
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Btn
          sm
          disabled={disabled || full}
          onClick={() => {
            const { at, bpm } = nextCurvePoint(curve);
            const added = addPoint(curve, at, bpm);
            if (!added) return;
            onChange(added.curve);
            setSelected(added.index);
          }}
        >
          Add point
        </Btn>
        {curve.length > 0 && (
          <Btn sm disabled={disabled} onClick={() => { onChange([]); setSelected(null); }}>Clear curve</Btn>
        )}
        {full && <span className="text-xs text-muted">{HOT_MIX_CURVE_POINTS_MAX} points is the most a curve can hold.</span>}
      </div>
    </div>
  );
}
