'use client';

// Unfocus mode's picture: one WebGL fragment shader (./unfocus.ts) stretched
// over the page, above the washes and below the type.
//
// The budget is the same iPad the washes were tuned on. The canvas is drawn
// small and stretched by CSS (backingSize), the loop is one draw call a frame,
// and it stops while the tab is hidden. Under lite mode or reduced motion
// (`calm`) there is no loop at all: one still frame, repainted only when the
// colours, the theme or the box change. Where WebGL is missing or the context
// is lost for good, nothing is drawn and the washes beneath simply show.
//
// The music reaches the picture through the shared analyser (bass pushes the
// warp and the rings, level the brightness and the pace); where that can't be
// read, a pulse at the track's tempo stands in (syntheticLevels).

import { useEffect, useRef } from 'react';
import { usePlayerAudio } from '@/components/player/PlayerCore';
import { useAnalyser } from '@/lib/hooks';
import { createColorProbe, lightness, readThemeRgb, THEME_RGB_FALLBACK, watchTheme, type Rgb } from '@/lib/theme-rgb';
import {
  backingSize,
  ease,
  FRAGMENT_SHADER,
  levelsFromBins,
  parseRgb,
  syntheticLevels,
  VERTEX_SHADER,
  type Rgb01,
} from './unfocus';

/* How fast the picture's colours follow a new cover, per second: a few
   seconds of dissolve, quick beside the washes' twenty. */
const COLOUR_RATE = 0.5;

const UNIFORMS = ['uRes', 'uTime', 'uA', 'uB', 'uC', 'uDark', 'uBass', 'uLevel'] as const;
type Uniforms = Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>;

const unit = (c: Rgb): Rgb01 => [c[0] / 255, c[1] / 255, c[2] / 255];

function compile(gl: WebGLRenderingContext): Uniforms | null {
  const shader = (type: number, src: string) => {
    const s = gl.createShader(type);
    if (!s) return null;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
  };
  const vs = shader(gl.VERTEX_SHADER, VERTEX_SHADER);
  const fs = shader(gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
  const program = gl.createProgram();
  if (!vs || !fs || !program) return null;
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);

  // One triangle that covers the clip square.
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const pos = gl.getAttribLocation(program, 'aPos');
  gl.enableVertexAttribArray(pos);
  gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);

  const u = {} as Uniforms;
  for (const name of UNIFORMS) u[name] = gl.getUniformLocation(program, name);
  return u;
}

