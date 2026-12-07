// One run's commit gate on a stable tool list (#2483). The decisions are
// commit-gate-policy.ts; this holds the run's state and wires it into a
// ToolLoopAgent: the wrapped tools, prepareStep and the stop condition.
//
// One gate per run, never shared: the done-only recovery agent keeps the
// unwrapped tools and its own pinned `done`, as before.

import type { ToolSet } from 'ai';
import {
  commitGateVerdict, fallsBackToPinned, stableGateMaxSteps, earlyDoneError, LATE_DISCOVERY_ERROR,
} from './commit-gate-policy.js';

export interface CommitGate {
  // Every tool, discovery first then `done`, each judged as it executes.
  tools: ToolSet;
  // The fixed declaration order handed to the agent as `toolOrder`.
  toolOrder: string[];
  maxSteps: number;
  prepareStep: (options: { stepNumber: number }) => Promise<Record<string, unknown>>;
  // Stops the loop on an accepted `done` or a rejected late discovery.
  stopWhen: () => boolean;
  // Whether a `done` call was the accepted answer, not a refused early one.
  acceptedDone: (toolCallId: string | undefined) => boolean;
  // For the log line when a run stops on a late discovery.
  stoppedOnLateDiscovery: () => boolean;
}

export function createCommitGate(
  discovery: ToolSet,
  done: ToolSet[string],
  budget: number,
  toolChoice: 'required' | 'auto',
): CommitGate {
  const discoveryNames = Object.keys(discovery);
  let step = 0;
  const roundSteps = new Set<number>();
  let earlyDones = 0;
  let committed = false;
  let lateDiscovery = false;
  const accepted = new Set<string>();

  // Rounds finished before the step now running; calls in this step don't
  // count toward it, so a step is judged as one.
  const roundsBefore = () => [...roundSteps].filter((s) => s < step).length;

  const tools: ToolSet = {};
  for (const name of discoveryNames) {
    const original = discovery[name] as any;
    tools[name] = {
      ...original,
      execute: async (input: unknown, options: any) => {
        if (commitGateVerdict(name, roundsBefore(), budget) === 'late-discovery') {
          lateDiscovery = true;
          throw new Error(LATE_DISCOVERY_ERROR);
        }
        roundSteps.add(step);
        return original.execute(input, options);
      },
    };
  }
  tools.done = {
    ...(done as any),
    execute: async (_input: unknown, options: { toolCallId?: string }) => {
      const rounds = roundsBefore();
      if (commitGateVerdict('done', rounds, budget) === 'early-done') {
        earlyDones += 1;
        throw new Error(earlyDoneError(budget - rounds));
      }
      committed = true;
      if (options?.toolCallId) accepted.add(options.toolCallId);
      return 'Answer received.';
    },
  };

  return {
    tools,
    toolOrder: [...discoveryNames, 'done'],
    maxSteps: stableGateMaxSteps(budget),
    prepareStep: async ({ stepNumber }) => {
      step = stepNumber;
      if (!fallsBackToPinned(earlyDones)) return { toolChoice };
      // The pinned gate, for the rest of a run that reached EARLY_DONE_LIMIT.
      return roundsBefore() >= budget
        ? { activeTools: ['done'], toolChoice }
        : { activeTools: discoveryNames, toolChoice };
    },
    stopWhen: () => committed || lateDiscovery,
    acceptedDone: (toolCallId) => !!toolCallId && accepted.has(toolCallId),
    stoppedOnLateDiscovery: () => lateDiscovery && !committed,
  };
}
