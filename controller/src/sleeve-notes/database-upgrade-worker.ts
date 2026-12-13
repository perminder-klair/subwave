// Startup schema changes only. The controller still owns the library identity.
import Database from 'better-sqlite3';
import { DB_PATH, migrate } from './db.js';

const db = new Database(DB_PATH, { fileMustExist: true });
try {
  migrate(db);
} finally {
  db.close();
  process.disconnect?.();
}
