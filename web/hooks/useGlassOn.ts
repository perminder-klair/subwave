'use client';

// Whether a vendored Liquid Glass control (components/liquid-glass) may draw.
// The engine already keeps its plain CSS look without WebGL2 and stills its
// springs under reduced motion, but it knows nothing of `html.lite`, where the
// Pi kiosk must pay nothing for a WebGL picture of the page. So every caller
// renders its plain control unless this says yes.
//
// It also says no where WebGL2 is drawn by the processor instead of a GPU
// (lib/softwareGl.ts): there every frame of glass costs whole cores, on the
// machines with the fewest to give.
//
// WebGL2 is probed once, after mount, so the server render and the first
// client render agree on the plain face; the probe's context is released at
// once, since a page has only a handful to spare (Observatory, TTY, the glass).

import { useEffect, useState } from 'react';
import { isSoftwareGl } from '../lib/softwareGl';
import { useLiteMode } from './useLiteMode';

let probed: boolean | null = null;

function hasGpuWebgl2(): boolean {
  if (probed !== null) return probed;
  try {
    const gl = document.createElement('canvas').getContext('webgl2', { failIfMajorPerformanceCaveat: true });
    probed = !!gl && !isSoftwareGl(gl);
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    probed = false;
  }
  return probed;
}

export function useGlassOn(): boolean {
  const { lite } = useLiteMode();
  const [webgl2, setWebgl2] = useState(false);
  useEffect(() => { setWebgl2(hasGpuWebgl2()); }, []);
  return webgl2 && !lite;
}
