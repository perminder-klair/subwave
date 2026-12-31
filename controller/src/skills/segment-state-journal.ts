// One failover leg's view of the shared segment state (`_agent.ts`
// segmentState), so a backup rerun of the segment director starts where the
// primary did without undoing anyone else's writes.
//
// The skill tools write that state as they run: the web-search and track-dig
// skills stamp the subject they looked up, the feed skills burn the items they
// read. A primary that timed out aired none of it, so a backup must not find
// its lookups stamped ("already covered") or its items burned. But the state is
// shared: another segment (a cron skill fire, a programme beat, an operator
// press) can air and write it while the primary runs, and those writes are
// real. So each leg's tools write through a journaled view, and the leg's undo
// reverts only what that leg wrote, and only where the value is still the one
// it wrote (a later writer wins). After the undo the view is sealed: a primary
// tool call still running drops its writes instead of landing them on the
// state the backup reads.
//
// Set membership carries no writer: an item this leg added that another
// writer also added meanwhile (their add was a no-op) is removed by the undo.
//
// `segmentLeg` below ends what the leg's tools REPORTED along with what they
// wrote.
//
// Tracked shapes: top-level keys (set and delete), and Sets and Maps reached
// through the view, one level of Map values included (feedSeen's per-kind
// Sets), the shapes the tools keep. A plain object or array a tool mutates in
// place is not journaled.

type Journal = Array<() => void>;

export interface StateLeg<S extends object> {
  view: S;
  // Revert this leg's writes, then ignore any it makes afterwards.
  undo: () => void;
}

export function journaledState<S extends object>(state: S): StateLeg<S> {
  const journal: Journal = [];
  let sealed = false;
  const wrapped = new WeakMap<object, unknown>();

  const wrap = (value: unknown): unknown => {
    if (value instanceof Set) return wrapSet(value);
    if (value instanceof Map) return wrapMap(value);
    return value;
  };

  const passThrough = (target: object, prop: PropertyKey) => {
    const v = Reflect.get(target, prop, target);
    return typeof v === 'function' ? v.bind(target) : v;
  };

  function wrapSet(target: Set<unknown>): Set<unknown> {
    if (wrapped.has(target)) return wrapped.get(target) as Set<unknown>;
    const proxy: Set<unknown> = new Proxy(target, {
      get(t, prop) {
        if (prop === 'add') return (x: unknown) => {
          if (!sealed && !t.has(x)) {
            t.add(x);
            journal.push(() => { t.delete(x); });
          }
          return proxy;
        };
        if (prop === 'delete') return (x: unknown) => {
          if (sealed || !t.has(x)) return false;
          t.delete(x);
          journal.push(() => { t.add(x); });
          return true;
        };
        if (prop === 'clear') return () => {
          if (sealed) return;
          const before = [...t];
          t.clear();
          journal.push(() => { for (const x of before) t.add(x); });
        };
        return passThrough(t, prop);
      },
    });
    wrapped.set(target, proxy);
    return proxy;
  }

  function wrapMap(target: Map<unknown, unknown>): Map<unknown, unknown> {
    if (wrapped.has(target)) return wrapped.get(target) as Map<unknown, unknown>;
    const proxy: Map<unknown, unknown> = new Proxy(target, {
      get(t, prop) {
        if (prop === 'get') return (k: unknown) => wrap(t.get(k));
        if (prop === 'set') return (k: unknown, v: unknown) => {
          if (sealed) return proxy;
          const had = t.has(k);
          const before = t.get(k);
          t.set(k, v);
          journal.push(() => {
            if (!t.has(k) || t.get(k) !== v) return; // a later writer's value stands
            if (had) t.set(k, before);
            else t.delete(k);
          });
          return proxy;
        };
        if (prop === 'delete') return (k: unknown) => {
          if (sealed || !t.has(k)) return false;
          const before = t.get(k);
          t.delete(k);
          journal.push(() => { if (!t.has(k)) t.set(k, before); });
          return true;
        };
        if (prop === 'clear') return () => {
          if (sealed) return;
          const before = [...t];
          t.clear();
          journal.push(() => { for (const [k, v] of before) if (!t.has(k)) t.set(k, v); });
        };
        return passThrough(t, prop);
      },
    });
    wrapped.set(target, proxy);
    return proxy;
  }

  const view = new Proxy(state, {
    get(t, prop) {
      return wrap(Reflect.get(t, prop, t));
    },
    set(t, prop, value) {
      if (sealed) return true;
      const had = Reflect.has(t, prop);
      const before = Reflect.get(t, prop, t);
      Reflect.set(t, prop, value, t);
      journal.push(() => {
        if (Reflect.get(t, prop, t) !== value) return; // a later writer's value stands
        if (had) Reflect.set(t, prop, before, t);
        else Reflect.deleteProperty(t, prop);
      });
      return true;
    },
    deleteProperty(t, prop) {
      if (sealed || !Reflect.has(t, prop)) return true;
      const before = Reflect.get(t, prop, t);
      Reflect.deleteProperty(t, prop);
      journal.push(() => { if (!Reflect.has(t, prop)) Reflect.set(t, prop, before, t); });
      return true;
    },
  });

  return {
    view,
    undo: () => {
      if (sealed) return;
      sealed = true;
      for (let i = journal.length - 1; i >= 0; i--) journal[i]();
      journal.length = 0;
    },
  };
}

// The fields segmentLeg isolates. `grounding` may be undefined but not missing: a
// run that leaves it out must say so, not quietly keep the last leg's results.
// `sources` and `weather` are named for the same reason: what a failed leg's
// tools reported must not supply the backup's names or weather reading (#2920).
export interface SegmentLegArgs {
  segmentState: object;
  grounding: { reset(): void } | undefined;
  sources: { reset(): void } | undefined;
  weather: { reset(): void } | undefined;
  onData?: (kind: string, data: unknown) => void;
}

// The args one leg of a skill run builds its tools from, and the undo that ends
// the leg before the next one builds (defineAgent `legToolState`). What the
// tools report is per leg like the state they write: the next leg's prompt
// holds none of this one's results, so they must not ground its line (#2895),
// and its line's names and weather reading come only from its own tools (#2920).
// The undo empties `grounding` (abstain-policy.ts groundingWatch), drops the
// leg's `sources` and `weather` reports, and drops whatever a tool call still
// running reports afterwards.
export function segmentLeg<A extends SegmentLegArgs>(args: A): { args: A; undo: () => void } {
  const state = journaledState(args.segmentState);
  let over = false;
  return {
    args: {
      ...args,
      segmentState: state.view,
      onData: (kind: string, data: unknown) => { if (!over) args.onData?.(kind, data); },
    },
    undo: () => {
      over = true;
      state.undo();
      args.grounding?.reset();
      args.sources?.reset();
      args.weather?.reset();
    },
  };
}
