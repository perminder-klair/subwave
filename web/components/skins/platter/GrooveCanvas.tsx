'use client';

// Platter's canvas: one WebGL2 picture behind the whole face, and the one loop
// that moves it. The skin says what is on and where the record sits; this turns
// the record, tracks the needle in, changes one record for the next and flies
// the camera, all from groove.ts, and draws through grooveShader.ts.
//
// It wants a real GPU. Where WebGL2 is missing or done in software it says so
// (onSupport) and the skin draws its flat deck instead.
//
// The loop runs only while something moves. Calm (lite, reduced motion) it never
// runs: the picture is a still, drawn again when what it shows has moved on.

import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { createColorProbe, lightness, readThemeRgb, THEME_RGB_FALLBACK, watchTheme, type Rgb, type ThemeRgb } from '@/lib/theme-rgb';
import { useCoverColors } from '@/hooks/useCoverColors';
import { ease, levelsFromBins, restPulse, stepPulse, syntheticLevels } from '../levels';
import {
  DISC, DIVE_SEC, LINE_SPAN, PLAIN_LEVEL, REST_RADIUS, RISE_SEC, SHAPE_POINTS, armAt, changeAt, clamp, discFor,
  grooveInks, lerp, linesNear, needleRadius, pose, seat, smooth, turnSeen, type Disc, type WallLine,
} from './groove';
import { FRAGMENT, UNIFORM_NAMES, VERTEX } from './grooveShader';
import { ROWS, ROW, drawLabel, wordPress } from './prints';

/** Where the arm is: off the record, over it while the stream locks, or in the groove. */
export type Needle = 'parked' | 'over' | 'down';

export interface GrooveCanvasProps {
  /** The box the record sits in, seen from above. */
  boxRef: RefObject<HTMLElement | null>;
  /** The song on air; null between songs, which leaves the record as it is. */
  songKey: string | null;
  startedAt: number | null;
  duration: number | undefined;
  bpm: number | null | undefined;
  title: string;
  artist: string;
  stationName: string;
  coverSrc: string | null;
  /** groove.ts cutShape; null while it isn't known, or never will be. */
  shape: Uint8Array | null;
  lines: readonly WallLine[];
  needle: Needle;
  /** Down in the groove, or on the way. */
  dive: boolean;
  calm: boolean;
  /** Changes when a still picture has gone out of date. */
  still: string | number;
  /** One frame of the analyser, or null where it can't be read. */
  read: () => Uint8Array | null;
  onSupport: (real: boolean) => void;
  /** The camera has set off down, or up: a change of songs brings it up by
   *  itself, whatever `dive` says. */
  onDown: (down: boolean) => void;
}

type Uniforms = Record<(typeof UNIFORM_NAMES)[number], WebGLUniformLocation | null>;

/** Real pixels: a large laptop screen, and less for a phone or a tablet. */
const MOST = 3_000_000;
const MOST_TOUCH = 1_300_000;
/** The detail it may fall to when the frames come slowly. */
const LEAST_DETAIL = 0.4;
/** From above, a touch screen gets every other frame: the record's turn is all
 *  that moves, and its battery is what pays. */
const TOUCH_FRAME_MS = 30;

const SHAPE_UNIT = 0;
const LABEL_UNIT = 1;
const WORDS_UNIT = 2;

const unit = (c: Rgb): [number, number, number] => [c[0] / 255, c[1] / 255, c[2] / 255];
const parse = (css: string | null): Rgb | null => {
  const m = css && /(\d+)\D+(\d+)\D+(\d+)/.exec(css);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};

interface Pipe {
  u: Uniforms;
  textures: readonly [WebGLTexture, WebGLTexture, WebGLTexture];
}

