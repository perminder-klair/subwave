// @ts-nocheck -- vendored from bilalgursen/liquid-glass@eb79ea7 (MIT), kept verbatim; see README.md
'use client'

import { useEffect, useRef } from 'react'

/**
 * A number whose digits roll to their new value, each on a drum of 0-9: "Spinning counter" of
 * Jakub Antalik's Transitions.dev (https://transitions.dev/detail.html?t=spinning-counter).
 * Not glass: no engine and no picture of the page. The look, the roll, the landing and every
 * number in REEL are that page's, taken as they stand (`look`, `place`, `wave` and the landing
 * are its functions, line for line): a digit that changes turns through the numbers up to its
 * target, 130 ms a number, each column 90 ms after the one before it; the neighbours pass
 * smaller, dimmer and blurred; and the target pulls back (0.94), springs past its place (1.03)
 * and settles in 740 ms. A digit that does not change stays still.
 *
 * What is ours, because this one is fed by a page (a slider being dragged) and not by its own
 * button:
 * - the page's own reads its numbers from CSS custom properties on :root; here they are REEL,
 *   and the lengths that are in em are worked out from the font size of the number itself;
 * - a number that changes while a drum is still turning does not start again from rest: the
 *   drum goes on from where it is, at the roll's mean speed (one number in `stepDur`), and
 *   lands when the value stops. The page's own builds its drums anew and jumps;
 * - `follow`: the drum turns the way the value went, up for a larger number and down for a
 *   smaller one. The page's own always turns one way, so one step down is nine numbers round:
 *   right for a counter, wrong under a thumb;
 * - the number is formatted with Intl.NumberFormat (`locales`, `format`), is on the page before
 *   any script has run, and is read out as one text.
 * Under reduced motion the new number is simply there.
 */
export const REEL = {
  /** Milliseconds a drum takes for one number. */
  stepDur: 130,
  /** Milliseconds between one column starting and the next. */
  stagger: 90,
  ease: [0.35, -0.02, 0.43, 1] as const,
  /** The neighbours of the digit in the middle: how small, how far (em), how dim. */
  sideScale: 0.7,
  sideOffset: 0.52,
  sideOpacity: 0.17,
  /** The digit in the middle while the drum turns: its size and its blur (em). */
  centerScale: 0.9,
  centerBlur: 0.042,
  /** The target pulling back before it lands: how long, how small, how far up (em). */
  anticDur: 100,
  anticScale: 0.94,
  anticLift: 0.125,
  /** The spring it lands on, and how far past its size it goes. */
  landDur: 740,
  landPeak: 1.03,
}
/** The neighbours' blur in px at a font size: max(0.067em, 0.171em - 2.1px). */
const sideBlur = (em: number) => Math.max(0.067 * em, 0.171 * em - 2.1)

const STEP = (50 * Math.PI) / 180 // drum angle between two digits
const ENTER_MS = 120 // rest to rolling
const FADE_END = 1.8 // steps from the middle where a digit is gone
const LAND_AT = 0.6 // steps from the middle where the target starts landing
const ARRIVE_AT = 0.29 // share of the spring where it reaches the middle
const CLEAR_MS = 200 // blur + neighbours clearing at the start of the spring

const CSS = `
.t-reel{--reel-cell:1.2em;display:inline-flex;align-items:center;height:var(--reel-cell);font-variant-numeric:tabular-nums;white-space:pre}
.t-reel-col{position:relative;display:inline-block;height:var(--reel-cell);line-height:var(--reel-cell)}
.t-reel-sizer{visibility:hidden}
.t-reel-digit{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;will-change:transform,filter,opacity}
.t-reel-sep{display:inline-block;height:var(--reel-cell);line-height:var(--reel-cell)}
@media (prefers-reduced-motion:reduce){.t-reel-digit{filter:none!important}}
`

type Tokens = { offset: number; sideBlur: number; centerBlur: number; anticLift: number }
type Look = { angle: number; scale: number; back: number }
type Land = { scale: number; lift: number; opacity: number; arrive: number }
type Column = {
  cells: HTMLElement[]
  /** The digit it is going to, and where the drum is now (a digit and a fraction). */
  digit: number
  pos: number
  from: number
  /** Numbers to turn through, and which way (1: upcoming digits come down from above). */
  total: number
  dir: number
  start: number
  /** Went on from a drum that was already turning: no wait, no easing in, a steady speed. */
  carried: boolean
  landAt?: number
  landFrom?: Look
  done: boolean
}

