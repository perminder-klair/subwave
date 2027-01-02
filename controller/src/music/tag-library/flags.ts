// CLI arg parsing and the pre-flight passes that run before any phase: walking
// Navidrome, reconciling deleted tracks, and folding the wizard's overlay in.
// See ../tag-library.ts for main().

import * as subsonic from '../subsonic.js';
import * as db from '../library-db.js';
import * as embeddings from '../embeddings.js';
import { adoptAndPrune } from '../id-rotation.js';
import { albumEraKey, applyWalkForcedYear, eraWalkFields, libraryOwnerContext, liveEraOverrides, type EraOverride, type EraOverrideLookup } from '../era-review.js';
import { loadSecretsIntoEnv } from '../../setup/secrets.js';
import { loadNavidromeConfig } from '../../setup/config.js';
import { reportProgress, reportCatalogueReady } from '../tagger-progress.js';
import { logEvent } from './log.js';
import { changedAfterMeasure, decideReplacedClear, replacedAnswerFromArgs, type ReplacedAnswer } from '../replaced-file-policy.js';
import { backfillOriginalYears, pendingOriginalYearIds } from './enrich.js';

function parseIntFlag(args: string[], name: string): number | null {
  const idx = args.indexOf(name);
  if (idx < 0) return null;
  const n = parseInt(args[idx + 1], 10);
  return Number.isFinite(n) ? n : null;
}

export function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

interface CliFlags {
  limit: number;
  batchSize: number | null;
  seedCount: number | null;
  maxRounds: number | null;
  noPropagate: boolean;
  reseed: boolean;
  reEnrich: boolean;
  skipEnrich: boolean;
  upgrade: boolean;
  // With --upgrade: re-decide only the blind rows measured since (#2281,
  // db.blindTaggedIds), instead of the rows with a stale prompt or model.
  upgradeBlind: boolean;
  skipAnalyze: boolean;
  reAnalyze: boolean;
  reconcileOnly: boolean;
  // Skip embed + mood tagging (phases 1-4); walk, enrich and analyze still run
  // per their own flags.
  skipTag: boolean;
  // Walk Navidrome but don't prune orphaned rows (a normal run prunes).
  noPrune: boolean;
  // Confirms a prune music/prune-policy.ts would hold as a mass removal.
  confirmPrune: boolean;
  // Per-run override of the Phase 5 Demucs vocal-activity backfill. Neither
  // flag falls back to settings.audio.vocalActivity / ANALYZE_VOCAL_ACTIVITY.
  vocal: boolean;
  noVocal: boolean;
  // Re-scan mode: fire ONLY the selected re-* passes, each scoped to
  // already-done tracks, suppressing the forward seed→propagate→active-learn
  // discovery. Raw re-* flags without --rescan keep their full-library meaning.
  rescan: boolean;
  // With Discogs tags on: look up every track still without a Discogs answer,
  // not only the tracks this run enriches (discogs-tags-policy.discogsTrackInScope).
  discogsBackfill: boolean;
}

export function parseFlags(): CliFlags {
  const args = process.argv.slice(2);
  // null = no --batch flag → fall back to settings.embedding.batchSize in main().
  const rawBatch = parseIntFlag(args, '--batch');
  return {
    limit: parseIntFlag(args, '--limit') ?? Infinity,
    batchSize: rawBatch !== null ? Math.max(1, Math.min(50, rawBatch)) : null,
    seedCount: parseIntFlag(args, '--seeds'),
    // null = fall back to settings.embedding.maxActiveLearningRounds
    maxRounds: parseIntFlag(args, '--max-rounds'),
    noPropagate: args.includes('--no-propagate'),
    reseed: args.includes('--reseed'),
    reEnrich: args.includes('--re-enrich'),
    skipEnrich: args.includes('--skip-enrich'),
    // Re-decide moods: re-LLM-tag rows whose prompt/model went stale.
    // db.staleTaggedIds excludes source='manual' — operator tags are ground
    // truth and never go stale.
    upgrade: args.includes('--upgrade'),
    upgradeBlind: args.includes('--upgrade-blind'),
    skipAnalyze: args.includes('--skip-analyze'),
    reAnalyze: args.includes('--re-analyze'),
    // Walk Navidrome, prune rows for tracks it no longer contains, then exit —
    // no embeddings, no LLM.
    reconcileOnly: args.includes('--reconcile-only'),
    skipTag: args.includes('--skip-tag'),
    noPrune: args.includes('--no-prune'),
    confirmPrune: args.includes('--confirm-prune'),
    vocal: args.includes('--vocal'),
    noVocal: args.includes('--no-vocal'),
    rescan: args.includes('--rescan'),
    discogsBackfill: args.includes('--discogs-backfill'),
  };
}

