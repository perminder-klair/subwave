#!/usr/bin/env node
// Discogs genres and styles, dry run: what turning on
// `embedding.enrichment.discogsTags` would give a sample of this library's
// albums, read-only, before any library-wide pass.
//
// By default it samples what the next tagging run would look up: the albums
// holding a track the run enriches anyway (untagged and never enriched: a new
// track) or one an earlier run left unanswered, and only those tracks of them,
// as the controller's pass does (discogs-tags-policy.discogsTrackInScope).
// --all samples the whole library instead (a --discogs-backfill run's scope).
//
// Takes N albums at random (seeded, so a re-run asks the same ones), asks
// Discogs about each the way the controller's album pass does (masters first,
// then releases, artist + album title checked on the answer), and prints one
// row per album: the Last.fm tags the tracks carry today, the record Discogs
// matched, its styles and genres, and the merged list every reader would see
// (Discogs first, then the Last.fm tags it did not already say). Then totals:
// matched %, via master / release, no match, errors, requests, time.
//
// It writes NOTHING: the library is opened read-only (SQLite's own -wal/-shm
// index files, which the running controller already holds, are the only files
// a reader touches), no file of its own is created, and the token is never
// printed (only where it came from).
//
// Self-contained on purpose: plain `node`, no tsx, no build, so it runs inside
// the production controller image before the feature is deployed. Its matcher
// mirrors src/music/discogs-tags-policy.ts (album search, edition and format
// noise, tolerant title, master-then-release pick, the song fallback for
// album fragments, tag list) and src/music/crowd-tags-policy.ts (the
// merge); scripts/discogs-tags-dryrun.test.ts checks the two agree.
//
// Usage (inside the controller container):
//   node discogs-tags-dryrun.mjs [--n 30] [--seed 1] [--all] [--no-lastfm] [--recent TRACKS]
//        [--db /var/sub-wave/library.db] [--secrets /var/sub-wave/secrets.env] [--format md|tsv]
// --all samples every album, not only the next run's;
// --no-lastfm keeps only albums none of whose tracks has a Last.fm tag;
// --recent N only albums holding one of the N newest tracks (by insertion
// order: the library keeps no "added" date). Both can be combined. Every album
// without a match is listed after the totals with the queries it tried.
// Token: DISCOGS_TOKEN from the environment, else from the secrets file.
// Pace: one request every 1.1 s (Discogs allows 60 a minute per token, shared
// with the controller's own Discogs lookups); 30 albums take about 1-2 minutes.

import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const USER_AGENT = 'subwave/1.0 +https://github.com/perminder-klair/subwave';

// ── matching (mirrors discogs-tags-policy.ts) ───────────────────────────────

const VARIOUS = /^(various(\s+artists?)?|va|v\/a|v\.\s*a\.?)$/i;
const PLACEHOLDER_ALBUM = /^(unknown( album)?|\[?non[- ]album( tracks?)?\]?|singles?|\[?unknown\]?)$/i;
const EDITION = /\b(remaster(ed)?|deluxe|edition|expanded|anniversary|bonus|reissue|re-issue|version|mono|stereo|special|collector'?s|legacy|definitive|super|disc|cd|lp|vinyl|digital)\b/i;

export function stripTitleNoise(title) {
  let t = (title ?? '').trim();
  for (;;) {
    const next = t.replace(/\s*[([][^()[\]]*[)\]]$/, '').trim();
    if (next === t || !next) break;
    t = next;
  }
  return t;
}

export function primaryArtist(artist) {
  const cut = (artist ?? '').split(/\s+(?:feat\.?|ft\.?|featuring|with)\s+|\s*[,&]\s*|\s+x\s+/i)[0];
  return (cut || artist || '').trim();
}

export function artistKey(s) {
  return s
    .replace(/\s*\(\d+\)\s*$/, '')
    .replace(/\*+$/, '')
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/^the\s+/, '')
    .replace(/(?<![\p{L}\p{N}])and(?![\p{L}\p{N}])/gu, ' ')
    .replace(/[^a-z0-9]/g, '');
}

const FORMAT_SUFFIX = /\s+(?:e\.?p\.?|l\.?p\.?|single|maxi(?:[- ]single)?|(?:the\s+)?remix(?:es)?|remixed)$/i;

