// One piece of slow work shared by everyone who asks for it while it runs.
//
// Each caller waits under its own AbortSignal, and the work has a third one of
// its own: a caller that leaves stops waiting, and the work is stopped only
// once nobody is left. Tied to the first caller's signal instead, a page that
// closed took the answer away from every other page waiting for the same thing
// (the Mixing Desk's waveforms: a 503 it never asks again after).

interface Entry<T> {
  promise: Promise<T>;
  stop: AbortController;
  waiting: number;
}

export class SharedWork<T> {
  private readonly running = new Map<string, Entry<T>>();

  /** The work under `key`: joined when it is running, else started. Rejects
   *  with the signal's reason when `signal` aborts first. */
  run(key: string, signal: AbortSignal, start: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (signal.aborted) return Promise.reject(signal.reason);
    const entry = this.running.get(key) ?? this.begin(key, start);
    entry.waiting += 1;
    return new Promise<T>((resolve, reject) => {
      const leave = () => {
        entry.waiting -= 1;
        if (entry.waiting === 0) {
          // Forgotten first: a caller arriving now starts afresh, rather than
          // joining work that is being stopped.
          this.forget(key, entry);
          entry.stop.abort();
        }
        reject(signal.reason);
      };
      signal.addEventListener('abort', leave, { once: true });
      entry.promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', leave));
    });
  }

  private begin(key: string, start: (signal: AbortSignal) => Promise<T>): Entry<T> {
    const stop = new AbortController();
    const entry: Entry<T> = {
      stop,
      waiting: 0,
      promise: Promise.resolve().then(() => start(stop.signal)).finally(() => this.forget(key, entry)),
    };
    this.running.set(key, entry);
    return entry;
  }

  private forget(key: string, entry: Entry<T>): void {
    if (this.running.get(key) === entry) this.running.delete(key);
  }
}
