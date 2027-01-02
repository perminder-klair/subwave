// Generic async concurrency primitives; no project imports.

// Run `worker` over every item with at most `concurrency` in flight. Resolves in
// INPUT order. A worker that throws rejects the whole pool.
export async function mapPool<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const n = items.length;
  const results: R[] = new Array(n);
  if (n === 0) return results;
  // `cursor++` is atomic on the event loop, so two runners never share an index.
  let cursor = 0;
  const runners = Math.max(1, Math.min(Math.floor(concurrency) || 1, n));
  async function run(): Promise<void> {
    for (;;) {
      const i = cursor++;
      if (i >= n) return;
      results[i] = await worker(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: runners }, () => run()));
  return results;
}

// Yield `worker(item)` for every item in INPUT order, with at most `ahead` calls
// started and not yet yielded. An item whose worker fails throws at its own turn,
// so a consumer sees exactly what a serial loop would have shown it before the
// failure. A call already started when the consumer stops is left to settle.
export async function* readAhead<T, R>(
  items: readonly T[],
  ahead: number,
  worker: (item: T, index: number) => Promise<R>,
): AsyncGenerator<R, void, undefined> {
  const width = Math.max(1, Math.floor(ahead) || 1);
  const started: Promise<R>[] = [];
  let next = 0;
  while (next < items.length || started.length > 0) {
    while (next < items.length && started.length < width) {
      const p = worker(items[next], next);
      next += 1;
      // Awaited at its turn; until then a rejection is not an unhandled one.
      p.catch(() => {});
      started.push(p);
    }
    yield await started.shift()!;
  }
}

// Run an async fn once, caching the in-flight PROMISE so concurrent first
// callers share the one call instead of each starting their own. A rejection
// clears it, so a failed first call can be retried by the next caller.
export function onceAsync<R>(fn: () => Promise<R>): () => Promise<R> {
  let p: Promise<R> | null = null;
  return (): Promise<R> => {
    if (!p) {
      const mine = fn();
      p = mine;
      mine.catch(() => { if (p === mine) p = null; });
    }
    return p;
  };
}

// Memoise an async fn by key, caching the in-flight PROMISE so concurrent
// callers for one key share a single underlying call.
export function memoizeByKey<R>(
  fn: (key: string) => Promise<R>,
): (key: string) => Promise<R> {
  const cache = new Map<string, Promise<R>>();
  return (key: string): Promise<R> => {
    let p = cache.get(key);
    if (!p) {
      p = fn(key);
      cache.set(key, p);
    }
    return p;
  };
}