export function cleanAlbumTitle(album) {
  let t = (album ?? '').trim();
  for (;;) {
    let next = stripTitleNoise(t);
    const dash = next.match(/^(.*\S)(?:\s+[-–—]|\s*:)\s+([^-–—:]+)$/);
    if (dash && EDITION.test(dash[2])) next = dash[1].trim();
    next = next.replace(/\s+(cd|disc|disk)\s*\d+$/i, '').trim();
    const bare = next.replace(FORMAT_SUFFIX, '').trim();
    if (bare) next = bare;
    if (!next || next === t) break;
    t = next;
  }
  return t;
}

export function albumTitleWords(title) {
  return cleanAlbumTitle(title)
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[&+]/g, ' and ')
    .replace(/\bvolume\b|\bvol\b\.?/g, ' vol ')
    .replace(/['’]/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

export function albumTitleKey(title) {
  return albumTitleWords(title).join('');
}

export function titleMatch(a, b) {
  const ka = albumTitleKey(a);
  const kb = albumTitleKey(b);
  if (!ka || !kb) return null;
  if (ka === kb) return 'exact';
  const wa = new Set(albumTitleWords(a));
  const wb = new Set(albumTitleWords(b));
  const [small, large] = wa.size <= wb.size ? [wa, wb] : [wb, wa];
  const shared = [...small].filter((w) => large.has(w)).length;
  if (shared === small.size && small.size >= 2 && small.size * 2 >= large.size) return 'close';
  const union = new Set([...wa, ...wb]).size;
  return union && shared / union >= 0.75 ? 'close' : null;
}

export function albumSearchFor(row) {
  const album = (row.album ?? '').trim();
  const credited = ((row.albumArtist ?? '').trim() || (row.artist ?? '').trim());
  if (!album || !credited || PLACEHOLDER_ALBUM.test(album)) return null;
  const various = VARIOUS.test(credited);
  let title = cleanAlbumTitle(album);
  const unsigned = stripByArtist(title, [credited, (row.artist ?? '').trim()]);
  if (unsigned !== title) title = cleanAlbumTitle(unsigned) || title;
  if (!title) return null;
  return { artist: various ? 'Various' : primaryArtist(credited), title, various };
}

const BY_TAIL = /^(.*\S)\s+by\s+(\S.*)$/i;
export function stripByArtist(title, artists) {
  const m = title.match(BY_TAIL);
  if (!m) return title;
  const head = m[1].replace(/\s*[-–—:,]$/, '').trim();
  const named = artistKey(m[2]);
  if (!head || !named) return title;
  const own = artists.filter(Boolean).flatMap((a) => [artistKey(a), artistKey(primaryArtist(a))]);
  return own.includes(named) ? head : title;
}

const JOINING_WORD = /[&+]|(?<![\p{L}\p{N}])and(?![\p{L}\p{N}])/giu;
export function discogsQueryText(s) {
  const out = s.replace(JOINING_WORD, ' ').replace(/\s+/g, ' ').trim();
  return out || s;
}

const sqliteFold = (s) => (s ?? '').replace(/^ +| +$/g, '').replace(/[A-Z]/g, (c) => c.toLowerCase());
export function discogsAlbumKey(row) {
  return `${sqliteFold((row.albumArtist ?? '').trim() || row.artist)}\u0000${sqliteFold(row.album)}`;
}

function artistKeys(artist) {
  return new Set([artistKey(artist), artistKey(primaryArtist(artist))].filter(Boolean));
}

function splitResult(r) {
  const full = typeof r?.title === 'string' ? r.title : '';
  const cut = full.indexOf(' - ');
  return cut > 0 ? { artist: full.slice(0, cut), title: full.slice(cut + 3) } : null;
}

function byArtist(r, wantArtists) {
  const parts = splitResult(r);
  return !!parts && [...artistKeys(parts.artist)].some((k) => wantArtists.has(k));
}

export function pickAlbumMatch(results, want) {
  const wantArtists = want.various ? new Set(['various']) : artistKeys(want.artist);
  if (!albumTitleKey(want.title) || wantArtists.size === 0) return null;
  const how = (r) => (r?.id != null && byArtist(r, wantArtists) ? titleMatch(splitResult(r).title, want.title) : null);
  for (const level of ['exact', 'close']) {
    for (const type of ['master', 'release']) {
      const hit = results.find((r) => r?.type === type && how(r) === level);
      if (hit) return hit;
    }
  }
  return null;
}

export function trackSearchFor(row) {
  const artist = primaryArtist((row.artist ?? '').trim());
  const title = stripTitleNoise((row.title ?? '').trim());
  if (!artist || !title || VARIOUS.test(artist)) return null;
  return { artist, title };
}

export const FRAGMENT_MAX_TRACKS = 3;
export function albumIsFragment(g) {
  return g.various || g.compilation || g.trackCount <= FRAGMENT_MAX_TRACKS;
}

export function pickTrackRecord(results, want) {
  const wantArtists = artistKeys(want.artist);
  if (wantArtists.size === 0) return null;
  const yearOf = (r) => {
    const y = parseInt(String(r.year ?? ''), 10);
    return Number.isFinite(y) && y >= 1900 ? y : Infinity;
  };
  for (const type of ['master', 'release']) {
    const mine = results.filter((r) => r?.type === type && r.id != null && byArtist(r, wantArtists));
    if (!mine.length) continue;
    return mine.reduce((best, r) => (yearOf(r) < yearOf(best) ? r : best));
  }
  return null;
}

const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
function tagList(list) {
  const out = [];
  const seen = new Set();
  for (const raw of strings(list)) {
    const tag = raw.replace(/\s+/g, ' ').trim().toLowerCase();
    if (tag && !seen.has(tag)) { seen.add(tag); out.push(tag); }
  }
  return out;
}
export function discogsTagList(result) {
  return tagList([...strings(result.style), ...strings(result.genre)]);
}

// ── the merge (mirrors crowd-tags-policy.ts, folding like recency.nameKey) ──

export const nameKey = (s) => String(s ?? '').normalize('NFC').toLowerCase().replace(/[‘’ʼ´`]/g, "'")
  .replace(/\s+/g, ' ').trim();
export function mergedTags(discogs, lastfm) {
  if (!discogs.length) return [...lastfm];
  const seen = new Set();
  return [...discogs, ...lastfm].filter((t) => {
    const k = nameKey(t);
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// ── asking ─────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const out = { n: 30, seed: 1, db: '/var/sub-wave/library.db', secrets: '/var/sub-wave/secrets.env', format: 'md', gapMs: 1100, api: 'https://api.discogs.com' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = () => argv[++i];
    if (a === '--n') out.n = Math.max(1, parseInt(v(), 10) || 30);
    else if (a === '--seed') out.seed = parseInt(v(), 10) || 1;
    else if (a === '--db') out.db = v();
    else if (a === '--secrets') out.secrets = v();
    else if (a === '--format') out.format = v() === 'tsv' ? 'tsv' : 'md';
    else if (a === '--gap-ms') out.gapMs = Math.max(0, parseInt(v(), 10) || 0);
    else if (a === '--api') out.api = v().replace(/\/+$/, '');
    else if (a === '--no-lastfm') out.noLastfm = true;
    else if (a === '--all') out.all = true;
    else if (a === '--recent') out.recent = Math.max(1, parseInt(v(), 10) || 500);
    else if (a === '-h' || a === '--help') out.help = true;
  }
  return out;
}

// DISCOGS_TOKEN from the environment, else from the secrets file (KEY=value,
// optionally quoted). Returns the source only for printing.
function readToken(secretsPath) {
  const env = (process.env.DISCOGS_TOKEN ?? '').trim();
  if (env) return { token: env, source: 'environment' };
  if (secretsPath && existsSync(secretsPath)) {
    for (const line of readFileSync(secretsPath, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*(?:export\s+)?DISCOGS_TOKEN\s*=\s*(.*)$/);
      if (!m) continue;
      let v = m[1].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      if (v) return { token: v, source: secretsPath };
    }
  }
  return { token: '', source: null };
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function openDb(path) {
  const require = createRequire(existsSync('/app/package.json') ? '/app/package.json' : import.meta.url);
  const Database = require(process.env.BETTER_SQLITE3_PATH || 'better-sqlite3');
  return new Database(path, { readonly: true, fileMustExist: true });
}

// Whether the next tagging run would look a track up: one it enriches anyway
// (in its untagged scope and never enriched, enrich-scope.enrichOwed), or one
// an earlier run left due, and not answered yet. The controller's rule is
// discogs-tags-policy.discogsTrackInScope; the tagger's untagged scope is
// mirrored by "no moods".
export function nextRunAsks(r) {
  if (r.discogs_tags_at) return false;
  let moods = [];
  try { moods = JSON.parse(r.moods ?? '[]'); } catch { moods = []; }
  const untagged = !Array.isArray(moods) || moods.length === 0;
  return r.discogs_due === 1 || (untagged && !r.enriched_at);
}

// Every album as the controller's pass groups it, with what the sample
// filters need: Last.fm tags, the compilation flag, the newest insertion
// (rowid: the library keeps no "added" date, and new imports get new rows)
// and which tracks the next run would look up (`next`).
function readAlbums(dbPath) {
  const d = openDb(dbPath);
  try {
    const cols = new Set(d.prepare('PRAGMA table_info(tracks)').all().map((c) => c.name));
    const sel = ['rowid AS rid', 'id', 'title', 'artist', 'album', 'lastfm_tags', 'moods', 'enriched_at',
      cols.has('album_artist') ? 'album_artist' : 'NULL AS album_artist',
      cols.has('is_compilation') ? 'is_compilation' : 'NULL AS is_compilation',
      cols.has('discogs_tags') ? 'discogs_tags' : 'NULL AS discogs_tags',
      cols.has('discogs_tags_at') ? 'discogs_tags_at' : 'NULL AS discogs_tags_at',
      cols.has('discogs_due') ? 'discogs_due' : 'NULL AS discogs_due'];
    const albums = new Map();
    const rids = [];
    let tracks = 0;
    for (const r of d.prepare(`SELECT ${sel.join(', ')} FROM tracks WHERE TRIM(COALESCE(album, '')) <> ''`).iterate()) {
      tracks += 1;
      rids.push(r.rid);
      const row = { id: r.id, artist: r.artist, albumArtist: r.album_artist, album: r.album };
      const search = albumSearchFor(row);
      if (!search) continue;
      const key = discogsAlbumKey(row);
      let g = albums.get(key);
      if (!g) {
        albums.set(key, (g = {
          key, search, album: r.album, artist: (r.album_artist || r.artist), ids: [], tracks: [],
          lastfm: [], storedDiscogs: null, compilation: false, rids: [], next: [],
        }));
      }
      g.ids.push(r.id);
      g.tracks.push({ id: r.id, artist: r.artist, title: r.title });
      if (nextRunAsks(r)) g.next.push({ id: r.id, artist: r.artist, title: r.title });
      if (r.is_compilation === 1) g.compilation = true;
      g.rids.push(r.rid);
      let lf = [];
      try { lf = strings(JSON.parse(r.lastfm_tags ?? '[]')); } catch { lf = []; }
      for (const t of lf) if (!g.lastfm.includes(t)) g.lastfm.push(t);
      if (r.discogs_tags && !g.storedDiscogs) {
        try { g.storedDiscogs = strings(JSON.parse(r.discogs_tags)); } catch { /* ignore */ }
      }
    }
    for (const g of albums.values()) {
      g.fragment = albumIsFragment({ trackCount: g.ids.length, various: g.search.various, compilation: g.compilation });
    }
    return { albums: [...albums.values()], tracks, rids };
  } finally {
    d.close();
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeClient({ api, token, gapMs }) {
  let last = 0;
  let hold = 0;
  let requests = 0;
  async function get(params) {
    const url = new URL(`${api}/database/search`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    for (let attempt = 0; attempt < 2; attempt++) {
      const wait = Math.max(last + gapMs, hold) - Date.now();
      if (wait > 0) await sleep(wait);
      last = Date.now();
      requests += 1;
      const res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', Authorization: `Discogs token=${token}` },
        signal: AbortSignal.timeout(10_000),
      });
      const left = res.headers.get('x-discogs-ratelimit-remaining');
      if (left != null && /^\s*\d+\s*$/.test(left) && Number(left) <= 0) hold = Date.now() + 60_000;
      if ((res.status === 429 || res.status === 503) && attempt === 0) {
        const ra = res.headers.get('retry-after');
        await sleep(Math.min(60_000, ra && /^\d+$/.test(ra.trim()) ? Number(ra) * 1000 : 5_000));
        continue;
      }
      let body = null;
      try { body = await res.json(); } catch { body = null; }
      return { status: res.status, body };
    }
    return { status: 429, body: null };
  }
  const q = (params) => Object.entries(params).filter(([k]) => k !== 'per_page').map(([k, v]) => `${k}=${v}`).join(' ');
  // The album, as the controller asks it: masters, then releases. `tried`
  // lists each query and what it found, for the misses report.
  async function album(want, tried) {
    for (const type of ['master', 'release']) {
      const params = { type, artist: discogsQueryText(want.artist), release_title: discogsQueryText(want.title), per_page: '50' };
      const { status, body } = await get(params);
      if (status === 401 || status === 403) return { kind: 'refused', status };
      if (status !== 200 || !Array.isArray(body?.results)) {
        tried.push(`${q(params)} → HTTP ${status}`);
        return { kind: 'error', reason: `HTTP ${status}${status === 200 ? ' (unreadable reply)' : ''}` };
      }
      const hit = pickAlbumMatch(body.results, want);
      if (hit && hit.type === type) {
        return { kind: 'found', ref: `${hit.type}/${hit.id}`, title: String(hit.title ?? ''), styles: tagList(hit.style), genres: tagList(hit.genre) };
      }
      const seen = body.results.slice(0, 3).map((r) => r.title).filter(Boolean);
      tried.push(`${q(params)} → ${body.results.length} results, none this album${seen.length ? ` (first: ${seen.join(' | ')})` : ''}`);
    }
    return { kind: 'not-found' };
  }
  // A song of an album fragment, as the controller asks it.
  async function song(want, tried) {
    const params = { artist: discogsQueryText(want.artist), track: discogsQueryText(want.title), per_page: '100' };
    const { status, body } = await get(params);
    if (status === 401 || status === 403) return { kind: 'refused', status };
    if (status !== 200 || !Array.isArray(body?.results)) {
      tried.push(`${q(params)} → HTTP ${status}`);
      return { kind: 'error', reason: `HTTP ${status}` };
    }
    const hit = pickTrackRecord(body.results, want);
    if (hit) return { kind: 'found', ref: `${hit.type}/${hit.id}`, title: String(hit.title ?? ''), styles: tagList(hit.style), genres: tagList(hit.genre) };
    tried.push(`${q(params)} → ${body.results.length} results, none by the artist`);
    return { kind: 'not-found' };
  }
  // The whole question for one album, mirroring answerDiscogsAlbum: the album,
  // then for a fragment it missed one song per artist. The row shows the
  // album's record, else the first artist's song record (`via song`).
  async function answer(g) {
    const tried = [];
    const a = await album(g.search, tried);
    if (a.kind !== 'not-found' || !g.fragment) return { ...a, tried };
    const byArtist = new Map();
    for (const t of g.tracks) {
      const s = trackSearchFor(t);
      if (!s) continue;
      const k = artistKey(s.artist) || s.artist.toLowerCase();
      if (!byArtist.has(k)) byArtist.set(k, { search: s, ids: [] });
      byArtist.get(k).ids.push(t.id);
    }
    let first = null;
    let matchedIds = 0;
    let error = null;
    for (const sub of byArtist.values()) {
      const r = await song(sub.search, tried);
      if (r.kind === 'refused') return { ...r, tried };
      if (r.kind === 'error') { error ??= r; continue; }
      if (r.kind === 'found') { matchedIds += sub.ids.length; first ??= r; }
    }
    if (first) return { ...first, via: 'song', matchedIds, tried };
    if (error) return { ...error, tried };
    return { kind: 'not-found', tried };
  }
  return { album, song, answer, get requests() { return requests; } };
}

const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const cell = (s) => String(s ?? '').replace(/\|/g, '/').replace(/\s+/g, ' ');

export async function main(argv = process.argv.slice(2), out = (s) => console.log(s)) {
  const o = parseArgs(argv);
  if (o.help) {
    out('node discogs-tags-dryrun.mjs [--n 30] [--seed 1] [--all] [--no-lastfm] [--recent TRACKS] [--db PATH] [--secrets PATH] [--format md|tsv]');
    out('  --all            every album, not only what the next tagging run would look up (its new tracks)');
    out('  --no-lastfm      only albums none of whose tracks carry a Last.fm tag');
    out('  --recent TRACKS  only albums holding one of the TRACKS most recently added rows');
    return 0;
  }
  const { token, source } = readToken(o.secrets);
  if (!token) {
    out(`✖ No Discogs token: set DISCOGS_TOKEN, or save it under Settings → Library → Enrichment (it lands in ${o.secrets}).`);
    return 2;
  }
  let lib;
  try {
    lib = readAlbums(o.db);
  } catch (err) {
    out(`✖ Cannot read the library at ${o.db} (${err.message}). Pass --db with the path of library.db.`);
    return 2;
  }
  const rand = mulberry32(o.seed);
  let eligible = lib.albums;
  const filters = [];
  let nextTracks = 0;
  if (!o.all) {
    // The next run's albums, each asked for (and counted by) its scoped tracks
    // only; whether it is a fragment stays the whole album's.
    eligible = eligible.filter((g) => g.next.length > 0)
      .map((g) => ({ ...g, ids: g.next.map((t) => t.id), tracks: g.next }));
    nextTracks = eligible.reduce((n, g) => n + g.ids.length, 0);
    filters.push(`holding one of the ${nextTracks} tracks the next tagging run would look up (new tracks; --all for the whole library)`);
  }
  if (o.noLastfm) {
    eligible = eligible.filter((g) => g.lastfm.length === 0);
    filters.push('with no Last.fm tags');
  }
  if (o.recent) {
    // The newest rows: the library keeps no "added" date, and a new import is
    // inserted as new rows, so the highest rowids are the latest additions.
    const rids = [...lib.rids].sort((x, y) => y - x);
    const cutoff = rids.length > o.recent ? rids[o.recent - 1] : 0;
    eligible = eligible.filter((g) => g.rids.some((rid) => rid >= cutoff));
    filters.push(`holding one of the ${o.recent} most recently added tracks`);
  }
  const pool = [...eligible].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const sample = pool.slice(0, o.n);
  out(`▶ Discogs genres and styles, dry run (nothing is written)`);
  out(`  Runs on : Discogs API at ${new URL(o.api).host}, one request every ${(o.gapMs / 1000).toFixed(1)} s · token from ${source}`);
  out(`  Scope   : ${sample.length} albums picked at random (seed ${o.seed})${filters.length ? `, among the ${eligible.length} albums ${filters.join(' and ')}` : ''}, out of ${lib.albums.length} albums (${lib.tracks} tracks with an album) in the library`);
  out('');
  if (!sample.length) {
    out(`✔ Nothing to ask: ${o.all ? 'the library has no album to look up' : 'the next tagging run would look up no track (no new tracks); --all samples the whole library'}.`);
    return 0;
  }

  const client = makeClient({ api: o.api, token, gapMs: o.gapMs });
  const rows = [];
  const started = Date.now();
  let streak = 0;
  let stopped = null;
  for (const g of sample) {
    let r;
    try {
      r = await client.answer(g);
    } catch (err) {
      r = { kind: 'error', reason: err?.name === 'TimeoutError' ? 'timeout' : String(err?.message ?? err), tried: [] };
    }
    if (r.kind === 'refused') { stopped = `Discogs refused the token (HTTP ${r.status}): check it with Test token under Settings → Library → Enrichment.`; break; }
    rows.push({ g, r });
    streak = r.kind === 'error' ? streak + 1 : 0;
    if (streak >= 5) { stopped = `Discogs failed 5 times in a row (last: ${r.reason}); stopped early. Try again later.`; break; }
  }
  const secs = Math.round((Date.now() - started) / 1000);

  const head = ['#', 'album', 'artist', 'tracks', 'Last.fm now (first 6)', 'Discogs match', 'styles', 'genres', 'after (merged, first 8)'];
  const lines = rows.map(({ g, r }, i) => {
    const lf = g.lastfm.slice(0, 6).join(', ') || '—';
    if (r.kind !== 'found') {
      return [i + 1, g.album, g.artist, g.ids.length, lf, r.kind === 'not-found' ? 'no match' : `error: ${r.reason}`, '', '', lf === '—' ? '—' : lf];
    }
    const merged = mergedTags([...r.styles, ...r.genres], g.lastfm).slice(0, 8).join(', ');
    const via = r.via === 'song' ? ` (via song, ${r.matchedIds}/${g.ids.length} tracks)` : '';
    return [i + 1, g.album, g.artist, g.ids.length, lf, `${r.ref} ${r.title}${via}`, r.styles.join(', ') || '—', r.genres.join(', ') || '—', merged];
  });
  if (o.format === 'tsv') {
    out(head.join('\t'));
    for (const l of lines) out(l.map(cell).join('\t'));
  } else {
    const widths = [3, 28, 20, 6, 34, 64, 30, 20, 50];
    const fmt = (l) => `| ${l.map((c, i) => cut(cell(c), widths[i])).join(' | ')} |`;
    out(fmt(head));
    out(`|${head.map(() => '---').join('|')}|`);
    for (const l of lines) out(fmt(l));
  }

  const asked = rows.length;
  const found = rows.filter((x) => x.r.kind === 'found');
  const viaSong = found.filter((x) => x.r.via === 'song').length;
  const viaMaster = found.filter((x) => x.r.via !== 'song' && x.r.ref.startsWith('master/')).length;
  const misses = rows.filter((x) => x.r.kind === 'not-found').length;
  const errors = rows.filter((x) => x.r.kind === 'error').length;
  const answered = asked - errors;
  const pct = (n, d) => (d ? `${Math.round((100 * n) / d)} %` : '—');
  const tracksAsked = rows.reduce((n, x) => n + x.g.ids.length, 0);
  const tracksMatched = found.reduce((n, x) => n + (x.r.via === 'song' ? x.r.matchedIds : x.g.ids.length), 0);
  const noLastfm = rows.filter((x) => x.g.lastfm.length === 0);
  const noLastfmMatched = noLastfm.filter((x) => x.r.kind === 'found' && (x.r.styles.length + x.r.genres.length) > 0).length;
  out('');
  out(`${errors || stopped ? '⚠' : '✔'} ${asked} albums asked: ${found.length} matched (${pct(found.length, answered)} of those answered; ${viaMaster} on a master, ${found.length - viaMaster - viaSong} on a release, ${viaSong} through their songs), ${misses} no match, ${errors} error${errors === 1 ? '' : 's'} · ${client.requests} requests · ${secs} s`);
  out(`  Tracks: ${tracksMatched} of ${tracksAsked} sampled tracks would get Discogs tags`);
  out(`  Albums with no Last.fm tags today: ${noLastfm.length}, of which ${noLastfmMatched} would get Discogs tags`);
  const perAlbum = asked ? client.requests / asked : 0;
  if (asked && answered) {
    const albumsLeft = o.all ? lib.albums.length : eligible.length;
    // At Discogs' 60 a minute (the controller's pass spaces requests 1.1 s).
    const minutes = Math.ceil((albumsLeft * perAlbum * 1.1) / 60);
    const span = minutes < 90 ? `${minutes} min` : `${(minutes / 60).toFixed(1)} h`;
    out(`  ${o.all ? 'Whole library' : 'Next tagging run'} at this rate: about ${albumsLeft} albums × ${perAlbum.toFixed(2)} requests ≈ ${span} (one request every 1.1 s)`);
  }
  const unmatched = rows.map((x, i) => ({ ...x, n: i + 1 })).filter((x) => x.r.kind !== 'found');
  if (unmatched.length) {
    out('');
    out('Queries tried for each album without a match:');
    for (const { g, r, n } of unmatched) {
      out(`  #${n} ${g.album} — ${g.artist}${g.fragment ? ` (fragment: ${g.ids.length} track${g.ids.length === 1 ? '' : 's'}${g.compilation ? ', compilation' : ''})` : ''}`);
      for (const t of r.tried ?? []) out(`      ${t}`);
    }
  }
  if (stopped) out(`⚠ ${stopped}`);
  return stopped ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => { process.exitCode = code; }, (err) => { console.error(`✖ ${err?.stack ?? err}`); process.exitCode = 1; });
}
