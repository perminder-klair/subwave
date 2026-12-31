'use client';

// Adding a skin is one entry here plus a directory under components/skins/<id>/
// (contract in types.ts). Components are wrapped in next/dynamic so only the
// active skin's chunk is fetched; SSR stays on, so first paint doesn't wait on
// a client roundtrip.

import dynamic from 'next/dynamic';
import { DEFAULT_SKIN_ID, canonicalSkinId } from '@/lib/skin';
import { SKIN_API_VERSION, type SkinComponent, type SkinManifest } from './types';

export const SKINS: SkinManifest[] = [
  {
    id: 'classic',
    name: 'Classic',
    description:
      'The original SUB/WAVE face — masthead, centre stage, waveform, transport deck.',
    skinApiVersion: SKIN_API_VERSION,
    load: () => import('./classic/ClassicSkin'),
  },
  {
    id: 'unit',
    name: 'Unit SW-9',
    description:
      'A tabletop receiver — milled aluminium, weighted knobs, one glowing dot-matrix window.',
    skinApiVersion: SKIN_API_VERSION,
    load: () => import('./unit/UnitSkin'),
  },
  {
    id: 'drift',
    name: 'Drift',
    description:
      'Ninety percent weather, ten percent type — the cover art becomes the room; unfocus lets it trip.',
    skinApiVersion: SKIN_API_VERSION,
    load: () => import('./drift/DriftSkin'),
  },
  {
    id: 'glass',
    name: 'Glass',
    description:
      'A wall of type drifts through fog over the cover, and one big glass lens clears and bends it.',
    skinApiVersion: SKIN_API_VERSION,
    load: () => import('./glass/GlassSkin'),
  },
  {
    id: 'tty',
    name: 'TTY',
    description:
      'The station as a live process — panes and a key bar; focus draws an ANSI landscape.',
    skinApiVersion: SKIN_API_VERSION,
    load: () => import('./tty/TtySkin'),
  },
  {
    id: 'platter',
    name: 'Platter',
    description:
      'One big record cut from the song on air, its loud parts there to see. Focus dives to the needle.',
    skinApiVersion: SKIN_API_VERSION,
    load: () => import('./platter/PlatterSkin'),
  },
  {
    id: 'axo',
    name: 'AXO-1',
    description:
      'A hi-fi stack drawn at 30° — the switch, knob and keys in the drawing are the controls.',
    skinApiVersion: SKIN_API_VERSION,
    load: () => import('./axo/AxoSkin'),
  },
  {
    id: 'cipher',
    name: 'Cipher-3',
    description:
      'A rotor cipher machine — the lampboard spells the song, and your request is typed on its keys.',
    skinApiVersion: SKIN_API_VERSION,
    load: () => import('./cipher/CipherSkin'),
  },
];

// Id facts (default id, legacy aliases) live in lib/skin.ts so the server
// layout's SKIN_INIT_SCRIPT derives from the same data without importing this
// registry's next/dynamic wrappers.
export { DEFAULT_SKIN_ID };

function isKnownSkin(id: string | null | undefined): id is string {
  return !!id && SKINS.some(s => s.id === id);
}

/** Listener override beats station default beats built-in fallback; legacy
 *  ids map to their successor, and unknown ids (a skin removed from the
 *  build, a typo in settings) fall through so the player always renders. */
export function resolveSkinId(
  stationId: string | null | undefined,
  overrideId: string | null,
): string {
  const override = canonicalSkinId(overrideId);
  if (isKnownSkin(override)) return override;
  const station = canonicalSkinId(stationId);
  if (isKnownSkin(station)) return station;
  return DEFAULT_SKIN_ID;
}

/** Module-level dynamic wrappers, one per registered skin — referenced by
 *  plain property access so render code never looks like it's creating a
 *  component (react-hooks/static-components). */
export const SKIN_COMPONENTS: Record<string, SkinComponent> = Object.fromEntries(
  SKINS.map(m => [m.id, dynamic(m.load) as SkinComponent]),
);

/** Concretely-typed last-resort fallback for indexed lookups (the registry is
 *  a string-keyed record, so TS can't prove a hit). The bundler dedupes this
 *  against the classic entry's chunk. */
export const DEFAULT_SKIN_COMPONENT: SkinComponent = dynamic(
  () => import('./classic/ClassicSkin'),
) as SkinComponent;
