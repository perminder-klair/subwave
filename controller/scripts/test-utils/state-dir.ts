// Preloaded into every test process by scripts/run-tests.ts (`--import`) to give
// each test file its own empty STATE_DIR: layer 2 of the two that header explains.
//
// The file owns that dir, so it is also the process that creates its library.db,
// as the controller does on a station (music/library-db/creator.ts). The claim is
// this process's alone: a CLI or child a test spawns is not preloaded and only
// opens the library the test made, as on a station.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claimLibraryCreation } from '../../src/music/library-db/creator.js';
import { STATE_DIR_PREFIX } from './stale-state-dirs.js';
import { createTempDir } from './temp-dir.js';

process.env.SUBWAVE_TEST_STATE_DIR_BEFORE_PRELOAD = process.env.STATE_DIR ?? '';
process.env.STATE_DIR = createTempDir(join(tmpdir(), STATE_DIR_PREFIX));
claimLibraryCreation('test process');