export default function DriftUnfocus({ vibrant, average, playing, bpm, calm }: {
  /** The cover's two colours, as useCoverColors gives them; null before a
   *  cover resolves, when the theme's own stand in. */
  vibrant: string | null;
  average: string | null;
  /** Sound is coming out: the picture follows it. */
  playing: boolean;
  bpm?: number | null;
  /** Lite mode or reduced motion: one still frame. */
  calm: boolean;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const { audioRef } = usePlayerAudio();
  const { read } = useAnalyser(audioRef, playing && !calm);

  // Read by the loop every frame, so a new cover or tempo never rebuilds the
  // context.
  const live = useRef({ vibrant, average, playing, bpm });
  live.current = { vibrant, average, playing, bpm };
  const repaintRef = useRef<(() => void) | null>(null);
  useEffect(() => { repaintRef.current?.(); }, [vibrant, average]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    // The canvas belongs to this effect, not to React: the cleanup below
    // gives its context up, a canvas never hands out a second one, and the
    // effect runs again on the same host (a change of `calm`, and twice on
    // mount under StrictMode).
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    canvas.className = 'absolute inset-0 h-full w-full';
    host.appendChild(canvas);
    const discard = () => {
      canvas.width = canvas.height = 0;
      canvas.remove();
    };
    const gl = canvas.getContext('webgl', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'low-power',
    });
    if (!gl) return discard;
    let u = compile(gl);
    if (!u) return discard;

    const probe = createColorProbe();
    let theme = probe ? readThemeRgb(canvas, probe) : THEME_RGB_FALLBACK;
    const targets = (): [Rgb01, Rgb01, Rgb01] => [
      parseRgb(live.current.vibrant) ?? unit(theme.accent),
      parseRgb(live.current.average) ?? unit(theme.muted),
      unit(theme.accent2),
    ];
    // Starts on its targets: the wrapper's own fade brings the picture in.
    const colours = targets().map(c => [...c]) as [number[], number[], number[]];

    let raf = 0;
    let last = 0;
    let time = 0;
    let bass = 0;
    let level = 0;
    let lost = false;

    const fit = (): boolean => {
      const [w, h] = backingSize(canvas.clientWidth, canvas.clientHeight);
      if (w === 0 || h === 0) return false;
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      return true;
    };

    const draw = () => {
      if (lost || !u || !fit()) return;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(u.uRes, canvas.width, canvas.height);
      gl.uniform1f(u.uTime, time);
      gl.uniform3fv(u.uA, colours[0]);
      gl.uniform3fv(u.uB, colours[1]);
      gl.uniform3fv(u.uC, colours[2]);
      gl.uniform1f(u.uDark, lightness(theme.bg) < 0.6 ? 1 : 0);
      gl.uniform1f(u.uBass, bass);
      gl.uniform1f(u.uLevel, level);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    const snapColours = () => {
      targets().forEach((c, i) => { colours[i] = [...c]; });
    };

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      // A long gap is a hidden tab coming back, not a frame: don't leap.
      const dt = Math.min(0.1, last ? (now - last) / 1000 : 0);
      last = now;

      const { playing: on, bpm: tempo } = live.current;
      let want = { bass: 0, level: 0.12 };
      if (on) {
        const bins = read();
        want = bins ? levelsFromBins(bins) : syntheticLevels(now / 1000, tempo);
      }
      // Fast up, slow down, so a kick lands and then lets go.
      bass = ease(bass, want.bass, want.bass > bass ? 18 : 3.5, dt);
      level = ease(level, want.level, want.level > level ? 6 : 1.5, dt);
      // The clock is integrated, so a louder passage runs faster without the
      // picture jumping when the level changes.
      time += dt * (0.55 + 0.9 * level);

      targets().forEach((c, i) => {
        const cur = colours[i];
        if (!cur) return;
        for (let k = 0; k < 3; k++) cur[k] = ease(cur[k] ?? 0, c[k] ?? 0, COLOUR_RATE, dt);
      });
      draw();
    };

    const still = () => {
      // The still frame: a fixed, pleasing moment of the field at rest.
      time = 12;
      bass = 0;
      level = 0.3;
      snapColours();
      draw();
    };

    const start = () => {
      cancelAnimationFrame(raf);
      last = 0;
      if (calm) still();
      else raf = requestAnimationFrame(frame);
    };

    repaintRef.current = calm ? still : null;

    const ro = new ResizeObserver(() => { if (calm) still(); });
    ro.observe(canvas);
    const unwatch = watchTheme(() => {
      if (probe) theme = readThemeRgb(canvas, probe);
      if (calm) still();
    });

    const onLost = (e: Event) => {
      // Without preventDefault the context is never handed back.
      e.preventDefault();
      lost = true;
      cancelAnimationFrame(raf);
    };
    const onRestored = () => {
      u = compile(gl);
      lost = !u;
      if (!lost) start();
    };
    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', onRestored);

    start();

    return () => {
      cancelAnimationFrame(raf);
      repaintRef.current = null;
      ro.disconnect();
      unwatch();
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      // Hand the context and its memory back now, not at garbage collection:
      // iOS caps both, and fails silently past the cap.
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      discard();
    };
  }, [calm, read]);

  return <div ref={hostRef} aria-hidden="true" className="absolute inset-0" />;
}
