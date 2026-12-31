// `npm run beat-grid-encoding`: move stored whole-track beat grids between
// storage formats (beat-grid-codec.ts). New grids are written in format 2
// already; this converts the rows written before it, and back. In a Docker
// install it runs inside the controller container:
//   docker compose exec controller npm run beat-grid-encoding -- <flags>
//
//   --to 2         (default) format 1 rows to format 2, about 5x smaller;
//   --to 1         format 2 rows back to format 1. Run it BEFORE rolling the
//                  code back to a version without format 2: only this version
//                  has the command. Older code cannot read a format 2 row and
//                  treats it as no grid, but only in part: pick time measures
//                  the track again, while the backfill and the coverage counts
//                  see the row and count it as covered, so the backfill never
//                  re-measures it and on-air grid timing is lost for every
//                  track pick time does not reach;
//   --limit <n>    at most n rows (the small test run before the whole table);
//   --dry-run      encode and verify every row it would convert, write nothing.
//
// Each row is decoded, checked against the schema and encoded in the target
// format. The codec writes format 2 only when the blob decodes back to the
// very value read (every field, not just what the schema keeps), and format 1
// is that value's own JSON. A row is written only if it is still the one read
// (same track, revision and format), so a grid measured meanwhile is never
// overwritten. A row format 2 cannot hold identically stays in format 1 and is
// counted. Rows in format 0 (JSON) are left to the coverage walk
// (beat-grid-coverage.ts), which converts them as it counts.
//
// SQLite keeps the freed pages inside the file (its free list) for later
// writes; the file itself shrinks only with VACUUM. The report prints the
// page counts so the gain is visible either way.
import * as db from './library-db.js';
import * as embeddings from './embeddings.js';
import { wholeTrackBeatGridSchema } from '../schemas/beat-grid.js';
import { decodeWholeBeatGrid, encodeWholeBeatGrid } from './beat-grid-codec.js';

export interface EncodingRunOptions {
  to: 1 | 2;
  limit: number | null;
  dryRun: boolean;
}

export interface EncodingRunResult {
  converted: number;
  keptFormat1: number;
  unreadable: number;
  changedMeanwhile: number;
  bytesBefore: number;
  bytesAfter: number;
  remaining: number;
}

export function parseEncodingArgs(args: readonly string[]): EncodingRunOptions {
  const value = (name: string): string | undefined => {
    const i = args.indexOf(name);
    return i < 0 ? undefined : args[i + 1];
  };
  const to = value('--to') ?? '2';
  if (to !== '1' && to !== '2') throw new Error('--to must be 1 or 2');
  const limitText = value('--limit');
  const limit = limitText == null ? null : Number(limitText);
  if (limit != null && (!Number.isInteger(limit) || limit < 1)) throw new Error('--limit must be a positive whole number');
  return { to: to === '2' ? 2 : 1, limit, dryRun: args.includes('--dry-run') };
}

const BATCH = 200;

