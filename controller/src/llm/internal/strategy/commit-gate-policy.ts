// The commit gate on a stable tool list (#2483): which tool call a done-tool
// run accepts, judged on the model's answer instead of on the request.
//
// The pinned gate (agent.ts gatedDiscoveryPrepareStep) narrows `activeTools`
// per step: discovery tools below the commit point, `done` alone at it. That
// keeps a model from committing an id before it has seen a tool result, and on
// Ollama, which is sent no tool_choice at all, it is the only lever there is.
// Its cost is the request: the declared tool list changes on every step, and
// Ollama renders the declarations right after the system text, so a local
// llama.cpp runner can reuse no more than the system prompt from one call to
// the next. On a sliding-window model (Gemma 4) that is a full re-read of
// every step's prompt. A stable list lets a step extend the previous step's
// prompt within one pick; the next pick's first step still diverges after the
// tools, so this buys within-pick reuse, not reuse across picks.
//
// A leg whose capability asks for it (`capabilities.ts` `declaresStableToolList`)
// declares every tool on every step, in one fixed order, and this module
// decides each call as it executes:
//
//   - a discovery call below the budget runs;
//   - `done` once the budget is spent is the answer;
//   - `done` before that is an EARLY DONE: rejected with a tool error that
//     tells the model to search first, so no id is accepted before a tool has
//     returned results, exactly as under the pinned gate;
//   - a discovery call once the budget is spent is a LATE DISCOVERY: rejected,
//     and the run stops there so the existing done-only recovery takes over.
//
// Bounded: a run refuses at most EARLY_DONE_LIMIT early dones. The first
// keeps the stable list, so the refusal is a real second chance on a cached
// prefix; the last falls back to the pinned gate for the rest of the run,
// which costs a cache miss on a misbehaving run only. The step cap grows by
// the limit so the pinned steps still fit: discovery budget, plus the limit,
// plus the ONE commit step. The run still makes exactly one commit attempt; an
// early done is not one, because it is refused before it counts. A `done` the
// gate never judges (schema-invalid, or called while not offered) ends the run
// as hasToolCall('done') did, so the done-only recovery gets its turn
// (commit-gate.ts stopWhen).

export const EARLY_DONE_LIMIT = 2;

export type CommitGateVerdict = 'accept' | 'early-done' | 'late-discovery';

// `roundsDone` counts the steps before this one in which a discovery call ran.
// Calls in the same step are judged alike, so two searches in one step are one
// round, as they are under the pinned gate.
export function commitGateVerdict(toolName: string, roundsDone: number, budget: number): CommitGateVerdict {
  const spent = roundsDone >= budget;
  if (toolName === 'done') return spent ? 'accept' : 'early-done';
  return spent ? 'late-discovery' : 'accept';
}

// At the limit the run pins activeTools again.
export function fallsBackToPinned(earlyDones: number): boolean {
  return earlyDones >= EARLY_DONE_LIMIT;
}

// The step cap of a stable-list run: room for the pinned fallback after every
// refused early done, and never more than one commit step.
export function stableGateMaxSteps(budget: number): number {
  return budget + EARLY_DONE_LIMIT + 1;
}

// The tool errors the model reads. They name no tool but `done`, because the
// same gate serves the picker, the request matcher and the segment director,
// whose discovery tools differ.
export function earlyDoneError(roundsLeft: number): string {
  const rounds = roundsLeft === 1 ? 'one round' : `${roundsLeft} rounds`;
  return `Not yet: call one of the other tools first (${rounds} before \`done\`), then call \`done\` with an answer taken from what they return.`;
}

export const LATE_DISCOVERY_ERROR = 'No more searching: call `done` now with your answer, taken from the results you already have.';