function build(gl: WebGL2RenderingContext): Pipe | null {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.bindVertexArray(gl.createVertexArray());
  const u = Object.fromEntries(UNIFORM_NAMES.map(name => [name, gl.getUniformLocation(program, name)])) as Uniforms;
  gl.uniform1i(u.uShape, SHAPE_UNIT);
  gl.uniform1i(u.uLabel, LABEL_UNIT);
  gl.uniform1i(u.uWords, WORDS_UNIT);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
  const texture = (at: number, mips: boolean) => {
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + at);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (mips && aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    return t;
  };
  const textures = [texture(SHAPE_UNIT, false), texture(LABEL_UNIT, true), texture(WORDS_UNIT, true)] as const;
  const plain = new Uint8Array(SHAPE_POINTS).fill(PLAIN_LEVEL * 255);
  gl.activeTexture(gl.TEXTURE0 + SHAPE_UNIT);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, SHAPE_POINTS, 1, 0, gl.RED, gl.UNSIGNED_BYTE, plain);
  gl.activeTexture(gl.TEXTURE0 + LABEL_UNIT);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([236, 229, 214, 255]));
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.activeTexture(gl.TEXTURE0 + WORDS_UNIT);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, ROW.width, ROW.height * ROWS, 0, gl.RED, gl.UNSIGNED_BYTE, null);
  gl.generateMipmap(gl.TEXTURE_2D);
  return { u, textures };
}

/** The record in the picture, which through a change is still the last song's. */
interface Pressed {
  key: string | null;
  disc: Disc;
  startedAt: number | null;
  /** Where the song stood when the next one came on; it goes no further. */
  heldAt: number | null;
  lines: readonly WallLine[];
}

interface Show {
  /** Draw one frame `dt` seconds on. True while there is more to come. */
  step(dt: number, now: number): boolean;
  /** Put everything where it ends up, and draw that. */
  settle(): void;
  /** What the skin says changed: texture or colour work may be due. */
  sync(): void;
  free(): void;
}

export default function GrooveCanvas(props: GrooveCanvasProps) {
  const host = useRef<HTMLDivElement>(null);
  const colours = useCoverColors(props.coverSrc);
  // Written after each render and read by the loop, so a poll that changes
  // nothing on the record never restarts it.
  const now = useRef({ ...props, colours });
  const wake = useRef(() => {});
  const show = useRef<Show | null>(null);
  useLayoutEffect(() => { now.current = { ...props, colours }; });

  useEffect(() => {
    const box = host.current;
    if (!box) return;
    const canvas = document.createElement('canvas');
    canvas.className = 'absolute inset-0 h-full w-full';
    box.appendChild(canvas);
    const made = start(canvas, now, () => wake.current());
    show.current = made;
    now.current.onSupport(!!made);
    if (!made) {
      canvas.remove();
      return;
    }

    const touch = window.matchMedia('(pointer: coarse)').matches;
    let frame = 0;
    let last = 0;
    const tick = (at: number) => {
      const { calm, dive } = now.current;
      if (calm) {
        frame = 0;
        last = 0;
        made.settle();
        return;
      }
      if (touch && !dive && last && at - last < TOUCH_FRAME_MS) {
        frame = requestAnimationFrame(tick);
        return;
      }
      // Capped, so a tab coming back doesn't jump.
      const dt = last ? Math.min(0.1, (at - last) / 1000) : 0;
      last = at;
      const more = made.step(dt, at / 1000);
      frame = more ? requestAnimationFrame(tick) : 0;
      if (!more) last = 0;
    };
    wake.current = () => { if (!frame) frame = requestAnimationFrame(tick); };
    wake.current();

    const resized = new ResizeObserver(() => wake.current());
    resized.observe(canvas);
    return () => {
      wake.current = () => {};
      show.current = null;
      cancelAnimationFrame(frame);
      resized.disconnect();
      made.free();
      canvas.remove();
    };
  }, []);

  const { songKey, startedAt, duration, title, artist, stationName, coverSrc, shape, lines, needle, dive, calm, still } = props;
  useEffect(() => {
    show.current?.sync();
    wake.current();
  }, [songKey, startedAt, duration, title, artist, stationName, coverSrc, shape, lines, needle, dive, calm, still, colours]);

  return <div ref={host} aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden" />;
}