function bezier([x1, y1, x2, y2]: readonly [number, number, number, number]) {
  const at = (a: number, b: number, t: number) => 3 * a * t * (1 - t) * (1 - t) + 3 * b * t * t * (1 - t) + t * t * t
  return (x: number) => {
    if (x <= 0) return 0
    if (x >= 1) return 1
    let lo = 0
    let hi = 1
    let t = x
    for (let i = 0; i < 20; i++) {
      if (at(x1, x2, t) < x) lo = t
      else hi = t
      t = (lo + hi) / 2
    }
    return at(y1, y2, t)
  }
}
const ease = bezier(REEL.ease)
function smooth(x: number) {
  x = Math.max(0, Math.min(1, x))
  return x * x * (3 - 2 * x)
}
// Damped wave: starts at 1, crosses 0, swings negative (the bounce), ends at 0.
function wave(s: number) {
  return s >= 1 ? 0 : Math.exp(-3 * s) * Math.cos(3 * Math.PI * s) * (1 - s)
}
const WAVE_TROUGH = (() => {
  let low = 0
  for (let i = 1; i < 400; i++) low = Math.min(low, wave(i / 400))
  return -low
})()

const isDigit = (ch: string) => ch >= '0' && ch <= '9'

function buildColumns(el: HTMLElement, str: string) {
  el.replaceChildren()
  const cols: Column[] = []
  for (const ch of str) {
    if (!isDigit(ch)) {
      const sep = document.createElement('span')
      sep.className = 't-reel-sep'
      sep.textContent = ch
      el.appendChild(sep)
      continue
    }
    const col = document.createElement('span')
    col.className = 't-reel-col'
    const sizer = document.createElement('span')
    sizer.className = 't-reel-sizer'
    sizer.textContent = '0'
    col.appendChild(sizer)
    const cells: HTMLElement[] = []
    for (let d = 0; d < 10; d++) {
      const cell = document.createElement('span')
      cell.className = 't-reel-digit'
      cell.textContent = String(d)
      col.appendChild(cell)
      cells.push(cell)
    }
    el.appendChild(col)
    cols.push({ cells, digit: +ch, pos: +ch, from: +ch, total: 0, dir: 1, start: 0, carried: false, done: true })
  }
  return cols
}
function rest(col: Column, digit: number) {
  col.pos = digit
  col.cells.forEach((cell, d) => {
    cell.style.transform = 'none'
    cell.style.filter = 'none'
    cell.style.zIndex = ''
    cell.style.opacity = d === digit ? '1' : '0'
  })
}
function look(dist: number, middle: number): Look {
  const angle = Math.min(dist * STEP, Math.PI / 2)
  // 1 in the middle, 0 at one step away, below 0 further back.
  const face = (Math.cos(angle) - Math.cos(STEP)) / (1 - Math.cos(STEP))
  return {
    angle,
    scale: REEL.sideScale + (middle - REEL.sideScale) * face,
    back: dist <= 1 ? 1 + (REEL.sideOpacity - 1) * dist : REEL.sideOpacity * (1 - (dist - 1) / (FADE_END - 1)),
  }
}
function place(col: Column, pos: number, spread: number, middle: number, o: Tokens, land: Land | null) {
  const radius = o.offset / Math.sin(STEP)
  col.cells.forEach((cell, d) => {
    let p = (((d - pos) % 10) + 10) % 10
    if (p > 5) p -= 10
    const dist = Math.abs(p)
    if (dist >= FADE_END) {
      cell.style.opacity = '0'
      return
    }
    const l = look(dist, middle)
    // Upcoming digits sit above the middle, so the drum turns downward.
    let y = (p < 0 ? 1 : -1) * radius * Math.sin(l.angle)
    const blur = (o.centerBlur + (o.sideBlur - o.centerBlur) * Math.min(dist, 1)) * spread
    const away = Math.max(0, Math.min(1, (dist - 0.3) / 0.5))
    let opacity = l.back * (1 - (1 - spread) * away)
    let scale = l.scale
    let z = 100 - Math.round(dist * 10)
    if (land && d === col.digit) {
      y = y * land.arrive + land.lift
      scale = land.scale
      opacity = land.opacity
      z = 200
    }
    cell.style.transform = `translateY(${y.toFixed(2)}px) scale(${scale.toFixed(4)})`
    cell.style.filter = blur > 0.01 ? `blur(${blur.toFixed(2)}px)` : 'none'
    cell.style.opacity = opacity.toFixed(3)
    cell.style.zIndex = String(z)
  })
}