// The file facts a Subsonic child carries, for the library status exports:
// `path` is the real file path only when the client has "Report Real Path" on in
// Navidrome (otherwise one built from the tags), `size` is bytes, `bitRate` kbps.
export function walkFileInfo(
  song: { path?: unknown; suffix?: unknown; size?: unknown; bitRate?: unknown } | null | undefined,
): db.FileInfo {
  return db.cleanFileInfo({
    filePath: song?.path, fileSuffix: song?.suffix, fileSize: song?.size, bitRate: song?.bitRate,
  });
}

// Songs stored per transaction by the walk below.
const WALK_WRITE_BATCH = 50;

// Walk the whole Navidrome catalogue, upserting each song's metadata and
// collecting the live id set. Shared by the full tagger run and
// --reconcile-only. No embeddings and no LLM, but more than metadata: a file
// replaced at the same path has its analysis cleared and its stems dropped here
// (replaced-file-policy.ts), unless that is held or the operator accepts it,
// signal by signal (#2549). `replacedHeld` counts the candidates a hold left
// waiting, 0 without one.
export async function walkNavidrome(
  { replacedAnswer = replacedAnswerFromArgs(process.argv) }: { replacedAnswer?: ReplacedAnswer } = {},
): Promise<{ walked: number; liveIds: Set<string>; replacedHeld: number }> {
  reportProgress({ phase: 'walk', label: 'Scanning the music library', done: 0 });
  let walked = 0;
  const liveIds = new Set<string>();
  // Blast radius of the era gate, reported once at the end so an operator sees
  // it in the log rather than as a show that stopped picking (#1418).
  const eraReasons = new Map<string, number>();
  // Files replaced at the same path (same id): candidates from both signals,
  // cleared or accepted after the walk, signal by signal, behind a mass hold on
  // their total. id -> the walked size (the size signal) or null (the
  // change-time signal). A file found by both is a size candidate: the size is
  // checked first, and the change-time pass skips an id already here.
  const candidates = new Map<string, number | null>();
  // Operator era records, each album's read as the walk reaches it
  // (era-review.liveEraOverrides): a decision replaces the walk's stored
  // verdict for its album, a kind replaces the title's suggestion, and a
  // one-year decision reaches tracks added since. Never a snapshot from before
  // the run: a decision removed mid-run must not be written back.
  const rawDb = db.getDb();
  const eraOverrides: EraOverrideLookup = rawDb ? liveEraOverrides(rawDb) : new Map<string, EraOverride>();
  // The library as it stood before this walk (its artist credits, its sorting
  // folders), so a DJ's own compilation is never taken for a label's
  // (album-kind.labelOwner).
  const ownerCtx = rawDb ? libraryOwnerContext(rawDb, { fresh: true }) : undefined;
  const storeSong = (song: any) => {
    const eraFields = eraWalkFields(song, eraOverrides, ownerCtx);
    const fileInfo = walkFileInfo(song);
    const fileReplaced = db.upsertTrackMeta(song.id, {
      title: song.title,
      artist: song.artist,
      album: song.album,
      // Subsonic ids. The walk is the only writer that has them, and they let
      // an ALBUM/ARTIST blocklist entry match by id rather than by name.
      albumId: song.albumId ?? null,
      artistId: song.artistId ?? null,
      albumArtistId: song.albumArtistId ?? null,
      year: song.year,
      // Album-level era signals (#842, #1418). The album's originalReleaseDate
      // is a track's original year only when informative, and never on an
      // album the detector or the operator holds suspect
      // (era-review.albumTagYear, through eraWalkFields).
      originalYear: eraFields.originalYear,
      isCompilation: song.albumIsCompilation ?? null,
      eraUntrusted: eraFields.eraUntrusted,
      // Why the walk flagged it (audit truth — never rewritten by an
      // override), and the album artist the override key folds on.
      eraReason: eraFields.eraReason,
      albumKind: eraFields.albumKind,
      albumArtist: eraFields.albumArtist,
      genres: subsonic.songGenres(song),
      duration: song.duration,
      // Always a value: null is how a walk clears a tag that has gone, so a
      // server that omits the field reads as no tag rather than as no opinion.
      explicitStatus: db.normaliseExplicitStatus(song.explicitStatus),
      ...fileInfo,
    });
    if (fileReplaced) candidates.set(song.id, fileInfo.fileSize);
    // A one-year decision (Library → Era) on this album: a track that arrived
    // after it, or lost its year, gets it as its manual year. A track that
    // already holds a manual year keeps it (the operator set that one). A
    // track that left an album's one-year decision for an album without one
    // gets its own year back (#2319). After the upsert, so the row holds the
    // album this key names.
    applyWalkForcedYear(song.id, albumEraKey(eraFields.albumArtist, song.album), eraFields.forcedYear);
    liveIds.add(song.id);
    if (song.albumEraUntrusted && song.albumEraReason) {
      eraReasons.set(song.albumEraReason, (eraReasons.get(song.albumEraReason) ?? 0) + 1);
    }
  };
  // Stored a few songs to a transaction: one commit per song was half the walk's
  // own time. `immediate` takes the write lock up front, because a transaction
  // that reads first and then writes fails at once when the controller committed
  // in between, and the batch stays small so the controller never waits long for
  // the lock. Nothing is awaited inside one.
  let unstored: any[] = [];
  const store = () => {
    if (unstored.length === 0) return;
    const batch = unstored;
    unstored = [];
    db.requireDb().transaction(() => { for (const song of batch) storeSong(song); }).immediate();
  };
  try {
    for await (const song of subsonic.iterateAllSongs({ requireComplete: true, readAhead: subsonic.WALK_READ_AHEAD })) {
      unstored.push(song);
      if (unstored.length >= WALK_WRITE_BATCH) store();
      walked += 1;
      if (walked % 500 === 0) {
        console.log(`[tag] walked ${walked} tracks`);
        reportProgress({ phase: 'walk', label: 'Scanning the music library', done: walked });
      }
    }
  } finally {
    // A walk that fails part-way keeps the metadata it did read.
    store();
  }
  logEvent('info', `Scanned ${walked.toLocaleString('en-GB')} tracks`);
  // A repaired file can keep its exact size: Navidrome's own change time
  // catches it (replaced-file-policy.changedAfterMeasure). Navidrome-only and
  // best-effort: null = the size check alone.
  // An empty walk (an outage that listed nothing) asks nothing more of the server.
  const fileChanges = walked === 0 ? null
    : await import('../file-changes.js').then(m => m.changedFiles(db.earliestMeasuredAt())).catch(() => null);
  const sizeCandidates = candidates.size;
  if (fileChanges) {
    for (const c of fileChanges.changes) {
      if (candidates.has(c.id) || !liveIds.has(c.id)) continue;
      if (!changedAfterMeasure(c.updatedAt, db.lastMeasuredAt(c.id))) continue;
      candidates.set(c.id, null);
    }
  }
  // One line per walk on the change-time signal, whatever it found.
  logEvent('info', walked === 0 ? 'Replaced-file check: skipped (empty walk)'
    : !fileChanges ? 'Replaced-file check: size only (no change times: the server is not Navidrome or did not answer, its API refused or timed out, or the station kept the password back)'
      : `Replaced-file check: ${fileChanges.changes.length.toLocaleString('en-GB')} change(s) read since `
        + `${fileChanges.since ?? 'the start'}${fileChanges.complete ? '' : ' (partial: the read stopped before its floor, the mark stays)'}`
        + (fileChanges.futureDated ? `, ${fileChanges.futureDated} future-dated file(s) skipped (a wrong clock on the files)` : '')
        + `; ${sizeCandidates} by size, ${candidates.size - sizeCandidates} by change time`);
  const split = { bySize: sizeCandidates, byChangeTime: candidates.size - sizeCandidates };
  const decision = decideReplacedClear({ ...split, knownTracks: walked, answer: replacedAnswer });
  const held = decision.held;
  if (decision.held) logEvent('warning', decision.message, { hold: true, replaced: split });
  // Each candidate follows its own signal's verdict: a walked size is the size
  // signal, null the change time.
  const toClear = new Map<string, number | null>();
  const toAccept = new Map<string, number | null>();
  if (!decision.held) {
    for (const [id, size] of candidates) {
      ((size != null ? decision.size : decision.time) === 'accept' ? toAccept : toClear).set(id, size);
    }
  }
  const replaced = [...toClear.keys()];
  for (const [id, size] of toClear) db.clearTrackAudio(id, size);
  if (replaced.length > 0) {
    const stems = await import('../stem-cache.js')
      .then(m => m.forgetStems(replaced))
      .catch((err: unknown) => ({ removed: 0, failed: replaced.length, offline: String((err as Error)?.message ?? err) }));
    logEvent(
      'info',
      `${replaced.length.toLocaleString('en-GB')} file(s) replaced at the same path since they were measured: ` +
        'their audio analysis is due again' +
        (stems.removed ? `, ${stems.removed} stem set(s) dropped` : '') +
        (stems.failed ? `, ${stems.failed} stem dir(s) could not be removed` : '') +
        (stems.offline ? ` (stem cache offline: ${stems.offline})` : ''),
    );
  }
  if (toAccept.size > 0) {
    db.acceptReplacedFiles(toAccept, new Map(fileChanges?.changes.map(c => [c.id, c.updatedAt])));
    logEvent('info', `${toAccept.size.toLocaleString('en-GB')} file(s) accepted as changed: their analysis is kept`);
  }
  // Only once acted on: a walk that dies before here, or a held clear, asks
  // again from the old mark.
  if (fileChanges?.complete && !held) await import('../file-changes.js').then(m => m.saveMark(fileChanges.newest)).catch(() => {});
  const suspect = [...eraReasons.values()].reduce((a, b) => a + b, 0);
  if (suspect) {
    const breakdown = [...eraReasons.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([reason, n]) => `${reason} ${n.toLocaleString('en-GB')}`)
      .join(', ');
    logEvent('info',
      `${suspect.toLocaleString('en-GB')} tracks on era-suspect albums (${breakdown})` +
      ' — their release year is treated as the reissue\'s, and they are queued for an original-year lookup');
  }
  return { walked, liveIds, replacedHeld: held ? candidates.size : 0 };
}