type Now = RefObject<GrooveCanvasProps & { colours: ReturnType<typeof useCoverColors> }>;

function start(canvas: HTMLCanvasElement, props: Now, wake: () => void): Show | null {
  const gl = canvas.getContext('webgl2', {
    antialias: false, depth: false, stencil: false, alpha: false, powerPreference: 'high-performance', failIfMajorPerformanceCaveat: true,
  });
  const press = gl && wordPress();
  let pipe = gl && build(gl);
  if (!gl || !press || !pipe) return null;

  const most = window.matchMedia('(pointer: coarse)').matches ? MOST_TOUCH : MOST;
  const probe = createColorProbe();
  const readTheme = (): ThemeRgb => (probe ? readThemeRgb(canvas, probe) : THEME_RGB_FALLBACK);
  let theme = readTheme();

  let on: Pressed = { key: null, disc: discFor(null), startedAt: null, heldAt: null, lines: [] };
  /** When the change of records began, on the loop's clock; null outside one. */
  let changing: { at: number | null; wait: number } | null = null;
  let inks: { quiet: number[]; loud: number[] } | null = null;
  let k = 0;
  let trip = { from: 0, to: 0, at: 0 };
  let lift = 1;
  let swing = 1;
  let spin = 0;
  let speed = 0;
  let cut = 0;
  let tip = -0.8;
  let level = 0;
  const pulse = restPulse();
  const lean: [number, number] = [0, 0];
  const point: [number, number] = [0, 0];
  let detail = 1;
  let slow = { frames: 0, time: 0, good: 0 };
  // What each texture holds, so a render that changed nothing uploads nothing.
  let shapeUp: Uint8Array | null = null;
  let labelUp = '';
  const rows: Array<string> = Array(ROWS).fill('');

  const secNow = () => {
    if (on.heldAt != null) return on.heldAt;
    return on.startedAt == null ? 0 : clamp((Date.now() - on.startedAt) / 1000, 0, on.disc.length);
  };

  const wantInks = () => {
    const { colours } = props.current;
    return grooveInks({ vibrant: parse(colours.vibrant), average: parse(colours.average) }, theme);
  };

  const putLabel = (art: HTMLImageElement | null) => {
    if (gl.isContextLost()) return;
    const { stationName, title, artist } = props.current;
    gl.activeTexture(gl.TEXTURE0 + LABEL_UNIT);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, drawLabel(art, { station: stationName, title, artist }));
    } catch {
      // A cover the browser won't let a page read: the paper label stands in.
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, drawLabel(null, { station: stationName, title, artist }));
    }
    gl.generateMipmap(gl.TEXTURE_2D);
  };
  const label = () => {
    const { coverSrc, title, artist, stationName } = props.current;
    const want = [coverSrc, title, artist, stationName].join('\n');
    if (want === labelUp) return;
    labelUp = want;
    if (!coverSrc) return putLabel(null);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    const land = (art: HTMLImageElement | null) => () => {
      if (labelUp !== want) return;
      putLabel(art);
      wake();
    };
    img.onload = land(img);
    img.onerror = land(null);
    img.src = coverSrc;
  };

  const shape = () => {
    const want = props.current.shape;
    if (want === shapeUp) return;
    if (!shapeUp) cut = 0;
    shapeUp = want;
    if (!want || gl.isContextLost()) return;
    gl.activeTexture(gl.TEXTURE0 + SHAPE_UNIT);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, SHAPE_POINTS, 1, gl.RED, gl.UNSIGNED_BYTE, want);
  };

  /** The song now on goes onto the record in the picture. */
  const take = () => {
    const { songKey, startedAt, duration, lines } = props.current;
    const fresh = songKey !== on.key;
    on = { key: songKey, disc: discFor(duration), startedAt, heldAt: null, lines };
    if (fresh) { shapeUp = null; cut = 0; inks = null; }
    shape();
    label();
  };

  const words = (sec: number): Float32Array => {
    const out = new Float32Array(12).fill(-1);
    let printed = false;
    linesNear(on.lines, sec).forEach(({ index, line }, i) => {
      const row = index % ROWS;
      out.set([line.from, line.to, row], i * 3);
      const what = `${on.key}\n${index}\n${line.text}\n${(line.to - line.from).toFixed(2)}`;
      if (rows[row] === what) return;
      rows[row] = what;
      press.draw(line);
      gl.activeTexture(gl.TEXTURE0 + WORDS_UNIT);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, row * ROW.height, gl.RED, gl.UNSIGNED_BYTE, press.canvas);
      printed = true;
    });
    if (printed) gl.generateMipmap(gl.TEXTURE_2D);
    return out;
  };

  const draw = (now: number, record: { slide: number; drop: number }) => {
    const at = canvas.getBoundingClientRect();
    const stage = props.current.boxRef.current?.getBoundingClientRect();
    if (!pipe || gl.isContextLost() || !stage || at.width < 1 || at.height < 1) return;
    const { u } = pipe;
    const full = Math.min(window.devicePixelRatio || 1, Math.sqrt(most / (at.width * at.height)));
    const scale = full * detail;
    const w = Math.max(1, Math.round(at.width * scale));
    const h = Math.max(1, Math.round(at.height * scale));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    gl.viewport(0, 0, w, h);

    const { disc } = on;
    const sec = secNow();
    const groove = needleRadius(disc, sec);
    const radius = lerp(groove, REST_RADIUS * disc.unit, swing);
    const arm = armAt(radius / disc.unit);
    const place = seat({ left: stage.left - at.left, top: stage.top - at.top, width: stage.width, height: stage.height }, stage.width > stage.height * 0.8 && at.width >= 900);
    const cam = pose({ width: at.width, height: at.height, ...place }, disc, radius, arm.angle, k, lean, now);
    const seen = turnSeen(disc, radius, k);
    const c = Math.cos(arm.angle);
    const s = Math.sin(arm.angle);

    gl.uniform2f(u.uRes, w, h);
    gl.uniform2f(u.uShift, ...cam.shift);
    gl.uniform3f(u.uEye, ...cam.eye);
    gl.uniform3f(u.uAhead, ...cam.ahead);
    gl.uniform3f(u.uRight, ...cam.right);
    gl.uniform3f(u.uUp, ...cam.up);
    gl.uniform1f(u.uFov, cam.fov);
    gl.uniform1f(u.uR, radius);
    gl.uniform1f(u.uOff, radius - groove);
    gl.uniform1f(u.uSec, sec);
    gl.uniform1f(u.uLength, disc.length);
    gl.uniform1f(u.uTurn, disc.turn);
    gl.uniform1f(u.uSeen, seen);
    gl.uniform1f(u.uK, k);
    gl.uniform1f(u.uKick, pulse.kick);
    gl.uniform1f(u.uLevel, level);
    gl.uniform1f(u.uSpin, spin - arm.angle);
    gl.uniform1f(u.uUnit, disc.unit);
    gl.uniform3f(u.uRadii, DISC.out * disc.unit, DISC.in * disc.unit, DISC.label * disc.unit);
    gl.uniform3f(u.uRecord, record.slide * disc.unit * c, -record.slide * disc.unit * s, record.drop * disc.unit);
    gl.uniform2f(u.uArmDir, ...arm.dir);
    gl.uniform1f(u.uArmLen, arm.length * disc.unit);
    gl.uniform1f(u.uLift, lift * 0.13 * disc.unit);
    gl.uniform1f(u.uTip, tip);
    gl.uniform1f(u.uCool, lerp(11, 2.6, k));
    gl.uniform1f(u.uCut, cut);
    gl.uniform1f(u.uSpan, LINE_SPAN);
    gl.uniform1f(u.uRows, ROWS);
    gl.uniform3fv(u.uLines, words(sec));
    gl.uniform3fv(u.uBg, unit(theme.bg));
    gl.uniform3fv(u.uAccent, unit(theme.accent));
    gl.uniform1f(u.uDark, lightness(theme.bg) < 0.5 ? 1 : 0);
    gl.uniform3fv(u.uQuiet, inks?.quiet ?? unit(theme.accent2));
    gl.uniform3fv(u.uLoud, inks?.loud ?? unit(theme.accent));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  /** The groove's level under the needle, for how deep its tip sits. */
  const under = () => {
    if (!shapeUp) return PLAIN_LEVEL;
    const i = clamp(Math.floor((secNow() / on.disc.length) * SHAPE_POINTS), 0, SHAPE_POINTS - 1);
    return lerp(PLAIN_LEVEL, (shapeUp[i] ?? 0) / 255, cut);
  };
  const tipFor = () => -(0.72 + 0.36 * under()) + 0.03;

  /** Follows the inks the cover and the theme call for. */
  const colour = (dt: number) => {
    // The record on its way out keeps its own.
    if (inks && props.current.songKey !== on.key) return;
    const want = wantInks();
    const quiet = unit(want.quiet);
    const loud = unit(want.loud);
    if (!inks || dt <= 0) inks = { quiet, loud };
    else inks = {
      quiet: quiet.map((v, i) => ease(inks?.quiet[i] ?? v, v, 4, dt)),
      loud: loud.map((v, i) => ease(inks?.loud[i] ?? v, v, 4, dt)),
    };
  };

  /** Frames that come slowly cost detail, and ones that don't win it back. */
  const watch = (dt: number) => {
    slow.frames += 1;
    slow.time += dt;
    if (slow.time < 0.8) return;
    const fps = slow.frames / slow.time;
    // From above on a touch screen the loop itself is what holds the rate down.
    const held = most === MOST_TOUCH && !props.current.dive;
    const good = fps > (held ? 28 : 56);
    const poor = fps < (held ? 22 : 42);
    slow = { frames: 0, time: 0, good: good ? slow.good + 1 : 0 };
    if (poor) detail = Math.max(LEAST_DETAIL, detail * 0.84);
    else if (slow.good >= 5 && detail < 1) { detail = Math.min(1, detail * 1.08); slow.good = 0; }
  };

  const onPoint = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') return;
    const at = canvas.getBoundingClientRect();
    point[0] = clamp(((e.clientX - at.left) / Math.max(1, at.width)) * 2 - 1, -1, 1);
    point[1] = clamp(((e.clientY - at.top) / Math.max(1, at.height)) * 2 - 1, -1, 1);
  };
  window.addEventListener('pointermove', onPoint, { passive: true });
  const unwatch = watchTheme(() => { theme = readTheme(); wake(); });
  // Without preventDefault the context is never handed back.
  const lost = (e: Event) => e.preventDefault();
  const restored = () => {
    pipe = build(gl);
    shapeUp = null;
    labelUp = '';
    rows.fill('');
    shape();
    label();
    wake();
  };
  canvas.addEventListener('webglcontextlost', lost);
  canvas.addEventListener('webglcontextrestored', restored);

  return {
    sync() {
      const { songKey, startedAt, duration, lines, needle, calm } = props.current;
      if (songKey == null || changing) return;
      if (on.key == null || calm) return take();
      if (songKey === on.key) {
        // The same song: its place, its length, its words or its shape came in.
        on = { ...on, startedAt, disc: discFor(duration), lines };
        shape();
        label();
        return;
      }
      // Nobody is listening to the old one: just put the new record on.
      if (needle === 'parked') return take();
      on = { ...on, heldAt: secNow() };
      changing = { at: null, wait: k * RISE_SEC * 0.7 };
    },

    step(dt, now) {
      const { needle, dive, bpm, read } = props.current;
      let record = { slide: 0, drop: 0 };
      if (changing) {
        changing.at ??= now;
        const c = changeAt(now - changing.at, changing.wait);
        record = c;
        lift = c.lift;
        swing = c.swing;
        if (c.swapped && on.key !== props.current.songKey && props.current.songKey != null) take();
        if (c.done) {
          changing = null;
          // One that came in while the arm was up: the skin won't say it again.
          if (props.current.songKey != null && props.current.songKey !== on.key) {
            on = { ...on, heldAt: secNow() };
            changing = { at: null, wait: 0 };
          } else take();
        }
      } else {
        // Up before it swings off, and round before it comes down.
        const swingTo = needle === 'parked' ? 1 : 0;
        if (swingTo === 0 || lift > 0.6) swing = settleTo(ease(swing, swingTo, 3.6, dt), swingTo);
        const liftTo = needle === 'down' && swing < 0.03 ? 0 : 1;
        lift = settleTo(ease(lift, liftTo, 6, dt), liftTo);
      }

      const landed = !changing && lift < 0.02 && swing === 0;
      const to = dive && !changing && (landed || k > 0) ? 1 : 0;
      if (to !== trip.to) {
        trip = { from: k, to, at: now };
        props.current.onDown(to === 1);
      }
      if (k !== to) {
        const whole = (to ? DIVE_SEC : RISE_SEC) * Math.max(0.25, Math.abs(to - trip.from));
        const done = (now - trip.at) / whole;
        k = done >= 1 ? to : lerp(trip.from, to, smooth(done));
      }

      const sounding = needle === 'down' && !changing;
      const bins = sounding ? read() : null;
      const hears = !sounding ? { bass: 0, level: 0 }
        : bins ? levelsFromBins(bins)
          : bpm && bpm > 0 ? syntheticLevels(now, bpm) : { bass: 0, level: 0.4 };
      stepPulse(pulse, hears, dt);
      level = pulse.level;
      // The motor stops with the listener, and stays on through a change.
      speed = settleTo(ease(speed, needle === 'parked' ? 0 : 1, 2.4, dt), needle === 'parked' ? 0 : 1);
      const radius = needleRadius(on.disc, secNow());
      spin = (spin - (Math.PI * 2 / turnSeen(on.disc, radius, k)) * speed * dt) % (Math.PI * 2);
      cut = shapeUp ? settleTo(ease(cut, 1, 2.2, dt), 1) : settleTo(ease(cut, 0, 2.2, dt), 0);
      tip = ease(tip, tipFor(), 7, dt);
      lean[0] = ease(lean[0], point[0], 5, dt);
      lean[1] = ease(lean[1], point[1], 5, dt);
      colour(dt);
      draw(now, record);
      watch(dt);
      const leaning = Math.abs(lean[0] - point[0]) + Math.abs(lean[1] - point[1]) > 0.01;
      return needle !== 'parked' || !!changing || speed > 0 || k > 0 || swing < 1 || lift < 1 || pulse.kick > 0.01 || leaning
        || (shapeUp ? cut < 1 : cut > 0);
    },

    settle() {
      const { needle, dive } = props.current;
      changing = null;
      if (props.current.songKey != null) take();
      swing = needle === 'parked' ? 1 : 0;
      lift = needle === 'down' ? 0 : 1;
      k = dive && needle === 'down' ? 1 : 0;
      if (trip.to !== k) props.current.onDown(k === 1);
      trip = { from: k, to: k, at: 0 };
      speed = 0;
      cut = shapeUp ? 1 : 0;
      tip = tipFor();
      Object.assign(pulse, restPulse());
      level = 0.5;
      lean[0] = lean[1] = 0;
      detail = 1;
      colour(0);
      draw(0, { slide: 0, drop: 0 });
    },

    free() {
      window.removeEventListener('pointermove', onPoint);
      unwatch();
      canvas.removeEventListener('webglcontextlost', lost);
      canvas.removeEventListener('webglcontextrestored', restored);
      // Hand the memory back now, not at garbage collection: iOS caps it.
      press.canvas.width = press.canvas.height = 0;
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };
}

/** An ease that arrives, so a loop waiting for it can stop. */
function settleTo(v: number, to: number): number {
  return Math.abs(v - to) < 0.002 ? to : v;
}
