// A process that does not create the station's databases, reading the playlists
// the way the tagger child does: selectSeeds (music/seed-selector.ts) through
// music/playlists.ts to station-playlists.ts load(). Spawned by
// scripts/playlists-db-guard.test.ts and not preloaded, so it holds no creation
// claim (music/library-db/creator.ts), as on a station. It opens the library the
// test made. With `write` it also tries one station playlist write.
//
// Prints one JSON line: the station's and the server's playlist names, the seed
// layer counts, and what the write answered.

import * as library from '../../src/music/library.js';
import * as playlists from '../../src/music/playlists.js';
import * as store from '../../src/music/station-playlists.js';
import { isStationPlaylistId } from '../../src/schemas/playlist.js';
import { selectSeeds } from '../../src/music/seed-selector.js';

await library.load();
const all = (await playlists.getPlaylists()) as Array<{ id: string; name: string }>;
const seeds = await selectSeeds({ seedCount: 10 });
let writeError: string | null = null;
if (process.argv.includes('write')) {
  try {
    store.create('Written By A Child', []);
  } catch (err) {
    writeError = (err as Error).message;
  }
}
console.log(JSON.stringify({
  station: all.filter((p) => isStationPlaylistId(p.id)).map((p) => p.name),
  server: all.filter((p) => !isStationPlaylistId(p.id)).map((p) => p.name),
  seeds: seeds.seeds,
  operatorPlaylists: seeds.layerCounts.operatorPlaylists,
  writeError,
}));
store.close();
