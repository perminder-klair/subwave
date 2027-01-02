// One reader thread of neighbours.ts: answers each chunk of track ids with their
// neighbour lists, over its own read-only connection.
import { parentPort, workerData } from 'node:worker_threads';
import { openReader } from '../library-db/lifecycle.js';
import { neighboursOf, type NeighbourQuery } from './neighbours.js';

const query = workerData as NeighbourQuery;
openReader();

parentPort?.on('message', ({ seq, ids }: { seq: number; ids: string[] }) => {
  try {
    parentPort?.postMessage({ seq, hits: ids.map(id => neighboursOf(id, query)) });
  } catch (err) {
    parentPort?.postMessage({ seq, error: err instanceof Error ? err.message : String(err) });
  }
});
