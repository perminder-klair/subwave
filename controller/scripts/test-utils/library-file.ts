// For a test that runs a child against a fresh state dir: a CLI (the tagger, the
// analyzer), or this test file re-run as a scenario child, which is not preloaded
// (test-utils/state-dir.ts) and so holds no claim to create a library. Only the
// controller creates library.db (music/library-create-policy.ts), so on a station a
// child always finds the file the controller's first boot made. Make that file
// here, empty, as the controller would; the child's own open() migrates it. A dir
// that already has one is left alone.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';

export function createLibraryFile(stateDir: string): void {
  const path = join(stateDir, 'library.db');
  if (!existsSync(path)) new Database(path).close();
}
