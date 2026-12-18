// Pure helpers for multi-station profiles — no fs, no config import (config.ts
// depends on stations/resolve.ts, which depends on this file; keep it leaf-level).
//
// STATION_ID_RE, MAX_STATIONS and slugifyStationName live in schemas/station.ts
// so the admin form validates against them directly; they are re-exported here
// because this is the import path every caller already uses, and that module
// imports only zod, so the leaf-level rule above holds.
import { STATION_ID_RE } from '../schemas/station.js';

export {
  MAX_STATIONS,
  STATION_ID_RE,
  slugifyStationName,
} from '../schemas/station.js';

// stations/active.json is controller-written as {"activeId":"<id>"} but parsed
// defensively — a hand-edited or truncated file must never crash a boot path.
export function parseActivePointer(raw: string): string | null {
  try {
    const parsed = JSON.parse(raw);
    const id = parsed?.activeId;
    if (typeof id === 'string' && STATION_ID_RE.test(id)) return id;
  } catch {}
  return null;
}

// Duplicate = new station inherits identity/config, starts fresh history.
// Allowlist (default 'skip') so a future state file must be classified
// deliberately before it rides along into a duplicate.
const DUPLICATE_COPY = new Set([
  'settings.json', 'secrets.env',
  'schedule.json', 'jingles.m3u', 'jingles.json', 'beds.json', 'bed.mp3',
  'voices', 'persona-avatars', 'jingles', 'beds', 'skills', 'sfx',
  'icecast_listener_auth.txt', 'themes', 'sfx.json',
]);

export function duplicateAction(entry: string): 'copy' | 'skip' {
  if (entry === 'show-preparations.json') return 'skip'; // new station, fresh episode choices
  if (DUPLICATE_COPY.has(entry)) return 'copy';
  // Derived-from-settings.json files: copying keeps the pair consistent
  // (skipping them would leave a drift window until the first settings save).
  if (/^liquidsoap_.*\.txt$/.test(entry)) return 'copy';
  return 'skip';
}

// Conversion moves the legacy root's contents into stations/main/. Only
// install-level entries stay at the root (spec §2). `router` is the music
// router's whole state (#692): its credentials, installed plugins and plugin
// data. The router container mounts exactly STATE_ROOT/router, so moving it
// would strand the plugins and make the controller mint new credentials.
const INSTALL_LEVEL = new Set([
  'stations', 'icecast-secrets.env', 'hf-cache', 'analyze-tmp', 'lost+found', 'router',
]);

// `logs` is the one entry that is split (#2349). Liquidsoap's radio.log lives in
// the ROOT's logs/ for every station: the compose files bind-mount it over
// /var/log/liquidsoap, the AIO symlinks /var/log/liquidsoap at it, and
// routes/debug.ts tails it there. Moving the whole dir left the AIO's link
// dangling, and radio.liq opens its log path first, so the mixer crash-looped on
// `Log directory … does not exist`. Everything else in it is the controller's
// per-station history (events, requests, picks, playback failures), which the
// daily token seed, the 24 h repeat backfill and the orphan-name source read
// from the station's own logs/, so it moves with the station.
export function conversionAction(entry: string): 'move' | 'keep' | 'split' {
  if (entry === 'show-preparations.json') return 'move';
  if (entry === 'logs') return 'split';
  return INSTALL_LEVEL.has(entry) ? 'keep' : 'move';
}

// The one whole entry that is linked, not moved, when it cannot be renamed
// (#2624). Every compose file bind-mounts the stem cache at <root>/stems, on
// top of the state mount: rename(2) refuses a mount point with EBUSY, and its
// contents sit on another mount (EXDEV), so they could only be copied,
// gigabytes on a small host. The station must still find them: library.db
// moves with its `stems_at` stamps, and a station root with stamps but no
// cache reads as an unmounted share, which switches stems off
// (stem-cache.ts stemsRootDecision). So stations/main/stems becomes a relative
// link to the root's stems, which every container resolves to the same mount.
// Only `stems`: any other entry is station data nothing else mounts, so its
// failure still aborts.
const LINKED_WHEN_MOUNTED = new Set(['stems']);
const OTHER_MOUNT = new Set(['EBUSY', 'EXDEV']);

export function conversionLinksInPlace(entry: string, code: string | undefined): boolean {
  return LINKED_WHEN_MOUNTED.has(entry) && code !== undefined && OTHER_MOUNT.has(code);
}

// A RELOCATED stem cache (SUBWAVE_STEMS_DIR) is the install's, with a
// `stations/<id>` segment per station under it (stem-cache.ts
// resolveStemsRoot). On conversion the single station's cache, everything at
// the relocated root, moves into that segment: one mount, so a rename each.
// `stations` is the segment's own parent.
export function relocatedStemsAction(entry: string): 'move' | 'keep' {
  return entry === 'stations' ? 'keep' : 'move';
}

// Inside a split logs/: what stays at the root. radio.log and its boot rotation
// (`radio.log.old`) are liquidsoap's, `.write-probe` is the AIO's log-dir probe,
// and web-dev.log/.pid are the host CLI's dev web server, written to the root's
// state/logs whatever station is live.
const ROOT_LOG = /^(radio\.log(\..+)?|\.write-probe|web-dev\.(log|pid))$/;

export function conversionLogAction(name: string): 'move' | 'keep' {
  return ROOT_LOG.test(name) ? 'keep' : 'move';
}
