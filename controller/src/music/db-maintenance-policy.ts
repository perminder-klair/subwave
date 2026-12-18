// The decisions behind `npm run db-maintenance` (db-maintenance-cli.ts), kept
// pure so each one is tested without a database: which file a `--db` name may
// reach, which WITHOUT ROWID tables are too big for that layout (and what a
// rowid rebuild would give back), what a VACUUM could return, how much free
// disk a copy needs, and how a WITHOUT ROWID table's own CREATE statement
// becomes its rowid twin.
//
// Why WITHOUT ROWID can waste disk: such a table is stored like an index, and
// SQLite keeps only about a quarter of a page of each row on the leaf page
// (index-style local payload), spilling the rest to an overflow page that is
// mostly left empty. Rows past ~1/4 page therefore cost about a page each. A
// rowid table keeps up to a page minus 35 bytes of a row in place and packs
// several rows per page. VACUUM keeps the layout, so only a rebuild fixes it.
//
// The rebuild keeps the declaration as written (columns, types, defaults,
// constraints, comments) and changes exactly two things: the WITHOUT ROWID
// table option goes, and each primary-key column is declared NOT NULL (a
// WITHOUT ROWID table enforces it implicitly; a rowid table's PRIMARY KEY lets
// NULL in, an old SQLite quirk kept for compatibility). The primary-key
// columns come from PRAGMA table_info, never from matching the CREATE text: a
// real schema pads its declarations with spaces and line breaks, and an
// earlier hand script that matched text refused the production table.
import { isAbsolute, relative, resolve, sep } from 'node:path';

export const DEFAULT_DB = 'library.db';

// The admin card's stored report (db-maintenance-state.ts), in the state dir.
export const REPORT_FILE = 'db-maintenance-report.json';

// ── Paths ──────────────────────────────────────────────────────────────────

// The file a `--db` name points at, which must sit inside the state dir: the
// tool writes rollback copies beside it and an operator typo must never reach
// another station's or the host's files. `realStateDir`/`realTarget` are the
// symlink-resolved paths when the caller has them (the target may not exist).
export function resolveDbPath(stateDir: string, name: string, realpath?: (p: string) => string): string {
  if (!name || !name.trim()) throw new Error('--db needs a file name inside the state dir');
  if (isAbsolute(name)) throw new Error(`--db ${name}: give a name inside the state dir (${stateDir}), not an absolute path`);
  const root = resolve(stateDir);
  const target = resolve(root, name);
  if (!isInside(root, target)) throw new Error(`--db ${name}: refusing a path outside the state dir (${stateDir})`);
  if (realpath) {
    let realRoot = root;
    let realTarget = target;
    try { realRoot = realpath(root); } catch { /* checked lexically above */ }
    try { realTarget = realpath(target); } catch { /* missing file: the open reports it */ }
    if (!isInside(realRoot, realTarget)) throw new Error(`--db ${name}: refusing a link that leads outside the state dir (${stateDir})`);
  }
  return target;
}

function isInside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel !== '' && !rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel);
}

// `<db>.pre-maintenance-<UTC stamp>.db`, beside the database. Never deleted by
// the tool: the operator removes it once the station runs fine on the result.
export function utcStamp(at: Date): string {
  return at.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/[-:]/g, '');
}