/** One frame of one column at `t`. Says whether it is still going. */
function step(c: Column, t: number, o: Tokens) {
  if (c.done) return false
  const local = t - c.start
  if (local <= 0) return true
  // Time per number is fixed, so a longer roll takes longer.
  const share = c.total > 0 ? local / (c.total * REEL.stepDur) : 1
  const left = c.total * (1 - (c.carried ? Math.min(1, share) : ease(share)))
  const pos = c.from + c.dir * (c.total - left)
  c.pos = pos
  const enter = c.carried ? 1 : Math.min(1, local / ENTER_MS)
  if (c.landAt === undefined && left < LAND_AT) c.landAt = t
  const since = c.landAt === undefined ? -1 : t - c.landAt
  if (since >= REEL.anticDur + REEL.landDur) {
    rest(c, c.digit)
    c.done = true
    return false
  }
  const middle = 1 + (REEL.centerScale - 1) * enter
  let spread = enter
  let land: Land | null = null
  if (since >= 0) {
    // Start from how the target looks right now, so nothing jumps.
    if (!c.landFrom) c.landFrom = look(left, middle)
    const arrive = 1 - smooth(since / (REEL.anticDur + REEL.landDur * ARRIVE_AT))
    if (since < REEL.anticDur) {
      // Anticipation: eases to anticScale, pulling back against the roll.
      const a = smooth(since / REEL.anticDur)
      land = {
        scale: c.landFrom.scale + (REEL.anticScale - c.landFrom.scale) * a,
        lift: -o.anticLift * a,
        opacity: c.landFrom.back + (1 - c.landFrom.back) * a,
        arrive,
      }
    } else {
      // Spring: snaps into the middle, past 100%, then settles.
      const sp = since - REEL.anticDur
      const sn = sp / REEL.landDur
      const w = wave(sn)
      land = {
        scale: sn < 1 / 6 ? 1 + (REEL.anticScale - 1) * w : 1 - ((REEL.landPeak - 1) * w) / WAVE_TROUGH,
        lift: -o.anticLift * w,
        opacity: 1,
        arrive,
      }
      spread = 1 - Math.min(1, sp / CLEAR_MS)
    }
  }
  place(c, pos, spread, middle, o, land)
  return true
}

export type GlassCounterProps = {
  value: number
  /** The drum turns the way the value went (a slider). Without it, always onward (a counter). */
  follow?: boolean
  /** As Intl.NumberFormat takes them. */
  locales?: Intl.LocalesArgument
  format?: Intl.NumberFormatOptions
  className?: string
}

export function GlassCounter({ value, follow = false, locales, format, className }: GlassCounterProps) {
  const text = new Intl.NumberFormat(locales, format).format(value)
  const reel = useRef<HTMLSpanElement>(null)
  // What React itself puts in the reel, once: the number as plain text, there before any script. The drums take its place and React never writes there again.
  const first = useRef(text).current
  const state = useRef<{ text: string; value: number; cols: Column[] | null; raf: number }>({ text, value, cols: null, raf: 0 })

  useEffect(() => {
    const el = reel.current
    if (!el) return
    const s = state.current
    // The same number, said again (a value that rounds to it): the drums are left as they are.
    if (s.cols && text === s.text) {
      s.value = value
      return
    }
    cancelAnimationFrame(s.raf)
    const before = s.cols
    const cols = buildColumns(el, text)
    const dir = follow && value < s.value ? -1 : 1
    const oldDigits = s.text.replace(/\D/g, '')
    s.cols = cols
    s.text = text
    s.value = value
    if (!before || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      cols.forEach((c) => rest(c, c.digit))
      return
    }
    const em = parseFloat(getComputedStyle(el).fontSize) || 16
    const o: Tokens = { offset: REEL.sideOffset * em, sideBlur: sideBlur(em), centerBlur: REEL.centerBlur * em, anticLift: REEL.anticLift * em }
    const now = performance.now()
    cols.forEach((c, i) => {
      // Each column starts where its drum was, aligned from the right: mid-turn if it was turning, else on its digit of the old number.
      const fromEnd = cols.length - 1 - i
      const was = before[before.length - 1 - fromEnd]
      c.carried = !!was && !was.done
      // Still on its way to the same digit (another column changed): it goes on exactly as it was.
      if (was && c.carried && was.digit === c.digit && was.start <= now) {
        Object.assign(c, { from: was.from, total: was.total, dir: was.dir, start: was.start, carried: was.carried, landAt: was.landAt, landFrom: was.landFrom, done: false })
        step(c, now, o)
        return
      }
      c.from = c.carried ? (((was.pos % 10) + 10) % 10) : +(oldDigits[oldDigits.length - 1 - fromEnd] ?? 0)
      c.dir = dir
      c.total = (((c.digit - c.from) * dir) % 10 + 10) % 10
      // A drum caught a hair past its digit goes back to it, not all the way round.
      if (c.carried && c.total > 9.5) {
        c.dir = -dir
        c.total = 10 - c.total
      }
      c.start = c.carried ? now : now + i * REEL.stagger
      c.done = !c.carried && c.from === c.digit // nothing to do
      if (c.done) rest(c, c.digit)
      else if (c.carried) step(c, now + 0.01, o)
      else rest(c, c.from)
    })
    const tick = () => {
      const t = performance.now()
      let running = false
      for (const c of cols) if (step(c, t, o)) running = true
      if (running) s.raf = requestAnimationFrame(tick)
    }
    tick()
  }, [text, value, follow])

  useEffect(() => () => cancelAnimationFrame(state.current.raf), [])

  return (
    <span className={className}>
      <style href="glass-counter" precedence="default">
        {CSS}
      </style>
      <span ref={reel} aria-hidden className="t-reel" suppressHydrationWarning>
        {first}
      </span>
      <span className="sr-only">{text}</span>
    </span>
  )
}

export default GlassCounter
