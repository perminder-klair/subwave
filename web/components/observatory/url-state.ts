// The Observatory's shareable view: every filter, the colour mode, the search,
// the inspected track and the camera, in the query string, so a link opens the
// same view. Written with replaceState (no history entry per keystroke) and
// read once at mount. Lists repeat the parameter (`g=Rock&g=Pop`) rather than
// joining with a separator, because a genre or mood can contain any character.
// Parameters this module does not own are kept as they are.

import { OBS_FLAGS, type ColorBy, type ObsFlag } from './data';

export interface ObsView {
  k: number;
  tx: number;
  ty: number;
}

export interface ObsUrlState {
  q: string;
  sound: string;
  color: ColorBy;
  energy: string[];
  moods: string[];
  genres: string[];
  sources: string[];
  keys: string[];
  decades: number[];
  flags: ObsFlag[];
  analysed: boolean;
  track: string | null;
  view: ObsView | null;
}

export const COLOR_IDS: readonly ColorBy[] = [
  'energy', 'confidence', 'source', 'analysis', 'loudness', 'pace', 'vocal', 'plays', 'aired', 'era',
];
export const DEFAULT_COLOR: ColorBy = 'energy';

const ENERGY_IDS = new Set(['low', 'medium', 'high']);
const CAMELOT = /^(?:[1-9]|1[0-2])[AB]$/;
const OWNED = ['q', 'sound', 'color', 'e', 'm', 'g', 'src', 'key', 'dec', 'f', 'an', 'track', 'v'] as const;

export const EMPTY_URL_STATE: ObsUrlState = {
  q: '',
  sound: '',
  color: DEFAULT_COLOR,
  energy: [],
  moods: [],
  genres: [],
  sources: [],
  keys: [],
  decades: [],
  flags: [],
  analysed: false,
  track: null,
  view: null,
};

const uniq = <T,>(xs: T[]) => [...new Set(xs)];

function parseView(raw: string | null): ObsView | null {
  if (!raw) return null;
  const [k, tx, ty] = raw.split(',').map(Number);
  if (![k, tx, ty].every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  if (k! <= 0 || k! > 100) return null;
  return { k: k!, tx: tx!, ty: ty! };
}

export function parseObsUrl(search: string): ObsUrlState {
  const sp = new URLSearchParams(search);
  const list = (name: string) => uniq(sp.getAll(name).map((v) => v.trim()).filter(Boolean));
  const color = sp.get('color') as ColorBy | null;
  return {
    q: sp.get('q') ?? '',
    sound: sp.get('sound') ?? '',
    color: color && COLOR_IDS.includes(color) ? color : DEFAULT_COLOR,
    energy: list('e').filter((e) => ENERGY_IDS.has(e)),
    moods: list('m'),
    genres: list('g'),
    sources: list('src'),
    keys: list('key').map((k) => k.toUpperCase()).filter((k) => CAMELOT.test(k)),
    decades: uniq(list('dec').map(Number).filter((d) => Number.isInteger(d) && d > 0 && d % 10 === 0)),
    flags: list('f').filter((f): f is ObsFlag => (OBS_FLAGS as readonly string[]).includes(f)),
    analysed: sp.get('an') === '1',
    track: sp.get('track') || null,
    view: parseView(sp.get('v')),
  };
}

const round = (n: number, places: number) => {
  const f = 10 ** places;
  return Math.round(n * f) / f;
};

// The query string for `state`, keeping every parameter of `base` this module
// does not own. Defaults are left out, so an untouched view has a bare URL.
export function writeObsUrl(state: ObsUrlState, base = ''): string {
  const sp = new URLSearchParams(base);
  for (const k of OWNED) sp.delete(k);
  if (state.q) sp.set('q', state.q);
  if (state.sound) sp.set('sound', state.sound);
  if (state.color !== DEFAULT_COLOR) sp.set('color', state.color);
  for (const v of state.energy) sp.append('e', v);
  for (const v of state.moods) sp.append('m', v);
  for (const v of state.genres) sp.append('g', v);
  for (const v of state.sources) sp.append('src', v);
  for (const v of state.keys) sp.append('key', v);
  for (const v of state.decades) sp.append('dec', String(v));
  for (const v of state.flags) sp.append('f', v);
  if (state.analysed) sp.set('an', '1');
  if (state.track) sp.set('track', state.track);
  const v = state.view;
  if (v && !(v.k === 1 && v.tx === 0 && v.ty === 0)) {
    sp.set('v', `${round(v.k, 3)},${round(v.tx, 1)},${round(v.ty, 1)}`);
  }
  return sp.toString();
}