// `attempt` > 1 when that name is taken (a rebuild then a vacuum in the same
// second): `-2`, `-3`… so an existing copy is never overwritten.
export function rollbackCopyName(dbFile: string, at: Date, attempt = 1): string {
  return `${dbFile}.pre-maintenance-${utcStamp(at)}${attempt > 1 ? `-${attempt}` : ''}.db`;
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The anchored grammar of rollbackCopyName() for one database file, and
// nothing else: the admin's delete accepts only a name it matches (a plain
// file name in the state dir, no separator, so no path can ride it).
// library.db: ^library\.db\.pre-maintenance-\d{8}T\d{6}Z(-\d+)?\.db$
export function rollbackCopyPattern(dbFile: string): RegExp {
  if (!dbFile || /[/\\]/.test(dbFile)) throw new Error(`${dbFile}: a rollback copy pattern needs a plain file name`);
  return new RegExp(`^${escapeRe(dbFile)}\\.pre-maintenance-\\d{8}T\\d{6}Z(?:-\\d+)?\\.db$`);
}

export function isRollbackCopyName(name: string, dbFile: string): boolean {
  return typeof name === 'string' && rollbackCopyPattern(dbFile).test(name);
}

export function measureCopyName(dbFile: string, at: Date): string {
  return `${dbFile}.measure-${utcStamp(at)}.tmp.db`;
}

// ── Disk ───────────────────────────────────────────────────────────────────

// A copy of the database (VACUUM INTO, or VACUUM's own rebuild) needs at most
// the current file size; 10 % on top keeps the disk from filling to the byte.
export const SPACE_MARGIN = 0.10;

// In whole percent, so three copies of 1000 MB need 3300 MB, not a float's
// byte more.
export function bytesNeededForCopy(dbBytes: number, copies = 1): number {
  return Math.ceil((dbBytes * copies * (100 + Math.round(SPACE_MARGIN * 100))) / 100);
}

export function spaceRefusal(freeBytes: number, dbBytes: number, what: string, copies = 1): string | null {
  const need = bytesNeededForCopy(dbBytes, copies);
  if (freeBytes >= need) return null;
  const size = copies > 1 ? `${copies} × the database size` : 'the database size';
  return `not enough free disk for ${what}: ${mb(freeBytes)} free, needs ${mb(need)} (${size} + ${Math.round(SPACE_MARGIN * 100)} %)`;
}

// Where SQLite writes VACUUM's scratch copy on unix (os_unix.c
// unixTempFileDir): the first of these that is a directory it can write and
// enter. Not os.tmpdir(): SQLite tries /var/tmp before /tmp. A VACUUM is only
// done there when the rebuilt copy is copied back over the database.
export function sqliteTempDirCandidates(env: Readonly<Record<string, string | undefined>>, cwd: string): string[] {
  return [env.SQLITE_TMPDIR, env.TMPDIR, '/var/tmp', '/usr/tmp', '/tmp', cwd].filter((d): d is string => !!d);
}

// SQLite's temp dir as the disk check sees it: its free bytes, and whether it
// is the database's own filesystem (then the database disk holds both). null
// when it cannot be judged (no candidate found, a stat failed, Windows): the
// check then counts only the database's disk, and the docs name the rest.
export interface ScratchDisk {
  dir: string;
  freeBytes: number;
  sameDisk: boolean;
}

// What a VACUUM writes before it gives the old pages back: its rebuilt copy,
// in SQLite's temp dir, and a rollback journal of the database's original
// pages beside it, up to its size (the file is in DELETE journal mode for the
// run). With `backup`, the rollback copy too, beside the database: the boot
// run checks before it writes either, the CLI once the copy is on disk.
function copiesOnDbDisk(backup: boolean, scratch: ScratchDisk | null): number {
  return (backup ? 1 : 0) + 1 + (scratch?.sameDisk ? 1 : 0);
}

export function vacuumSpaceRefusal(freeBytes: number, dbBytes: number, opts: { backup: boolean; scratch: ScratchDisk | null }): string | null {
  const { backup, scratch } = opts;
  const what = `${backup ? 'the rollback copy and the VACUUM' : 'VACUUM'} (its journal${scratch?.sameDisk ? `, and its scratch copy in ${scratch.dir} on the same disk` : ''})`;
  const here = spaceRefusal(freeBytes, dbBytes, what, copiesOnDbDisk(backup, scratch));
  if (here || !scratch || scratch.sameDisk) return here;
  return spaceRefusal(scratch.freeBytes, dbBytes, `VACUUM's scratch copy in ${scratch.dir} (SQLite's temp dir; SQLITE_TMPDIR moves it)`);
}

// What vacuumSpaceRefusal() asks of the database's disk, for the admin card
// to show beside its free space before the operator flags a run.
export function vacuumBytesNeeded(dbBytes: number, opts: { backup: boolean; scratch: ScratchDisk | null }): number {
  return bytesNeededForCopy(dbBytes, copiesOnDbDisk(opts.backup, opts.scratch));
}

export const mb = (bytes: number): string => `${(bytes / 1048576).toFixed(1)} MB`;

// ── Report decisions ───────────────────────────────────────────────────────

export interface BtreeStat {
  name: string;
  kind: 'table' | 'index';
  table: string;
  withoutRowid: boolean;
  pages: number;
  diskBytes: number;
  payloadBytes: number;
  unusedBytes: number;
  overflowPages: number;
  // Rows of a table (entries of an index). An index-shaped b-tree (an index,
  // a WITHOUT ROWID table) keeps entries on its interior pages as well, so
  // those count too; a rowid table's interior cells are only pointers.
  entries: number;
}

export interface WithoutRowidVerdict {
  flagged: boolean;
  avgRowPayload: number;
  reason: string;
  estimatedRowidBytes: number;
  estimatedSavingBytes: number;
}

// Leaf page header (8) plus the cell's own header and pointer (~12): what a
// row costs on a rowid leaf beyond its payload.
const LEAF_HEADER = 8;
const ROW_OVERHEAD = 12;

// What the same rows would take as a rowid table, packed by the rebuild's
// ordered insert. An estimate (interior pages, varint sizes), printed as one.
export function estimateRowidBytes(rows: number, payloadBytes: number, pageSize: number): number {
  if (rows <= 0) return 0;
  const usable = pageSize - LEAF_HEADER;
  const perRow = payloadBytes / rows + ROW_OVERHEAD;
  let pages: number;
  if (perRow <= usable) {
    const perPage = Math.max(1, Math.floor(usable / perRow));
    pages = Math.ceil(rows / perPage);
  } else {
    // A row bigger than a page spills in any layout: count whole pages.
    pages = rows * Math.ceil(perRow / (usable - 4));
  }
  // ~1 % interior pages on a b-tree this shape.
  return Math.ceil(pages * 1.01) * pageSize;
}

// Too big for WITHOUT ROWID: an average row past a quarter page, or any
// overflow page at all (a row already spilled).
export function judgeWithoutRowid(stat: BtreeStat, pageSize: number): WithoutRowidVerdict {
  const rows = stat.entries;
  const avgRowPayload = rows > 0 ? stat.payloadBytes / rows : 0;
  const bigRows = avgRowPayload > pageSize / 4;
  const spilled = stat.overflowPages > 0;
  const flagged = stat.kind === 'table' && stat.withoutRowid && rows > 0 && (bigRows || spilled);
  const estimatedRowidBytes = flagged ? estimateRowidBytes(rows, stat.payloadBytes, pageSize) : stat.diskBytes;
  const reason = !flagged ? ''
    : [bigRows ? `average row ${Math.round(avgRowPayload)} B > ${pageSize / 4} B (1/4 page)` : '',
      spilled ? `${stat.overflowPages} overflow pages` : ''].filter(Boolean).join(', ');
  return {
    flagged,
    avgRowPayload,
    reason,
    estimatedRowidBytes,
    estimatedSavingBytes: Math.max(0, stat.diskBytes - estimatedRowidBytes),
  };
}

// What VACUUM could give back at most: every free-list page, plus the unused
// bytes inside pages (VACUUM repacks each b-tree; a rowid-ordered rebuild
// leaves leaves nearly full, never quite, so this is an upper bound).
export function vacuumEstimateBytes(freelistBytes: number, unusedBytes: number): number {
  return freelistBytes + unusedBytes;
}

// ── Rebuild SQL ────────────────────────────────────────────────────────────

export function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

// One pass over SQL text that knows strings, quoted identifiers and comments,
// so commas and parentheses inside them are never taken for structure.
interface Scan { depth: number; inLineComment: boolean }
function scan(text: string, each: (ch: string, i: number, s: Scan, quoted: boolean) => void): Scan {
  const s: Scan = { depth: 0, inLineComment: false };
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === '-' && next === '-') {
      const end = text.indexOf('\n', i);
      const stop = end < 0 ? text.length : end;
      for (let j = i; j < stop; j++) each(text[j], j, s, true);
      s.inLineComment = end < 0;
      i = stop;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end < 0 ? text.length : end + 2;
      for (let j = i; j < stop; j++) each(text[j], j, s, true);
      i = stop;
      continue;
    }
    const close = ch === "'" ? "'" : ch === '"' ? '"' : ch === '`' ? '`' : ch === '[' ? ']' : null;
    if (close) {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === close) {
          if (close !== ']' && text[j + 1] === close) { j += 2; continue; }
          break;
        }
        j++;
      }
      for (let k = i; k <= Math.min(j, text.length - 1); k++) each(text[k], k, s, true);
      i = j + 1;
      continue;
    }
    s.inLineComment = false;
    if (ch === '(') { each(ch, i, s, false); s.depth++; i++; continue; }
    if (ch === ')') { s.depth--; each(ch, i, s, false); i++; continue; }
    each(ch, i, s, false);
    i++;
  }
  return s;
}