export function runEncoding(opts: EncodingRunOptions): EncodingRunResult {
  const d = db.requireDb();
  const from = opts.to === 2 ? 1 : 2;
  const select = d.prepare(`SELECT track_id AS trackId, revision, grid_blob AS blob
    FROM whole_track_beat_grids
    WHERE encoding_version = ? AND grid_blob IS NOT NULL AND track_id > ?
    ORDER BY track_id LIMIT ?`);
  const update = d.prepare(`UPDATE whole_track_beat_grids SET grid_blob = ?, encoding_version = ?
    WHERE track_id = ? AND revision = ? AND encoding_version = ?`);
  const out: EncodingRunResult = {
    converted: 0, keptFormat1: 0, unreadable: 0, changedMeanwhile: 0, bytesBefore: 0, bytesAfter: 0, remaining: 0,
  };
  let after = '';
  let budget = opts.limit ?? Infinity;
  while (budget > 0) {
    const rows = select.all(from, after, Math.min(BATCH, budget)) as Array<{ trackId: string; revision: string; blob: Buffer }>;
    if (!rows.length) break;
    after = rows[rows.length - 1].trackId;
    const writes: Array<{ trackId: string; revision: string; blob: Buffer; encoding: 1 | 2 }> = [];
    for (const row of rows) {
      budget--;
      let raw: unknown;
      try {
        raw = decodeWholeBeatGrid(null, row.blob, from);
      } catch {
        out.unreadable++;
        continue;
      }
      const parsed = wholeTrackBeatGridSchema.safeParse(raw);
      if (!parsed.success) {
        out.unreadable++;
        continue;
      }
      // The schema's copy drops fields it does not know, so the raw value is
      // laid over it: every field read travels, typed by the schema's check.
      const grid = { ...parsed.data, ...(raw as object) };
      // The codec writes format 2 only when it decodes back identical to this
      // value, and format 1 is its own JSON, so the read-back is the codec's.
      // Only --to 2 can fall back (to format 1, the row's format already).
      const { blob, encoding } = encodeWholeBeatGrid(grid, opts.to);
      if (encoding !== opts.to) {
        out.keptFormat1++;
        continue;
      }
      out.bytesBefore += row.blob.length;
      out.bytesAfter += blob.length;
      writes.push({ trackId: row.trackId, revision: row.revision, blob, encoding });
    }
    if (opts.dryRun) {
      out.converted += writes.length;
      continue;
    }
    d.transaction(() => {
      for (const w of writes) {
        const r = update.run(w.blob, w.encoding, w.trackId, w.revision, from);
        if (r.changes === 1) out.converted++;
        else out.changedMeanwhile++;
      }
    }).immediate();
  }
  out.remaining = (d.prepare('SELECT count(*) AS n FROM whole_track_beat_grids WHERE encoding_version = ? AND grid_blob IS NOT NULL')
    .get(from) as { n: number }).n - (opts.dryRun ? out.converted : 0);
  return out;
}

function pages(): { pageSize: number; pageCount: number; freelist: number } {
  const d = db.requireDb();
  return {
    pageSize: d.pragma('page_size', { simple: true }) as number,
    pageCount: d.pragma('page_count', { simple: true }) as number,
    freelist: d.pragma('freelist_count', { simple: true }) as number,
  };
}

const mb = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MB`;

async function main() {
  const opts = parseEncodingArgs(process.argv.slice(2));
  await db.open({ embeddingDim: embeddings.resolveEmbeddingDim(), adoptStoredDim: true });
  try {
    const before = pages();
    const counts = db.requireDb().prepare(`SELECT encoding_version AS v, count(*) AS n, sum(length(grid_blob)) AS bytes
      FROM whole_track_beat_grids GROUP BY encoding_version ORDER BY encoding_version`).all() as Array<{ v: number | null; n: number; bytes: number | null }>;
    console.log(`[beat-grid-encoding] stored now: ${counts.map(c => `format ${c.v ?? '?'} ${c.n} rows (${mb(c.bytes ?? 0)})`).join(', ')}`);
    const r = runEncoding(opts);
    const verb = opts.dryRun ? 'would convert' : 'converted';
    console.log(`[beat-grid-encoding] ${verb} ${r.converted} rows to format ${opts.to}: ${mb(r.bytesBefore)} → ${mb(r.bytesAfter)}`
      + (r.bytesBefore ? ` (${(r.bytesBefore / Math.max(1, r.bytesAfter)).toFixed(1)}x)` : ''));
    console.log(`[beat-grid-encoding] kept in format 1: ${r.keptFormat1}; unreadable, left alone: ${r.unreadable}; changed meanwhile, left alone: ${r.changedMeanwhile}; still in format ${opts.to === 2 ? 1 : 2}: ${r.remaining}`);
    const now = pages();
    console.log(`[beat-grid-encoding] library.db: ${mb(now.pageCount * now.pageSize)} on disk, free pages ${before.freelist} → ${now.freelist} (${mb(now.freelist * now.pageSize)} reusable; VACUUM returns them to the disk)`);
  } finally {
    db.close();
  }
}

if (process.argv[1]?.endsWith('beat-grid-encoding-cli.ts')) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
