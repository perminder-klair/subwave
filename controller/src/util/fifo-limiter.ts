// A FIFO concurrency limiter with a queue deadline; no project imports.
//
// At most `max` jobs run at once; the rest wait in arrival order. A job that
// has waited `queueTimeoutMs` without starting is dropped from the queue and
// its caller gets a `QueueTimeoutError`, so a caller behind a stalled upstream
// answers "busy" instead of hanging. The deadline covers the wait only: a job
// that has started runs to its own end (bound it with its own timeout).
// `queueTimeoutMs` may be a function, read as each job joins the queue, so a
// module-level limiter's deadline can be shortened by a test.

export class QueueTimeoutError extends Error {
  constructor(waitedMs: number) {
    super(`queued ${waitedMs} ms without a free slot`);
    this.name = 'QueueTimeoutError';
  }
}

export interface FifoLimiter {
  run<T>(job: () => Promise<T>): Promise<T>;
  /** Jobs running now. */
  readonly active: number;
  /** Jobs waiting for a slot. */
  readonly waiting: number;
}

export function createFifoLimiter(opts: { max: number; queueTimeoutMs: number | (() => number) }): FifoLimiter {
  const max = Math.max(1, Math.floor(opts.max) || 1);
  const readTimeout = opts.queueTimeoutMs;
  const queueTimeout = () => Math.max(0, typeof readTimeout === 'function' ? readTimeout() : readTimeout);
  let active = 0;
  const queue: Array<{ start: () => void }> = [];

  const release = () => {
    active--;
    const next = queue.shift();
    if (next) next.start();
  };

  return {
    run<T>(job: () => Promise<T>): Promise<T> {
      const go = (): Promise<T> => {
        active++;
        let p: Promise<T>;
        try {
          p = job();
        } catch (err) {
          release();
          return Promise.reject(err);
        }
        return p.finally(release);
      };
      if (active < max && queue.length === 0) return go();
      const queueTimeoutMs = queueTimeout();
      return new Promise<T>((resolve, reject) => {
        const waiter = {
          start: () => {
            clearTimeout(timer);
            go().then(resolve, reject);
          },
        };
        const timer = setTimeout(() => {
          const i = queue.indexOf(waiter);
          if (i >= 0) queue.splice(i, 1);
          reject(new QueueTimeoutError(queueTimeoutMs));
        }, queueTimeoutMs);
        queue.push(waiter);
      });
    },
    get active() { return active; },
    get waiting() { return queue.length; },
  };
}
