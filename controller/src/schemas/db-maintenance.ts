import { z } from 'zod';

// Settings → Backup → "Database maintenance": the library database's
// report, the "vacuum on next restart" flag, the last boot run and the
// rollback copies. The report and the run come from the same code as
// `npm run db-maintenance` (music/db-maintenance-cli.ts); the files, the
// background refresh and the boot hook live in music/db-maintenance-state.ts,
// the routes in routes/library/db-maintenance.ts.

// How many tables and indexes the stored report keeps, biggest first.
export const DB_MAINTENANCE_TOP_BTREES = 8;

const bytes = z.number().min(0);

export const dbMaintenanceBtreeSchema = z.object({
  name: z.string(),
  kind: z.enum(['table', 'index']),
  table: z.string(),
  withoutRowid: z.boolean(),
  diskBytes: bytes,
  payloadBytes: bytes,
  unusedBytes: bytes,
  // payload / disk, 0–100, rounded; null for an empty b-tree.
  fillPct: z.number().min(0).max(100).nullable(),
  overflowPages: z.number().int().min(0),
});
export type DbMaintenanceBtree = z.infer<typeof dbMaintenanceBtreeSchema>;

export const dbMaintenanceFlaggedSchema = z.object({
  table: z.string(),
  diskBytes: bytes,
  avgRowPayload: bytes,
  reason: z.string(),
  estimatedSavingBytes: bytes,
});

export const dbMaintenanceReportSchema = z.object({
  // The database file's name in the state dir (never a host path).
  db: z.string(),
  takenAt: z.string(),
  durationMs: z.number().int().min(0),
  fileBytes: bytes,
  pageSize: z.number().int().min(0),
  pageCount: z.number().int().min(0),
  freelistBytes: bytes,
  journalMode: z.string(),
  unusedBytes: bytes,
  vacuumEstimateBytes: bytes,
  btreeCount: z.number().int().min(0),
  top: z.array(dbMaintenanceBtreeSchema),
  flagged: z.array(dbMaintenanceFlaggedSchema),
  // WITHOUT ROWID tables with small rows: fine, listed so the card can say so.
  withoutRowidFine: z.array(z.string()),
});
export type DbMaintenanceReport = z.infer<typeof dbMaintenanceReportSchema>;

// The flag file the boot hook runs (state dir db-maintenance-pending.json).
export const dbMaintenancePendingSchema = z.object({
  requestedAt: z.string(),
  db: z.string(),
  // `rebuild --auto` before the VACUUM: set when the report flagged a table,
  // or when no report had been taken (--auto then finds out by itself).
  rebuild: z.boolean(),
  vacuum: z.literal(true),
  backup: z.boolean(),
});
export type DbMaintenancePending = z.infer<typeof dbMaintenancePendingSchema>;

// What the last boot run did (state dir db-maintenance-last-run.json). Written
// once when the run starts (`endedAt` null, `ok` null) and again at its end,
// so a run the process never finished reads as interrupted.
export const dbMaintenanceRunResultSchema = z.object({
  db: z.string(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  ok: z.boolean().nullable(),
  // Refused before anything was written (disk space, the file in use…).
  refused: z.boolean(),
  error: z.string().nullable(),
  rebuild: z.boolean(),
  rebuiltTables: z.array(z.string()),
  beforeBytes: bytes.nullable(),
  afterBytes: bytes.nullable(),
  // The rollback copy's file name in the state dir.
  rollbackCopy: z.string().nullable(),
  integrity: z.string().nullable(),
  log: z.array(z.string()),
});
export type DbMaintenanceRunResult = z.infer<typeof dbMaintenanceRunResultSchema>;

export const dbMaintenanceRollbackCopySchema = z.object({
  name: z.string(),
  bytes,
  modifiedAt: z.string(),
});
export type DbMaintenanceRollbackCopy = z.infer<typeof dbMaintenanceRollbackCopySchema>;

// GET /library/db-maintenance: stored figures only, never a scan.
export const dbMaintenanceStateSchema = z.object({
  db: z.string(),
  report: dbMaintenanceReportSchema.nullable(),
  refreshing: z.boolean(),
  refreshError: z.string().nullable(),
  pending: dbMaintenancePendingSchema.nullable(),
  lastRun: dbMaintenanceRunResultSchema.nullable(),
  rollbackCopies: z.array(dbMaintenanceRollbackCopySchema),
  // Free bytes on the state dir's disk now (statfs, no scan); null unknown.
  diskFreeBytes: bytes.nullable(),
  // The database (+ WAL) on disk now (stat, no scan), and what a boot run with
  // its rollback copy needs free on the state dir's disk (the policy's
  // vacuumBytesNeeded: the copy, the VACUUM's journal, and its scratch copy
  // when SQLite's temp dir shares that disk); null when there is no database.
  dbBytes: bytes.nullable(),
  runNeedsBytes: bytes.nullable(),
});
export type DbMaintenanceState = z.infer<typeof dbMaintenanceStateSchema>;

export const dbMaintenanceVacuumBodySchema = z.object({
  restartNow: z.boolean(),
}).strict();
export type DbMaintenanceVacuumBody = z.infer<typeof dbMaintenanceVacuumBodySchema>;

// POST /library/db-maintenance/vacuum-on-restart: 202 when restarting.
export const dbMaintenanceVacuumResponseSchema = z.object({
  pending: dbMaintenancePendingSchema,
  restarting: z.boolean(),
});

// POST /library/db-maintenance/report: 202, the refresh runs in the background.
export const dbMaintenanceRefreshResponseSchema = z.object({
  refreshing: z.literal(true),
  // false when a refresh was already running (one at a time).
  started: z.boolean(),
});
