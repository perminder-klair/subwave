// defineAgent groups system/schema/tool/loop configuration. Resolve persona and
// tools per run; tool extras return caller state such as the picker's seen map.

import { djAgent } from './strategy/agent.js';
import { timePhase } from '../../observability/events.js';

// TArgs is the run-argument shape this agent accepts — the same object
// buildSystem and buildTools are handed. Naming it makes the hand-off from the
// call site to the tool builder a checked one: an agent whose tools need a
// scope object cannot be run without it, and a field the call site renames is a
// type error rather than a silently-defaulted constraint.
export interface AgentDefinition<TArgs = Record<string, any>, TExtras = any> {
  kind: string;
  // A function form is resolved at each run, so the schema can follow live
  // state (the picker swaps its transition-field coaching off when the on-air
  // persona isn't in DJ mode) instead of being frozen at module load. It is
  // handed the run's arguments (the picker's look-ahead show clock); read
  // outside a run (`schema` below) it gets none.
  schema?: any | ((args?: TArgs) => any);
  buildSystem: (args: TArgs) => string;
  // Called once per failover leg, so a backup rerun starts from fresh tools
  // and its own extras (the leg that answers is the one whose extras return).
  buildTools?: (args: TArgs) => { tools: any; extras?: TExtras };
  // Caller-owned state the tools WRITE (not their own closure), isolated per
  // failover leg: called before each leg builds its tools, it returns the args
  // to build them from (the state behind a view that records this leg's
  // writes) and an undo, run before the next leg builds, that reverts only
  // this leg's writes and drops any it makes later, along with anything else
  // the args collect from the tools (the segment runs' grounding). The segment
  // director needs it: the web search and track-dig skills stamp the subject
  // they looked up, and a stamped subject reads to the backup as "already
  // covered", while a segment that aired meanwhile keeps what it wrote
  // (skills/segment-state-journal.ts).
  legToolState?: (args: TArgs) => { args: TArgs; undo: () => void };
  maxSteps?: number;
  // A function form is resolved at each run, so the deadline can follow a
  // live setting (settings.llm.agentTimeoutMs) instead of being frozen at
  // module load.
  timeoutMs?: number | (() => number);
  temperature?: number;
  maxOutputTokens?: number;
  // Acceptance check on the native path's object, given this run's buildTools
  // extras (the picker checks its chosen id against the `seen` map). A miss
  // falls the run through to the done-tool harness — see djAgent's validate.
  validateObject?: (object: any, extras: TExtras) => boolean;
  // A native answer this agent accepts without any tool call (the director's
  // "stay silent"). Off by default: a pick's id must come from a tool result.
  settledWithoutTools?: (object: any) => boolean;
  // Follow the leg's per-provider discovery budget instead of the single
  // historical step — see DjAgentOptions.providerDiscoveryBudget in
  // strategy/agent.ts for why this is opt-in per agent.
  providerDiscoveryBudget?: boolean;
  // Whether the native pass's last step may not call a tool (#2795) — see
  // DjAgentOptions.answerOnLastStep. Opt-in, so every agent states it.
  answerOnLastStep?: boolean;
}

export interface AgentRunResult<TExtras = any> {
  object: any;
  steps: number;
  toolCalls: any[];
  extras: TExtras;
}

export interface DjAgentInstance<TArgs = Record<string, any>, TExtras = any> {
  readonly kind: string;
  readonly schema: any;
  readonly maxSteps: number | undefined;
  readonly timeoutMs: number | undefined;
  readonly temperature: number | undefined;
  readonly maxOutputTokens: number | undefined;
  readonly providerDiscoveryBudget: boolean;
  readonly answerOnLastStep: boolean;
  // `timeLeftMs`: the caller's own ceiling for the call (djAgent's option of
  // that name); the listener request route passes it.
  run(args: TArgs & { messages: any[]; telemetry?: Record<string, unknown>; abortSignal?: AbortSignal; timeLeftMs?: () => number }): Promise<AgentRunResult<TExtras>>;
}

function resolveTimeout(t: number | (() => number) | undefined): number | undefined {
  return typeof t === 'function' ? t() : t;
}

// Zod schemas are plain objects, so a function here can only be a dynamic
// schema factory — same convention as timeoutMs.
function resolveSchema<TArgs>(s: any | ((args?: TArgs) => any) | undefined, args?: TArgs): any {
  return typeof s === 'function' ? s(args) : s;
}

export function defineAgent<TArgs = Record<string, any>, TExtras = any>(
  def: AgentDefinition<TArgs, TExtras>,
): DjAgentInstance<TArgs, TExtras> {
  return {
    kind: def.kind,
    // Resolved on read so consumers always see what the next run would use.
    get schema() {
      return resolveSchema(def.schema);
    },
    maxSteps: def.maxSteps,
    // Resolved on read so consumers (picker-test.mjs) always see a number
    // matching what the next run would use.
    get timeoutMs() {
      return resolveTimeout(def.timeoutMs);
    },
    temperature: def.temperature,
    maxOutputTokens: def.maxOutputTokens,
    providerDiscoveryBudget: def.providerDiscoveryBudget === true,
    answerOnLastStep: def.answerOnLastStep === true,
    async run({ messages, telemetry, abortSignal, timeLeftMs, ...rest }) {
      const toolArgs = rest as TArgs;
      const system = timePhase(`${def.kind}.buildSystem`, () => def.buildSystem(toolArgs));
      // An agent with no buildTools has no extras. `extras` stays typed as
      // TExtras on the result rather than TExtras | undefined, because the only
      // agents that read it are the ones that build tools — widening it would
      // push a null check into every call site to describe a case they can't hit.
      // The leg before this one failed (only a failed leg is followed by
      // another): its writes are undone before the next leg builds.
      let undoPreviousLeg: (() => void) | null = null;
      const buildTools = def.buildTools
        ? () => {
          undoPreviousLeg?.();
          const leg = def.legToolState ? def.legToolState(toolArgs) : { args: toolArgs, undo: null };
          undoPreviousLeg = leg.undo;
          return timePhase(`${def.kind}.buildTools`, () => def.buildTools!(leg.args));
        }
        : undefined;
      const result = await djAgent({
        system,
        messages,
        ...(buildTools ? { buildTools } : {}),
        schema: resolveSchema(def.schema, toolArgs),
        maxSteps: def.maxSteps,
        timeoutMs: resolveTimeout(def.timeoutMs),
        temperature: def.temperature,
        maxOutputTokens: def.maxOutputTokens,
        kind: def.kind,
        ...(telemetry ? { telemetry } : {}),
        ...(abortSignal ? { abortSignal } : {}),
        ...(timeLeftMs ? { timeLeftMs } : {}),
        providerDiscoveryBudget: def.providerDiscoveryBudget === true,
        answerOnLastStep: def.answerOnLastStep === true,
        ...(def.settledWithoutTools ? { settledWithoutTools: def.settledWithoutTools } : {}),
        ...(def.validateObject
          ? { validate: (object: any, extras: unknown) => def.validateObject!(object, extras as TExtras) }
          : {}),
      });
      return {
        object: result.object,
        steps: result.steps,
        toolCalls: result.toolCalls,
        extras: result.extras as TExtras,
      };
    },
  };
}
