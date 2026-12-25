'use client';

// Focus mode's page of grooves (grooves.ts has the picture and the sums). Like
// the dial it draws the moment it is given and keeps no clock, so the stage's
// one loop runs both and they can't drift apart.
//
// It wants a real GPU: where WebGL2 is missing or done in software it draws
// nothing, and the cover's wash behind it simply shows.

import { useEffect, useImperativeHandle, useRef, type Ref } from 'react';
import { createColorProbe, readThemeRgb, THEME_RGB_FALLBACK, watchTheme, type Rgb } from '@/lib/theme-rgb';
import { useCoverColors } from '@/hooks/useCoverColors';
import { CUT_RATE, FLAT, FRAGMENT, MOMENTS, UNIFORM_NAMES, VERTEX, grooveSize, ringInk, type Triple } from './grooves';

export interface GroovesState {
  /** The record's box, in the viewport's pixels, and its radius. */
  centre: readonly [number, number];
  radius: number;
  /** The record's matrix while it is tipped. */
  lean: DOMMatrixReadOnly | null;
  kick: number;
  /** Boxes with words in them, in the viewport's pixels. */
  words: DOMRect | null;
  lyrics: DOMRect | null;
}

export interface RecordGroovesHandle {
  /** Cuts `dt` seconds of the low end: how hard it is hitting. */
  cut(kick: number, dt: number): void;
  clear(): void;
  draw(state: GroovesState): void;
}

type Uniforms = Record<(typeof UNIFORM_NAMES)[number], WebGLUniformLocation | null>;

/** Real pixels: a large laptop screen, and less for a phone or a tablet. */
const MOST = 3_200_000;
const MOST_TOUCH = 1_300_000;

const unit = (c: Rgb): Triple => [c[0] / 255, c[1] / 255, c[2] / 255];
const parse = (css: string | null): Rgb | null => {
  const m = css && /(\d+)\D+(\d+)\D+(\d+)/.exec(css);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};

function build(gl: WebGL2RenderingContext): Uniforms | null {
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
  // One triangle that covers the clip square.
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const pos = gl.getAttribLocation(program, 'aPos');
  gl.enableVertexAttribArray(pos);
  gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, MOMENTS, 1, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array(MOMENTS));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.clearColor(0, 0, 0, 0);
  return Object.fromEntries(UNIFORM_NAMES.map(name => [name, gl.getUniformLocation(program, name)])) as Uniforms;
}

export default function RecordGrooves({ ref, coverSrc, onStale }: {
  ref: Ref<RecordGroovesHandle>;
  coverSrc: string | null;
  /** What was drawn no longer fits: a new size, theme or cover. */
  onStale: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const { vibrant } = useCoverColors(coverSrc);
  const impl = useRef<RecordGroovesHandle & { ink(): void } | null>(null);
  const cover = useRef(vibrant);
  const stale = useRef(onStale);
  useEffect(() => { stale.current = onStale; });
  useEffect(() => {
    cover.current = vibrant;
    impl.current?.ink();
  }, [vibrant]);

  useEffect(() => {
    const box = host.current;
    if (!box) return;
    // The canvas belongs to this effect, not to React: the cleanup gives its
    // context up, and a canvas never hands out a second one.
    const canvas = document.createElement('canvas');
    canvas.className = 'absolute inset-0 h-full w-full';
    box.appendChild(canvas);
    const gl = canvas.getContext('webgl2', {
      antialias: false, depth: false, stencil: false, failIfMajorPerformanceCaveat: true,
    });
    let u = gl && build(gl);
    if (!gl || !u) return () => canvas.remove();

    const most = window.matchMedia('(pointer: coarse)').matches ? MOST_TOUCH : MOST;
    const probe = createColorProbe();
    let theme = probe ? readThemeRgb(canvas, probe) : THEME_RGB_FALLBACK;
    let ring = ringInk(parse(cover.current), theme);
    let head = 0;
    let late = 0;
    const moment = new Uint8Array(1);

    const reink = () => {
      ring = ringInk(parse(cover.current), theme);
      stale.current();
    };

    impl.current = {
      ink: reink,
      cut(kick, dt) {
        if (gl.isContextLost()) return;
        late += dt;
        while (late >= 1 / CUT_RATE) {
          late -= 1 / CUT_RATE;
          head = (head + 1) % MOMENTS;
          moment[0] = Math.min(1, kick) * 255;
          gl.texSubImage2D(gl.TEXTURE_2D, 0, head, 0, 1, 1, gl.RED, gl.UNSIGNED_BYTE, moment);
        }
      },
      clear() {
        if (!gl.isContextLost()) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, MOMENTS, 1, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array(MOMENTS));
      },
      draw(state) {
        const at = canvas.getBoundingClientRect();
        const scale = grooveSize(at.width, at.height, window.devicePixelRatio, most);
        if (!u || !scale || gl.isContextLost()) return;
        const w = Math.round(at.width * scale);
        const h = Math.round(at.height * scale);
        if (canvas.width !== w) canvas.width = w;
        if (canvas.height !== h) canvas.height = h;
        gl.viewport(0, 0, w, h);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.uniform2f(u.uRes, w, h);
        gl.uniform2f(u.uCentre, (state.centre[0] - at.left) * scale, (state.centre[1] - at.top) * scale);
        gl.uniform1f(u.uRadius, state.radius * scale);
        const m = state.lean;
        gl.uniform3fv(u.uX, m ? [m.m11, m.m12, m.m13] : FLAT.x);
        gl.uniform3fv(u.uY, m ? [m.m21, m.m22, m.m23] : FLAT.y);
        gl.uniform1f(u.uHead, head);
        gl.uniform1f(u.uLate, late);
        gl.uniform1f(u.uKick, state.kick);
        gl.uniform3fv(u.uInk, unit(theme.ink));
        gl.uniform3fv(u.uRing, unit(ring));
        gl.uniform3fv(u.uGlow, unit(theme.accent));
        for (const [name, r] of [[u.uWords, state.words], [u.uLyrics, state.lyrics]] as const) {
          if (r) gl.uniform4f(name, (r.left - at.left) * scale, (r.top - at.top) * scale, (r.right - at.left) * scale, (r.bottom - at.top) * scale);
          else gl.uniform4f(name, 0, 0, 0, 0);
        }
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      },
    };
    stale.current();

    const resized = new ResizeObserver(() => stale.current());
    resized.observe(canvas);
    const unwatch = watchTheme(() => {
      if (probe) theme = readThemeRgb(canvas, probe);
      reink();
    });
    // Without preventDefault the context is never handed back.
    const lost = (e: Event) => e.preventDefault();
    const restored = () => { u = build(gl); stale.current(); };
    canvas.addEventListener('webglcontextlost', lost);
    canvas.addEventListener('webglcontextrestored', restored);

    return () => {
      impl.current = null;
      resized.disconnect();
      unwatch();
      canvas.removeEventListener('webglcontextlost', lost);
      canvas.removeEventListener('webglcontextrestored', restored);
      // Hand the memory back now, not at garbage collection: iOS caps it.
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      canvas.remove();
    };
  }, []);

  useImperativeHandle(ref, () => ({
    cut: (kick, dt) => impl.current?.cut(kick, dt),
    clear: () => impl.current?.clear(),
    draw: state => impl.current?.draw(state),
  }), []);

  return <div ref={host} aria-hidden="true" className="pointer-events-none absolute inset-0" />;
}
