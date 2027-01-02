// The neighbour lists the tag spread votes over, read on several threads.
//
// sqlite-vec has no index: one search compares the track with every vector in the
// library, so a pass over the whole library costs the square of its size (17 ms a
// track at 20k tracks of 768 dimensions, over half an hour a pass at 50k). It is
// plain CPU work, and a track's neighbours depend only on the stored vectors,
// never on what the vote has tagged so far, so reader threads can search ahead
// while the votes still run one by one, in the caller's order. Same query, same
// order, same answer as one thread.
//
// Each thread opens its own read-only connection (neighbours-worker.ts). A thread
// that cannot start or dies costs time, never a track: its chunks are searched here.

import { Worker } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { knnAudioById, knnById, type KnnHit } from '../library-db/vectors.js';
import { fuseNeighbours } from '../tag-propagator.js';
import { readAhead } from '../../util/async-pool.js';

export interface NeighbourQuery {
  k: number;
  // Weight of the audio (CLAP) neighbours against the text ones; 0 = text alone.
  audioWeight: number;
}

export interface Neighbours {
  id: string;
  hits: KnnHit[];
}

// A track with no audio vector gets [] from the audio search, so fusion degrades
// to text alone per track, not per run.
export function neighboursOf(id: string, q: NeighbourQuery): KnnHit[] {
  const text = knnById(id, q.k);
  return q.audioWeight > 0 ? fuseNeighbours(text, knnAudioById(id, q.k), q.audioWeight, q.k) : text;
}

const CHUNK = 64;
const MAX_READERS = 4;
// Vector comparisons below which starting threads costs more than it saves:
// about two seconds of searching.
const MIN_COMPARISONS = 2_000_000;

// At most half the CPUs: the mixer encodes the stream on the same machine. Fewer
// than two threads is no gain over this one, so it is then none.
export function readerCount(ids: number, vectors: number, cpus: number = availableParallelism()): number {
  if (ids * vectors < MIN_COMPARISONS) return 0;
  const n = Math.min(MAX_READERS, Math.floor(cpus / 2), Math.ceil(ids / CHUNK));
  return n < 2 ? 0 : n;
}

interface Reader {
  search(ids: string[]): Promise<KnnHit[][]>;
  stop(): Promise<unknown>;
}

function startReader(q: NeighbourQuery, script: URL): Reader {
  const worker = new Worker(script, { workerData: q });
  const waiting = new Map<number, { resolve: (hits: KnnHit[][]) => void; reject: (err: Error) => void }>();
  let seq = 0;
  let dead: Error | null = null;
  const fail = (err: Error) => {
    dead ??= err;
    for (const w of waiting.values()) w.reject(dead);
    waiting.clear();
  };
  worker.on('message', (m: { seq: number; hits?: KnnHit[][]; error?: string }) => {
    const w = waiting.get(m.seq);
    waiting.delete(m.seq);
    if (m.hits) w?.resolve(m.hits);
    else w?.reject(new Error(m.error ?? 'no answer'));
  });
  worker.on('error', (err) => fail(err instanceof Error ? err : new Error(String(err))));
  worker.on('exit', (code) => fail(new Error(`reader thread stopped (exit ${code})`)));
  return {
    search: (ids) => new Promise((resolve, reject) => {
      if (dead) return reject(dead);
      seq += 1;
      waiting.set(seq, { resolve, reject });
      worker.postMessage({ seq, ids });
    }),
    stop: () => worker.terminate(),
  };
}

// The neighbours of `ids`, in their order, a chunk at a time. `readers` and
// `script` are for tests; the run works out its own.
export async function* neighboursInOrder(
  ids: readonly string[],
  q: NeighbourQuery,
  { readers, script = new URL('./neighbours-worker.ts', import.meta.url) }: { readers: number; script?: URL },
): AsyncGenerator<Neighbours[], void, undefined> {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += CHUNK) chunks.push(ids.slice(i, i + CHUNK));
  const here = (chunk: string[]) => chunk.map(id => ({ id, hits: neighboursOf(id, q) }));
  if (readers < 1) {
    for (const chunk of chunks) yield here(chunk);
    return;
  }
  const pool = Array.from({ length: readers }, () => startReader(q, script));
  let warned = false;
  try {
    // Two chunks a thread, so none waits for the votes between two of its own.
    yield* readAhead(chunks, readers * 2, async (chunk, i) => {
      try {
        const hits = await pool[i % readers].search(chunk);
        return chunk.map((id, j) => ({ id, hits: hits[j] }));
      } catch (err) {
        if (!warned) {
          warned = true;
          console.warn(`[tag] neighbour reader failed (${(err as Error).message}); searching on the main thread`);
        }
        return here(chunk);
      }
    });
  } finally {
    await Promise.allSettled(pool.map(r => r.stop()));
  }
}
