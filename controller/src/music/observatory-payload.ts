// The Library Observatory's bulk payload: what each node carries, and the
// column-packed form the web map asks for.
//
// The node is the library row (library-db/browse.ts rowToObservatory) plus the
// station's own history of it: lifetime plays and the last air time, read
// through library.trackPlayStatsFor so a duplicate shares its twin's history
// as it does on the pick path, and the likes the admin listings stamp
// (likes.annotate). Never-play state is not here: `blocklist.hitOf` trusts the
// row it is handed, and this row carries no album/artist ids or crowd tags, so
// it would answer wrong. The dossier reads it off the full record instead.
//
// Packing exists because the row form repeats every key name on every node
// and every artist, album, genre and mood spelling in full. A column per field,
// with the repetitive strings in one shared dictionary, carries the same data
// in well under half the bytes at 25k nodes, and it describes its own columns
// (`columns`), so the client decodes it without a copy of this table. The row
// form stays the default for any other reader.
//
// The web map asks for the packed form in two halves (observatory-map.ts): the
// rows without the station's history, which change only with the library, and
// the history on its own, which changes with every airing.

import type { ObservatoryTrackRow } from './library-db/browse.js';

export interface ObservatoryNode extends ObservatoryTrackRow {
  plays: number;
  lastPlayedAt: number | null;
  likes: number;
  likedByOperator: boolean;
}

export interface PlayStats {
  count: number;
  lastPlayedAtMs: number;
}

export function observatoryNodes(
  rows: readonly ObservatoryTrackRow[],
  playStatsFor: (row: ObservatoryTrackRow) => PlayStats | null,
  likeIndex: Readonly<Record<string, { count: number; operator: boolean }>>,
): ObservatoryNode[] {
  return rows.map((row) => {
    const played = playStatsFor(row);
    const liked = likeIndex[row.id];
    return {
      ...row,
      plays: played?.count ?? 0,
      lastPlayedAt: played && Number.isFinite(played.lastPlayedAtMs) && played.lastPlayedAtMs > 0 ? played.lastPlayedAtMs : null,
      likes: liked?.count ?? 0,
      likedByOperator: liked?.operator ?? false,
    };
  });
}

// How each column is stored. `dict` and `dict-list` index into `strings`
// (-1 is null); `num` rounds to `places` decimals when given; `bool` is 1, 0
// or null.
export type ColumnKind = 'text' | 'dict' | 'dict-list' | 'num' | 'bool';
export interface ColumnSpec {
  key: keyof ObservatoryNode;
  kind: ColumnKind;
  places?: number;
}

const OBSERVATORY_COLUMNS: readonly ColumnSpec[] = [
  { key: 'id', kind: 'text' },
  { key: 'title', kind: 'text' },
  { key: 'artist', kind: 'dict' },
  { key: 'album', kind: 'dict' },
  { key: 'year', kind: 'num' },
  { key: 'eraYear', kind: 'num' },
  { key: 'genres', kind: 'dict-list' },
  { key: 'genre', kind: 'dict' },
  { key: 'durationSec', kind: 'num', places: 0 },
  { key: 'moods', kind: 'dict-list' },
  { key: 'energy', kind: 'dict' },
  { key: 'source', kind: 'dict' },
  { key: 'confidence', kind: 'num', places: 3 },
  { key: 'bpm', kind: 'num', places: 2 },
  { key: 'musicalKey', kind: 'dict' },
  { key: 'analysisConfidence', kind: 'num', places: 3 },
  { key: 'loudnessLufs', kind: 'num', places: 2 },
  { key: 'paceMean', kind: 'num', places: 3 },
  { key: 'vocal', kind: 'dict' },
  // [0,1] map coordinates: 5 places is a hundredth of a unit on the 1000-wide disc.
  { key: 'mapX', kind: 'num', places: 5 },
  { key: 'mapY', kind: 'num', places: 5 },
  { key: 'explicit', kind: 'bool' },
  { key: 'plays', kind: 'num', places: 0 },
  { key: 'lastPlayedAt', kind: 'num', places: 0 },
  { key: 'likes', kind: 'num', places: 0 },
  { key: 'likedByOperator', kind: 'bool' },
];

export interface PackedNodes {
  format: 'columns-v1';
  n: number;
  strings: string[];
  columns: Array<{ key: string; kind: ColumnKind }>;
  data: Record<string, unknown[]>;
}

