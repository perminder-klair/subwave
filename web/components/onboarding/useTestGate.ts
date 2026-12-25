'use client';

import { useEffect, useRef, useState } from 'react';
import { gateNext, nextStillApplies } from './nextGate';

export interface TestAnswer {
  ok: boolean;
  msg?: string;
  /** Not ok only because the library behind it has no music. */
  empty?: boolean;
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
   * stay on the step. `strict` never goes on with a connection that failed,
   * and asks again each time; an empty library still only holds once. */
  const next = async (probe: Probe, strict = false): Promise<TestAnswer | null> => {
    const refused = (a: TestAnswer) => strict && !a.ok && !a.empty;
    let got = answer && refused(answer) ? null : answer;
    if (!got || gateNext(values, values, got.ok, heldFor).kind === 'test') got = await run(probe);
    if (!got || refused(got)) return null;
    if (gateNext(values, values, got.ok, heldFor).kind === 'hold') {
      setHeldFor(values);
      return null;
    }
    return got;
  };

  return { busy, answer, held: heldFor === values && answer?.ok === false, run, next };
}