// Standalone reconcile: diff library-db against the live Navidrome catalogue and
// drop rows (and their vectors) for tracks that are gone — after adopting any
// rows whose id was rotated by Navidrome's canonical-id migration
// (music/id-rotation.ts), which is what makes this button the one-click
// recovery after that upgrade. No embedding preflight and no LLM — opens the
// existing DB at its stored dim so vectors are untouched.
//
// The shared walk is not read-only: it stamps era_untrusted on suspect albums
// and clears their stale album-tag years (#1418), leaving those tracks
// unknown-year until MusicBrainz is asked. Hence the backfill below — keyless,
// checked_at-stamped so later reconciles skip answered tracks, and throttled at
// MB's 1 req/s.
export async function reconcileOnly() {
  await db.open({ embeddingDim: embeddings.resolveEmbeddingDim(), adoptStoredDim: true });
  console.log('[tag] reconcile-only: walking Navidrome to prune orphaned rows');
  const { walked, liveIds, replacedHeld } = await walkNavidrome();
  let adopted = 0;
  let pruned = 0;
  let heldMessage = '';
  if (walked > 0) {
    let held;
    ({ adopted, pruned, held } = await adoptAndPrune(liveIds, {
      confirmMassPrune: process.argv.includes('--confirm-prune'),
    }));
    if (held) {
      heldMessage = held.message;
      logEvent('warning', held.message, { hold: true });
    }
    console.log(`[tag] reconcile pruned ${pruned} orphaned tracks no longer on the music source`);
    reportCatalogueReady(walked);
    const resolved = await backfillOriginalYears(pendingOriginalYearIds(false), 4);
    if (resolved) console.log(`[tag] reconcile resolved ${resolved} original years via MusicBrainz`);
  } else {
    // A transient empty Navidrome response must never wipe the DB.
    console.warn('[tag] reconcile: Navidrome returned 0 tracks — skipping prune');
  }
  const parts = [
    adopted > 0 ? `Re-linked ${adopted} track${adopted === 1 ? '' : 's'} after a Navidrome ID migration` : '',
    pruned > 0 ? `Removed ${pruned} track${pruned === 1 ? '' : 's'} no longer on the music source` : '',
    heldMessage ? 'Removal of missing tracks on hold (see the log)' : '',
    replacedHeld > 0 ? `Re-analysis of ${replacedHeld.toLocaleString('en-GB')} replaced file${replacedHeld === 1 ? '' : 's'} on hold (see the log)` : '',
  ].filter(Boolean);
  reportProgress({
    phase: 'done',
    label: parts.length ? parts.join('; ') : 'Library is in sync with Navidrome',
    done: adopted + pruned,
  });
  console.log(`[tag] reconcile complete (walked ${walked}, adopted ${adopted}, pruned ${pruned})`);
  process.exit(0);
}

// Mirrors server.ts boot: cloud API keys from secrets.env, Navidrome creds from
// setup-config.json. Standalone CLIs skip server.ts, so without this they fall
// back to the hardcoded `http://navidrome:4533`.
export async function applyWizardOverlay() {
  try {
    await loadSecretsIntoEnv();
  } catch (err: any) {
    console.error('[secrets] load failed:', err.message);
  }
  try {
    await loadNavidromeConfig();
  } catch (err: any) {
    console.error('[setup-config] load failed:', err.message);
  }
}