export interface CreateTableParts {
  head: string; // `CREATE TABLE name ` up to the opening parenthesis
  body: string; // between the outer parentheses
  options: string[]; // table options after them, trimmed (`WITHOUT ROWID`, `STRICT`)
}

export function parseCreateTable(sql: string): CreateTableParts {
  if (!/^\s*CREATE\s+TABLE\b/i.test(sql)) throw new Error('not a CREATE TABLE statement');
  let open = -1;
  let closeAt = -1;
  scan(sql, (ch, i, s, quoted) => {
    if (quoted) return;
    if (ch === '(' && s.depth === 0 && open < 0) open = i;
    if (ch === ')' && s.depth === 0 && open >= 0 && closeAt < 0) closeAt = i;
  });
  if (open < 0 || closeAt < 0) throw new Error('CREATE TABLE without a column list (CREATE TABLE … AS SELECT?)');
  const tail = sql.slice(closeAt + 1).replace(/;\s*$/, '');
  return {
    head: sql.slice(0, open),
    body: sql.slice(open + 1, closeAt),
    options: splitTopLevel(tail).map((o) => o.trim()).filter(Boolean),
  };
}

export function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let from = 0;
  scan(text, (ch, i, s, quoted) => {
    if (!quoted && ch === ',' && s.depth === 0) {
      parts.push(text.slice(from, i));
      from = i + 1;
    }
  });
  parts.push(text.slice(from));
  return parts;
}

