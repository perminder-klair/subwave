import { mkdirSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { config } from '../config.js';

export const stemCacheGatePath = path.resolve(config.stateDir, 'stem-cache-gate.db');

// SQLite's rollback-mode locks are shared by the controller, tagger and
// analyzer processes. Normal work can overlap; explicit cleanup is exclusive.
// Closing the connection (including process exit) releases its lease.
export function claimStemCacheGate(exclusive = false): (() => void) | null {
  mkdirSync(config.stateDir, { recursive: true });
  let db: Database.Database | undefined;
  try {
    db = new Database(stemCacheGatePath, { timeout: 0 });
    if (exclusive) {
      db.exec('BEGIN EXCLUSIVE');
    } else {
      db.exec('BEGIN');
      db.prepare('SELECT count(*) FROM sqlite_master').get();
    }
    const lease = db;
    return () => { lease.close(); };
  } catch (error) {
    db?.close();
    if ((error as { code?: string }).code?.startsWith('SQLITE_BUSY')) return null;
    throw error;
  }
}