function roundTo(v: number, places: number | undefined): number {
  if (places == null) return v;
  const f = 10 ** places;
  return Math.round(v * f) / f;
}

const HISTORY_KEYS: ReadonlySet<string> = new Set(['plays', 'lastPlayedAt', 'likes', 'likedByOperator'] satisfies Array<keyof ObservatoryNode>);
const MAP_COLUMNS = OBSERVATORY_COLUMNS.filter((c) => !HISTORY_KEYS.has(c.key));

export function packNodes(nodes: readonly ObservatoryNode[]): PackedNodes {
  return packColumns(nodes, OBSERVATORY_COLUMNS);
}

export function packMapRows(rows: readonly ObservatoryTrackRow[]): PackedNodes {
  return packColumns(rows, MAP_COLUMNS);
}

// The history of the rows that have any, each named by its place in the map it
// was read for: an id is random text, which barely compresses.
export interface PackedHistory {
  played: { at: number[]; plays: number[]; lastSec: Array<number | null> };
  liked: { at: number[]; likes: number[]; operator: Array<0 | 1> };
}

export function packHistory<T extends { id: string }>(
  rows: readonly T[],
  playStatsFor: (row: T) => PlayStats | null,
  likeIndex: Readonly<Record<string, { count: number; operator: boolean }>>,
): PackedHistory {
  const played: PackedHistory['played'] = { at: [], plays: [], lastSec: [] };
  const liked: PackedHistory['liked'] = { at: [], likes: [], operator: [] };
  rows.forEach((row, i) => {
    const p = playStatsFor(row);
    if (p && p.count > 0) {
      played.at.push(i);
      played.plays.push(p.count);
      played.lastSec.push(Number.isFinite(p.lastPlayedAtMs) && p.lastPlayedAtMs > 0 ? Math.floor(p.lastPlayedAtMs / 1000) : null);
    }
    const l = likeIndex[row.id];
    if (l && (l.count > 0 || l.operator)) {
      liked.at.push(i);
      liked.likes.push(l.count);
      liked.operator.push(l.operator ? 1 : 0);
    }
  });
  return { played, liked };
}

function packColumns(nodes: readonly Partial<ObservatoryNode>[], specs: readonly ColumnSpec[]): PackedNodes {
  const strings: string[] = [];
  const at = new Map<string, number>();
  const intern = (s: unknown): number => {
    if (typeof s !== 'string') return -1;
    let i = at.get(s);
    if (i == null) {
      i = strings.length;
      strings.push(s);
      at.set(s, i);
    }
    return i;
  };
  const data: Record<string, unknown[]> = {};
  for (const col of specs) {
    const out = new Array(nodes.length);
    for (let r = 0; r < nodes.length; r++) {
      const v = nodes[r]![col.key];
      switch (col.kind) {
        case 'text':
          out[r] = typeof v === 'string' ? v : null;
          break;
        case 'dict':
          out[r] = intern(v);
          break;
        case 'dict-list':
          out[r] = Array.isArray(v) ? v.map(intern).filter((i) => i >= 0) : [];
          break;
        case 'num':
          out[r] = typeof v === 'number' && Number.isFinite(v) ? roundTo(v, col.places) : null;
          break;
        case 'bool':
          out[r] = v === true ? 1 : v === false ? 0 : null;
          break;
      }
    }
    data[col.key] = out;
  }
  return {
    format: 'columns-v1',
    n: nodes.length,
    strings,
    columns: specs.map(({ key, kind }) => ({ key, kind })),
    data,
  };
}

// A learned vector as the dossier draws it: scaled by its peak magnitude (a
// cosine-normalised vector sits near 0 and shows no contrast), then to whole
// numbers in [-127, 127]. The dossier draws one cell per dimension, so it needs
// every dimension, but not 17 significant digits of each.
export function fingerprintOf(vec: ArrayLike<number> | null | undefined): number[] | null {
  if (!vec || !vec.length) return null;
  let peak = 0;
  for (let i = 0; i < vec.length; i++) peak = Math.max(peak, Math.abs(vec[i]!));
  const out = new Array<number>(vec.length);
  for (let i = 0; i < vec.length; i++) out[i] = peak === 0 ? 0 : Math.round((vec[i]! / peak) * 127);
  return out;
}