// The part's text outside strings, comments and parentheses: what its own
// column constraints say, without a CHECK(… IS NOT NULL) or a DEFAULT string.
function topLevelWords(part: string): string {
  let out = '';
  scan(part, (ch, _i, s, quoted) => {
    if (quoted) { out += ' '; return; }
    out += s.depth === 0 && ch !== ')' ? ch : ' ';
  });
  return out;
}

const TABLE_CONSTRAINT = /^(CONSTRAINT|PRIMARY|UNIQUE|CHECK|FOREIGN)$/i;

// The first token of a column definition, unquoted; null for a table
// constraint (PRIMARY KEY (…), UNIQUE (…), CHECK, FOREIGN KEY, CONSTRAINT x).
export function columnNameOf(part: string): string | null {
  let i = 0;
  for (;;) {
    while (i < part.length && /\s/.test(part[i])) i++;
    if (part.startsWith('--', i)) { const e = part.indexOf('\n', i); i = e < 0 ? part.length : e + 1; continue; }
    if (part.startsWith('/*', i)) { const e = part.indexOf('*/', i + 2); i = e < 0 ? part.length : e + 2; continue; }
    break;
  }
  const ch = part[i];
  const close = ch === '"' ? '"' : ch === '`' ? '`' : ch === '[' ? ']' : ch === "'" ? "'" : null;
  if (close) {
    let j = i + 1;
    let name = '';
    while (j < part.length) {
      if (part[j] === close) {
        if (close !== ']' && part[j + 1] === close) { name += close; j += 2; continue; }
        break;
      }
      name += part[j++];
    }
    return name;
  }
  const m = /^[^\s(]+/.exec(part.slice(i));
  if (!m) return null;
  return TABLE_CONSTRAINT.test(m[0]) ? null : m[0];
}

// The rowid twin of a WITHOUT ROWID table's CREATE statement, named `newName`.
// `pkColumns` from PRAGMA table_info (pk > 0). Throws on a statement that is
// not WITHOUT ROWID or whose primary-key columns it cannot find.
export function rowidCreateSql(sql: string, newName: string, pkColumns: readonly string[]): string {
  const { body, options } = parseCreateTable(sql);
  const kept = options.filter((o) => !/^WITHOUT\s+ROWID$/i.test(o));
  if (kept.length === options.length) throw new Error('the table is not WITHOUT ROWID');
  if (!pkColumns.length) throw new Error('no primary-key column found (PRAGMA table_info)');
  const wanted = new Map(pkColumns.map((c) => [c.toLowerCase(), c]));
  const found = new Set<string>();
  const parts = splitTopLevel(body).map((part) => {
    const col = columnNameOf(part);
    if (col == null || !wanted.has(col.toLowerCase())) return part;
    found.add(col.toLowerCase());
    if (/\bNOT\s+NULL\b/i.test(topLevelWords(part))) return part;
    const trimmed = part.replace(/\s+$/, '');
    const trailing = part.slice(trimmed.length);
    // A trailing `-- comment` would swallow a NOT NULL on the same line.
    const glue = scan(trimmed, () => {}).inLineComment ? '\n  ' : ' ';
    return `${trimmed}${glue}NOT NULL${trailing}`;
  });
  const missing = [...wanted.keys()].filter((k) => !found.has(k));
  if (missing.length) throw new Error(`primary-key column(s) not found in the CREATE statement: ${missing.map((k) => wanted.get(k)).join(', ')}`);
  return `CREATE TABLE ${quoteIdent(newName)} (${parts.join(',')})${kept.length ? ` ${kept.join(', ')}` : ''}`;
}

// The name the rebuild builds under before taking the table's place.
export function rebuildTempName(table: string): string {
  return `${table}__rowid_rebuild`;
}

// ── Arguments ──────────────────────────────────────────────────────────────

export type Command = 'report' | 'rebuild' | 'vacuum';

export interface MaintenanceArgs {
  command: Command;
  db: string;
  tables: string[];
  auto: boolean;
  measure: boolean;
  dryRun: boolean;
  backup: boolean;
}

export const USAGE = `usage: npm run db-maintenance -- <command> [options]
  report [--measure]              per table and index: disk, payload, unused, fill, overflow;
                                  WITHOUT ROWID tables too big for it; what VACUUM could give back.
                                  Read-only, safe on a running station. --measure writes a VACUUM INTO
                                  copy to the state dir for the exact size, then deletes it.
  rebuild <table…> | --auto       WITHOUT ROWID table(s) to rowid tables (--auto: the ones the report flags)
  vacuum                          VACUUM, then PRAGMA integrity_check, sizes before/after
options:
  --db <name>     another SQLite file in the state dir (default ${DEFAULT_DB})
  --dry-run       (rebuild, vacuum) print what would happen, write nothing
  --no-backup     (rebuild, vacuum) skip the rollback copy (<db>.pre-maintenance-<UTC stamp>.db)
Writes need the database to themselves: stop the controller first.`;

export function parseArgs(argv: readonly string[]): MaintenanceArgs {
  const out: MaintenanceArgs = { command: 'report', db: DEFAULT_DB, tables: [], auto: false, measure: false, dryRun: false, backup: true };
  let command: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--db') {
      const v = argv[++i];
      if (v == null || v.startsWith('--')) throw new Error('--db needs a file name');
      out.db = v;
    } else if (a === '--auto') out.auto = true;
    else if (a === '--measure') out.measure = true;
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--no-backup') out.backup = false;
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else if (command == null) command = a;
    else out.tables.push(a);
  }
  if (command == null) throw new Error('a command is needed: report, rebuild or vacuum');
  if (command !== 'report' && command !== 'rebuild' && command !== 'vacuum') throw new Error(`unknown command ${command}`);
  out.command = command;
  if (command === 'rebuild') {
    if (out.auto && out.tables.length) throw new Error('rebuild: name tables or pass --auto, not both');
    if (!out.auto && !out.tables.length) throw new Error('rebuild: name a table, or pass --auto');
  } else if (out.tables.length || out.auto) {
    throw new Error(`${command} takes no table names`);
  }
  if (out.measure && command !== 'report') throw new Error('--measure belongs to report');
  if (command === 'report' && (out.dryRun || !out.backup)) throw new Error('report writes nothing: --dry-run/--no-backup do not apply');
  return out;
}
