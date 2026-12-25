'use client';

import { useEffect, useRef, useState } from 'react';
import { gateNext, nextStillApplies } from './nextGate';

export interface TestAnswer {
  ok: boolean;
  msg?: string;
}

/** A connection test. `applies` turns false once the step is gone or its
 * values were edited, for a test that asks more than once. */
export type Probe = (applies: () => boolean) => Promise<TestAnswer>;

/** A form's connection test and the Next that waits for it (nextGate.ts).
 * `values` is what the form holds now, as JSON. */
export function useTestGate(values: string) {
  const [busy, setBusy] = useState(false);
  const [tested, setTested] = useState<{ values: string; answer: TestAnswer } | null>(null);
  // The values whose failed test held Next once.
  const [heldFor, setHeldFor] = useState<string | null>(null);
  const mounted = useRef(true);
  const now = useRef(values);
  useEffect(() => {
    now.current = values;
  }, [values]);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // The last answer, only while it is about what the form holds.
  const answer = tested?.values === values ? tested.answer : null;

  /** Runs the test. Null when the answer no longer applies: Back, another
   * card or an edit while it ran. */
  const run = async (probe: Probe): Promise<TestAnswer | null> => {
    const applies = () => nextStillApplies(mounted.current, values, now.current);
    setBusy(true);
    setTested(null);
    try {
      const got = await probe(applies);
      if (!applies()) return null;
      setTested({ values, answer: got });
      return got;
    } finally {
      setBusy(false);
    }
  };

  /** Next: tests what was not tested. The answer to go on with, or null to
   * stay on the step. `strict` never goes on without a passed test, and asks
   * again after a failed one. */
  const next = async (probe: Probe, strict = false): Promise<TestAnswer | null> => {
    if (strict) {
      const got = answer?.ok ? answer : await run(probe);
      return got?.ok ? got : null;
    }
    let got = answer;
    if (!got || gateNext(values, values, got.ok, heldFor).kind === 'test') got = await run(probe);
    if (!got) return null;
    if (gateNext(values, values, got.ok, heldFor).kind === 'hold') {
      setHeldFor(values);
      return null;
    }
    return got;
  };

  return { busy, answer, held: heldFor === values && answer?.ok === false, run, next };
}
