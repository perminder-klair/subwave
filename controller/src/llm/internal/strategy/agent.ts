// agentPlan resolves native output or forced done-tool output per leg. Ollama
// skips native: it can return empty schema-valid JSON without discovery.
// Recovery proceeds through done-only, terminal collapse (#1157), then text salvage.
// All attempts share one deadline, and the native leg may use only part of it
// (NATIVE_DEADLINE_SHARE); throw so callers can use their stateless fallback.
// Each failover leg is a fresh run: its own deadline, its own tools (see
// `buildTools`), and a primary that has not answered within
// FIRST_ANSWER_SHARE of the budget gives the call to a waiting backup.
// An agent that opts in (answerOnLastStep) gets a native last step that may
// not call a tool, where the leg keeps its tools declared for 'none' (#2795).

import { Output, isStepCount, hasToolCall, ToolLoopAgent, ToolChoiceViolationError, tool } from 'ai';
import type { ModelMessage, ToolSet, ToolLoopAgentSettings } from 'ai';
import { z } from 'zod';
import { PICKER_TOOL_TIMEOUT_MS as TOOL_TIMEOUT_MS } from '../tools/picker/defs.js';
import { exactRequestAnswer, exactRequestIn, exactRequestStop } from '../tools/picker/exact-request.js';
import { withFailover } from '../core/failover.js';
import { withTransientRetry, withDeadline } from '../core/retry.js';
import { attemptInFailoverPair, firstAnswerWatch, timedOutResendBarred } from '../core/retry-policy.js';
import { FIRST_ANSWER_SHARE } from '../core/failover-policy.js';
import { markFirstAnswerCut, stripThinking, extractJson, leakedToolCallArgs, usageOf, perfOf, warningsOf, flattenToolCalls, failureDiagnostics, renderTerminalPrompt, isModelUnavailable, isGenerationControlError, createUsageMeter, endOnUserTurn } from '../core/pure.js';
import type { StepLike, ToolCallLike, ToolCallSummary, TokenUsage, UsageMeter } from '../core/pure.js';
import { needsToolCallObject, llmCallOptions, samplingWithLocalKnobs, forcedToolChoice, nativeFirstStepToolChoice, nativeLastStepToolChoice, runDiscoverySteps, declaresStableToolList } from '../provider/capabilities.js';
import type { Leg } from '../provider/legs.js';
import { objectViaToolCall } from './object-via-tool.js';
import { agentPlan } from './plan.js';
import { createCommitGate } from './commit-gate.js';
import { resolveMaxOutputTokens } from '../../../settings.js';
import { recordAgentRetry } from '../telemetry/log.js';

// Loose views of an AI SDK ToolLoopAgent generate result — only the fields the
// cascade reads. `AgentLike` is the minimal surface runDeadlined needs.
interface AgentGenerateResult {
  output?: unknown;
  text: string;
  finishReason?: unknown;
  usage?: TokenUsage;
  totalUsage?: TokenUsage;
  steps?: StepLike[];
  staticToolCalls?: ToolCallLike[];
  // Final step only — ai@7 builds each step's response.messages from that
  // step's content alone. The whole run's trail is `responseMessages`.
  response?: { messages?: ModelMessage[] };
  responseMessages?: ModelMessage[];
}
interface AgentLike {
  generate(options: { messages: ModelMessage[]; abortSignal?: AbortSignal }): Promise<AgentGenerateResult>;
}

// The SDK throws before completing a step when a model declines a required
// tool. Preserve completed discovery and the declining text so the existing
// done-only/terminal recovery gets the same evidence as before. Billed usage
// goes to the leg's shared meter, which outlives the throw.
function createAgentAttempt(meter: UsageMeter) {
  const steps: StepLike[] = [];
  // Appended per step: each step's response.messages holds that step alone,
  // and recovery needs every discovery call and result, not just the last.
  let responseMessages: ModelMessage[] = [];
  const callbacks = {
    onStepEnd: event => {
      steps.push(event);
      responseMessages = [...responseMessages, ...event.response.messages];
    },
    onLanguageModelCallEnd: meter.onLanguageModelCallEnd,
  } satisfies Pick<ToolLoopAgentSettings<never, ToolSet>, 'onStepEnd' | 'onLanguageModelCallEnd'>;
  return {
    callbacks,
    // What finished steps produced so far, available even when the run threw.
    trail: () => ({ steps: [...steps], messages: [...responseMessages] }),
    declined(err: ToolChoiceViolationError): AgentGenerateResult {
      const text = err.content.filter(part => part.type === 'text').map(part => part.text).join('\n');
      const messages: ModelMessage[] = [...responseMessages, { role: 'assistant', content: text }];
      return {
        text,
        finishReason: err.finishReason,
        steps: [...steps, { toolCalls: [] }],
        staticToolCalls: [],
        response: { messages },
        responseMessages: messages,
      };
    },
  };
}

interface AgentFailureError extends Error {
  text?: string;
  finishReason?: unknown;
  usage?: unknown;
  steps?: unknown;
}
interface DjAgentOptions {
  system: string;
  messages: ModelMessage[];
  tools?: ToolSet;
  // Builds the tools afresh for each leg, with whatever state they collect
  // (`extras`, e.g. the picker's `seen` map), and wins over `tools`. A backup
  // leg must not inherit the primary's: picker tools drop every id already in
  // `seen` as "already shown this pick", so a rerun on the primary's map would
  // never see the candidates the primary found, and a late primary tool call
  // could still write into it. The answering leg's extras are returned.
  buildTools?: () => { tools?: ToolSet; extras?: unknown };
  schema?: z.ZodTypeAny;
  maxSteps?: number;
  temperature?: number;
  maxOutputTokens?: number;
  kind?: string;
  timeoutMs?: number;
  validate?: (object: unknown, extras?: unknown) => boolean;
  // An answer that is complete WITHOUT a discovery call — see the native
  // branch. Absent, every native answer must have explored.
  settledWithoutTools?: (object: unknown) => boolean;
  telemetry?: Record<string, unknown>;
  // Follow the leg's per-provider discovery budget instead of the pinned single
  // historical step. Opt-in per agent, OFF by default: a caller's step cap can
  // be load-bearing, so only pick/request ask for it.
  providerDiscoveryBudget?: boolean;
  // Close the native pass's last step to tools (toolChoice 'none', where the
  // leg keeps its tools declared for it: capabilities.ts noneKeepsTools), so a
  // model still searching there answers from what it found instead of ending
  // the run with no object and paying for the done-tool rescue (#2795).
  // Opt-in per agent, OFF by default. Closing it is not free: a search that
  // step makes still runs, and the rescue commits with its results in view,
  // so the agent loses that round. An agent whose last round can matter keeps
  // it: the request agent (it may find a named song), and an agent on a
  // 2-step cap, whose last step is its only second fetch.
  answerOnLastStep?: boolean;
  abortSignal?: AbortSignal;
  // The caller's own time left for this call, from a ceiling it owns (a
  // listener request keeps its catalogue reserve). Read as each leg starts,
  // and only on a two-leg call (retry-policy.ts attemptInFailoverPair): the
  // leg's budget is the smaller of `timeoutMs` and it, so a backup never gets
  // a fresh budget past the caller's ceiling, and withFailover sends no backup
  // it would leave under MIN_BACKUP_BUDGET_MS (failover-policy.ts). Absent, or
  // on a call no backup can take, every leg gets `timeoutMs`, as before.
  timeLeftMs?: () => number;
}

// Operator-overridable via settings.llm.maxOutputTokens (#712); 0 keeps this
// default. Threaded down to objectViaToolCall and the ToolLoopAgent so the cap
// is uniform across sub-paths.
const MAX_TOKENS_AGENT = 8000;

// Per-tool execution timeout on the tool-running agents, so a hung discovery
// call can't burn the whole shared deadline. The SDK aborts the tool and feeds
// the model a tool-error result, so the loop keeps moving and no throw reaches
// the transient/failover classifiers. Segment tools keep their own 8s internal
// timeout; this is the backstop above it.

// prepareStep pins activeTools so every step is a cornered single-purpose
// request: below the commit point discovery only, at or past it `done` only.
// Restricting activeTools at the request level is the only lever cloud Ollama
// models honour — they ignore a plain toolChoice:'required' with several tools
// visible and emit prose instead.
//
// The commit point is runDiscoverySteps(leg.cfg, providerDiscoveryBudget). On
// every forced-tool provider it still resolves to 1, leaving no free middle
// step. Do NOT re-widen forced-tool providers here — provider/capabilities.ts
// is the one place that decision lives. The step cap is DERIVED (budget + 1),
// so the run always makes exactly ONE forced `done` attempt before recovery;
// extra `done` steps on a polluted trail make compliance worse, not better.
//
// A leg that declares a stable tool list (capabilities.ts
// declaresStableToolList, local Ollama, #2483) skips the pinning: every step
// declares every tool, so consecutive calls share their prompt prefix, and
// strategy/commit-gate.ts enforces the same commit point on the model's answer.

function buildDoneTool(schema: z.ZodTypeAny) {
  return tool({
    description: 'Call this exactly once when you have your final answer. Pass the answer as input. Calling this tool IS how you respond — do not emit text after.',
    inputSchema: schema,
  });
}

// Steps below `commitAfter` force a discovery tool — never `done` — so the model
// can't commit a hallucinated id before seeing library results; at or past it
// only `done` is active, guaranteeing a call before the step cap. `toolChoice`
// is the leg's forced value ('required', or 'auto' when the operator downgrades
// it for a crash-prone server, #570); the activeTools pinning holds either way.
function gatedDiscoveryPrepareStep(discoveryToolNames: string[], toolChoice: 'required' | 'auto', commitAfter: number) {
  return async ({ stepNumber }: { stepNumber: number }) => {
    if (stepNumber >= commitAfter) {
      return { activeTools: ['done'], toolChoice };
    }
    return { activeTools: discoveryToolNames, toolChoice };
  };
}

// The done-only recovery agent: one re-run of the loop with `done` as the only
// legal move, fed the failed run's discovery trail. The attempt after this one
// leaves the loop behind entirely (renderTerminalPrompt + objectViaToolCall).
function buildRecoveryAgent(leg: Leg, system: string, allTools: ToolSet | undefined, temperature: number, maxOutputTokens: number, forcedChoice: 'required' | 'auto', attempt: ReturnType<typeof createAgentAttempt>) {
  return new ToolLoopAgent({
    ...attempt.callbacks,
    // Recovery forces done-only every step → no-think model (see above).
    model: leg.noThinkModel ?? leg.model,
    // An explicit terminal instruction for gemma-class models that emit prose
    // instead of obeying toolChoice:'required' (#555). It goes in
    // `instructions`, not a trailing user turn, so it can't create two
    // consecutive user messages and trip providers requiring strict role
    // alternation.
    instructions: `${system}\n\nYou now have everything you need. Respond ONLY by calling the \`done\` tool with your final answer — do not write a normal text message.`,
    tools: allTools,
    stopWhen: [isStepCount(2), hasToolCall('done')],
    temperature,
    maxOutputTokens,
    // Recovery forces done-only every step, so it has the same
    // Anthropic/DeepSeek thinking conflict as the main run — suppress here too.
    ...llmCallOptions(leg.cfg, { forceNoThink: true }),
    toolChoice: forcedChoice,
    prepareStep: async () => ({ activeTools: ['done'], toolChoice: forcedChoice }),
  } as any);
}

// withDeadline + withTransientRetry around one agent.generate(). The `timeout`
// generate option is not honoured by the ai-sdk-ollama transport, so the
// wall-clock ceiling is enforced here; the abort signal is forwarded so
// transports that do support cancellation stop the request server-side.
//
// `deadlineAt` is a SHARED absolute timestamp, not a fresh duration per call:
// every attempt for one pick draws down the same budget, so a slow main run
// leaves less time for recovery instead of resetting the clock. undefined means
// no deadline.
//
// `firstAnswer` (absolute, plus the leg's answer state) is set only for an
// unpinned primary with a backup that can take over: a run still unanswered
// at that moment ends there, so withFailover gives the call to the backup.
// withDeadline asks the answer state when the moment comes, so a leg that
// answered by then keeps the rest of the shared budget.
interface FirstAnswerBudget { at: number; answered: () => boolean }

function runDeadlinedCall<T>(deadlineAt: number | undefined, kind: string, label: string, fn: (signal?: AbortSignal) => Promise<T>, parentSignal?: AbortSignal, firstAnswer?: FirstAnswerBudget): Promise<T> {
  const combine = (signal?: AbortSignal) => {
    if (!parentSignal) return signal;
    if (!signal) return parentSignal;
    return AbortSignal.any([parentSignal, signal]);
  };
  if (deadlineAt == null) {
    return withTransientRetry(kind, () => fn(combine()), parentSignal);
  }
  const remaining = deadlineAt - Date.now();
  if (remaining <= 0) {
    const err = new Error(`${kind} ${label} — no time left on the shared deadline`);
    err.name = 'AgentDeadlineError';
    return Promise.reject(err);
  }
  return withDeadline(remaining, `${kind} ${label}`, (signal) =>
    withTransientRetry(kind, () => fn(combine(signal)), combine(signal)),
  firstAnswer ? { ms: firstAnswer.at - Date.now(), answered: firstAnswer.answered } : undefined);
}

// The tool-call turns of a run and the tool results answering them, without
// the model's prose or final answer. Kept only when it holds a tool result.
export function nativeToolExchange(trail: ModelMessage[]): ModelMessage[] {
  const out = trail.filter((m) => m.role === 'tool'
    || (m.role === 'assistant' && Array.isArray(m.content) && m.content.some((part: any) => part?.type === 'tool-call')));
  return out.some((m) => m.role === 'tool') ? out : [];
}

// What a native miss looked like, for its log line. The SDK's own message
// can't tell the failure modes apart: "could not parse the response" covers
// both prose and an EMPTY reply (a hosted Claude thinking, then ending its turn
// with no text, billed but blank), and "No output generated" is a run that hit
// its step cap still calling tools. Each step reads as its tool names or as
// `reply(<finish>, <chars>, <output tokens>)`; a non-empty unparsed text is
// quoted short. Pure, so the wording is pinned without a model call.
export interface NativeMissStep extends StepLike {
  finishReason?: unknown;
  text?: string;
}
// `closedLast`: the run's last step was sent toolChoice 'none', so a cap hit
// there means the model (or a server in front of it) ignored it.
export function describeNativeMiss(err: unknown, steps: readonly NativeMissStep[], cap: number, closedLast = false): string {
  const trail = steps.map((s) => {
    const names = (s.toolCalls || []).map((c) => c.toolName || '?');
    if (names.length) return names.join('+');
    return `reply(${String(s.finishReason ?? '?')}, ${(s.text || '').length} chars, ${usageOf({ usage: s.usage }).output} out)`;
  });
  const last = steps.at(-1);
  const hitCap = steps.length >= cap && (last?.toolCalls || []).length > 0;
  const text = (err as { text?: unknown } | null)?.text;
  const quoted = typeof text === 'string' && text.trim() ? ` · text "${text.trim().replace(/\s+/g, ' ').slice(0, 120)}"` : '';
  const capNote = hitCap ? ` · hit the ${cap}-step cap still calling tools${closedLast ? ' (its last step was sent tool_choice none)' : ''}` : '';
  return `steps ${trail.length ? trail.join(' → ') : 'none'}${capNote}${quoted}`;
}

// The done-tool run's discovery budget after a native miss: the leg's budget
// less the native steps that called a tool. Zero is safe only because the
// caller passes steps solely when their tool results are carried forward, so
// a run that commits at step 0 always has real candidates in view.
export function remainingDiscoverySteps(budget: number, carriedSteps: StepLike[]): number {
  const spent = carriedSteps.filter((s) => (s.toolCalls || []).length > 0).length;
  return Math.max(0, budget - spent);
}

// Share of the shared deadline the native leg may use. A native call that hangs
// would otherwise hold the whole budget (seen live: one pick waited the full
// 90s and fell to the pool), leaving the done-tool path nothing; capped, the
// rest of the cascade still gets its turn, with every step the native run
// finished carried into it.
export const NATIVE_DEADLINE_SHARE = 0.5;

async function runDeadlined(deadlineAt: number | undefined, kind: string, label: string, agent: AgentLike, messages: ModelMessage[], attempt?: ReturnType<typeof createAgentAttempt>, parentSignal?: AbortSignal, firstAnswer?: FirstAnswerBudget): Promise<AgentGenerateResult> {
  try {
    return await runDeadlinedCall(deadlineAt, kind, label, (signal) => agent.generate({
      messages,
      ...(signal ? { abortSignal: signal } : {}),
    }), parentSignal, firstAnswer);
  } catch (err) {
    if (attempt && ToolChoiceViolationError.isInstance(err)) return attempt.declined(err);
    throw err;
  }
}

export async function djAgent({
  system,
  messages,
  tools: staticTools,
  buildTools,
  schema,
  maxSteps = 8,
  temperature = 0.6,
  maxOutputTokens = resolveMaxOutputTokens(MAX_TOKENS_AGENT),
  kind = 'sdk.djAgent',
  timeoutMs,
  providerDiscoveryBudget = false,
  answerOnLastStep = false,
  abortSignal = undefined,
  timeLeftMs,
  telemetry = {},
  // Caller acceptance check on the NATIVE path's object only — that branch
  // validates schema shape, not content, so a fabricated-but-well-formed answer
  // would otherwise sail through. A miss falls through to the done-tool path.
  // Not applied to done-tool/recovery results: the caller repairs those itself
  // with the full `seen` context.
  validate,
  settledWithoutTools,
}: DjAgentOptions): Promise<{ object: unknown; steps: number; toolCalls: ToolCallSummary[]; extras?: unknown }> {
  return withFailover(
    kind,
    (err) => ({ system, messages, ...failureDiagnostics(err) }),
    async (leg: Leg) => {
      const built = buildTools ? buildTools() : { tools: staticTools, extras: undefined };
      const tools = built.tools;
      const extras = built.extras;
      const toolCount = tools ? Object.keys(tools).length : 0;
      const plan = agentPlan(leg.cfg, schema, toolCount);
      // The opt-in is the caller's; the budget is read off the LEG, so a
      // failover to a backup on a different provider re-resolves it.
      const discoverySteps = runDiscoverySteps(leg.cfg, providerDiscoveryBudget);
      const gatedMaxSteps = discoverySteps + 1;
      // Branches override before their await, so a failure record always
      // attributes to the path actually attempted.
      let lastVia = 'ai-sdk:agent';
      // This leg's budget: `timeoutMs`, capped by the caller's time left only
      // on a two-leg call (an unpinned primary with a usable backup, or the
      // backup after it). A call no backup can take keeps its whole budget, as
      // a single-leg station always has.
      const budgetMs = legBudgetMs(timeoutMs, attemptInFailoverPair() ? timeLeftMs : undefined);
      // One shared wall-clock ceiling for every attempt below.
      const deadlineAt = budgetMs !== undefined ? Date.now() + budgetMs : undefined;
      const nativeDeadlineAt = budgetMs !== undefined ? Date.now() + Math.floor(budgetMs * NATIVE_DEADLINE_SHARE) : undefined;
      // Only an unpinned primary with a usable backup has a watch: everywhere
      // else an unanswered leg keeps its whole budget, as before.
      const answered = firstAnswerWatch();
      const firstAnswer = budgetMs !== undefined && answered
        ? { at: Date.now() + Math.floor(budgetMs * FIRST_ANSWER_SHARE), answered }
        : undefined;
      // Tokens billed across EVERY leg below, counted as each provider call
      // ends — including legs that throw, decline or hit their step cap, which
      // leave no result to read usage from. This sum is what telemetry/log.ts
      // records, on success and (attached to the error) on failure, and what
      // the daily token cap counts against.
      const billingMeter = createUsageMeter();
      // Context capacity is the peak individual request, while billing counts
      // every call. Observe the same callbacks so declines and retries retain
      // both measurements without counting any tokens twice.
      let contextPeakInput = 0;
      const meter: UsageMeter = {
        ...billingMeter,
        onLanguageModelCallEnd: event => {
          contextPeakInput = Math.max(contextPeakInput, usageOf({ usage: event.usage }).input);
          billingMeter.onLanguageModelCallEnd(event);
        },
      };
      try {
        // No discovery tools + a model that ignores JSON mode: no loop to run,
        // and ToolLoopAgent + Output.object would throw NoObjectGeneratedError.
        if (plan === 'object-via-tool') {
          lastVia = 'ai-sdk:tool';
          const { object, perf, warnings } = await runDeadlinedCall(deadlineAt, kind, 'agent object',
            (signal) => objectViaToolCall(leg, { system, prompt: undefined, messages, schema, temperature, maxOutputTokens, signal, meter }), abortSignal, firstAnswer);
          return {
            value: { object, steps: 0, toolCalls: [], extras },
            via: lastVia,
            sampling: samplingWithLocalKnobs(leg.cfg, { temperature }),
            usage: meter.usage(),
            contextPeakInput,
            perf,
            warnings,
            extra: { system, messages, toolCalls: [], steps: 0, response: JSON.stringify(object, null, 2), ...telemetry },
          };
        }

        // The native run's finished steps, read after a miss. Its tool calls fill
        // the caller's `seen` map, and the same tools dedupe against it, so a
        // done-tool run started from the bare messages re-searches, finds every
        // match "already shown this pick", and never sees what the native run
        // found: a listener asking for a track the library holds was told it
        // was not there. Carrying the trail keeps those results in view.
        let nativeTrailOf: (() => { steps: StepLike[]; messages: ModelMessage[] }) | null = null;
        // A native run that stopped on an exact named recording (#2528) has no
        // object by design: that is an answer, not a miss.
        const nativeExactOf = () => (nativeTrailOf ? exactRequestIn(flattenToolCalls(nativeTrailOf())) : null);

        // Native-first structured output. A miss falls through to the done-tool
        // path below, which takes the attribution over from here.
        if (plan === 'native-then-done') {
          // The last step answers (#2795), for an agent that opts in: the
          // tools stay declared, so the prompt prefix and the earlier calls
          // stay valid, but it may not call one. Judged against the native
          // cap, so a one-discovery-step leg still gets its discovery on step
          // 0. A leg where 'none' drops the tools keeps the step open
          // (capabilities.ts). An unusable answer still falls through below
          // with the trail, as an open step's would.
          const lastStepChoice = answerOnLastStep ? nativeLastStepToolChoice(leg.cfg) : undefined;
          try {
            lastVia = 'ai-sdk:agent:native';
            const nativeAttempt = createAgentAttempt(meter);
            nativeTrailOf = nativeAttempt.trail;
            const nativeCap = Math.max(maxSteps, gatedMaxSteps);
            const nativeAgent = new ToolLoopAgent({
              ...nativeAttempt.callbacks,
              // forceNoThink below, so use the no-think model.
              model: leg.noThinkModel ?? leg.model,
              instructions: system,
              tools,
              // No `done` tool to force here, so the cap is every discovery step
              // plus one to emit. Max with the caller's value so a deliberately
              // taller loop isn't shrunk by a narrow descriptor.
              stopWhen: [isStepCount(nativeCap), ({ steps }: { steps: Array<{ toolResults?: Array<{ output?: unknown }> }> }) => exactRequestStop(steps)],
              temperature,
              maxOutputTokens,
              timeout: { toolMs: TOOL_TIMEOUT_MS },
              // Thinking off — the pick is structured extraction; djText's
              // free text still reasons.
              ...llmCallOptions(leg.cfg, { forceNoThink: true }),
              output: Output.object({ schema: schema! }),
              // The schema rides every step, so an open step 0 lets the model
              // answer before it has explored; that run is discarded below and
              // the pick repeats in done-tool mode. Force discovery first, then
              // leave later steps open to emit the object, the last one closed
              // to tools where the agent asks for it.
              prepareStep: async ({ stepNumber }: { stepNumber: number }) => {
                if (stepNumber === 0) return { toolChoice: nativeFirstStepToolChoice(leg.cfg) };
                if (lastStepChoice && stepNumber >= nativeCap - 1) return { toolChoice: lastStepChoice };
                return {};
              },
              // A run that ends on its step cap mid-exploration makes `output`
              // throw after every step was billed; nativeAttempt's callbacks
              // count each call as it ends and keep its trail.
            } as any);
            const nr = await runDeadlined(nativeDeadlineAt, kind, 'native run', nativeAgent, messages, undefined, abortSignal, firstAnswer);
            const nObj = nr.output;
            const nSteps = nr.steps?.length ?? 0;
            // Require a real discovery call: the cross-provider failure
            // signature is emitting the object without calling any tool, and
            // only tool calls populate the `seen` map the caller resolves ids
            // against.
            const explored = (nr.steps || []).some((s) => (s.toolCalls || []).length > 0);
            // Some answers need no discovery at all, and the caller says which:
            // the segment director's "stay silent" reads no data. Without this,
            // hosted mode (first step tool_choice auto) discarded every silent
            // tick and re-asked it twice more — ~11s and 13k tokens, every five
            // minutes, to decide to say nothing. Picks never opt in: their id
            // must come from a tool result.
            let settled = false;
            if (nObj && !explored && typeof settledWithoutTools === 'function') {
              try { settled = !!settledWithoutTools(nObj); } catch { settled = false; }
            }
            // A throwing validator counts as a miss, never as an agent failure.
            let accepted = true;
            if (nObj && (explored || settled) && typeof validate === 'function') {
              try { accepted = !!validate(nObj, extras); } catch { accepted = false; }
            }
            if (nObj && (explored || settled) && accepted) {
              const toolCalls = flattenToolCalls(nr);
              return {
                value: { object: nObj, steps: nSteps, toolCalls, extras },
                via: lastVia,
                sampling: samplingWithLocalKnobs(leg.cfg, { temperature }),
                usage: meter.usage(),
                contextPeakInput,
                perf: perfOf(nr),
                warnings: warningsOf(nr),
                extra: { system, messages, toolCalls, steps: nSteps, response: JSON.stringify(nObj, null, 2), ...telemetry },
              };
            }
            if (nativeExactOf()) console.log(`[${kind}] native run stopped on an exact named recording`);
            else console.log(`[${kind}] native output produced no usable answer (explored=${explored}, accepted=${accepted}; ${describeNativeMiss(null, nativeAttempt.trail().steps, nativeCap, !!lastStepChoice)}) — falling back to done-tool`);
          } catch (e) {
            // The native leg's own cap is not the pick's deadline: while shared
            // time remains, the done-tool path runs with what native finished.
            const nativeCapHit = (e as Error)?.name === 'AgentDeadlineError'
              && deadlineAt != null && nativeDeadlineAt != null && nativeDeadlineAt < deadlineAt
              && Date.now() < deadlineAt;
            if (!nativeCapHit && (isGenerationControlError(e) || isModelUnavailable(e))) throw e;
            // A leg that has not answered once is not sent the call again:
            // on a two-leg call, a hung native run ends this leg (the
            // primary's goes to the backup, the backup's to the caller's
            // degrade path). A single-leg or pinned call, and a backup that
            // takes the call alone, keep the rescue. The native cut is the
            // first-answer moment (the shares are equal), so it is marked as
            // that cut: it moves this call without marking the leg down.
            if (nativeCapHit && timedOutResendBarred()) throw markFirstAnswerCut(e);
            if (nativeExactOf()) console.log(`[${kind}] native run stopped on an exact named recording`);
            else console.log(`[${kind}] native output failed (${e?.message}; ${describeNativeMiss(e, nativeTrailOf ? nativeTrailOf().steps : [], Math.max(maxSteps, gatedMaxSteps), !!lastStepChoice)}) — falling back to done-tool`);
          }
        }

        // Past here the native pass is over, so the record names the path that
        // answers (or fails). Left at ':native', a pick the done-tool run rescued
        // read as a first-pass answer, and the stats hid how often native missed.
        lastVia = 'ai-sdk:agent';
        const nativeExact = nativeExactOf();
        if (nativeExact) {
          const object = exactRequestAnswer(nativeExact);
          const toolCalls = flattenToolCalls(nativeTrailOf!());
          return {
            value: { object, steps: nativeTrailOf!().steps.length, toolCalls, extras },
            via: 'ai-sdk:agent:exact',
            sampling: samplingWithLocalKnobs(leg.cfg, { temperature }),
            usage: meter.usage(),
            contextPeakInput,
            extra: { system, messages, toolCalls, steps: nativeTrailOf!().steps.length, response: JSON.stringify(object), ...telemetry },
          };
        }

        // Unified main agent: done-tool (Ollama-with-tools, or a native miss),
        // native-no-tools (agent-level Output.object), or free text (no schema).
        const useDoneTool = schema != null && (needsToolCallObject(leg.cfg) || toolCount > 0);
        const allTools = useDoneTool ? { ...tools, done: buildDoneTool(schema!) } : tools;
        // 'required' by default; 'auto' when the operator downgrades this leg for
        // a server whose forced-tool backend crashes (#570).
        const forcedChoice = forcedToolChoice(leg.cfg);

        const discoveryToolNames = tools ? Object.keys(tools) : [];
        const useGatedDiscovery = useDoneTool && discoveryToolNames.length > 0;
        const nativeTrail = nativeTrailOf ? nativeTrailOf() : { steps: [], messages: [] };
        // Only the discovery exchange: tool-call turns and their results. The
        // native run's own unusable answer stays out, as before.
        const nativeToolMessages = nativeToolExchange(nativeTrail.messages);
        const baseMessages = nativeToolMessages.length ? endOnUserTurn([...messages, ...nativeToolMessages]) : messages;
        // The carried rounds are discovery already spent, so they come off this
        // run's budget. Gating a model that has its candidates back into fresh
        // discovery-only steps is how a hosted Claude on tool_choice 'auto'
        // answered in text there and stopped without `done`, every time, so
        // each native miss paid for a wasted run before done-only recovery.
        // Spent in full, the run commits at step 0 with the carried results in
        // view, which is the shape recovery already succeeds with.
        const runDiscoveryBudget = remainingDiscoverySteps(discoverySteps, nativeToolMessages.length ? nativeTrail.steps : []);
        // The stable list replaces the pinning on a leg that asks for it; the
        // commit point is then judged on the answer (strategy/commit-gate.ts).
        const gate = useGatedDiscovery && declaresStableToolList(leg.cfg)
          ? createCommitGate(tools!, allTools!.done, runDiscoveryBudget, forcedChoice)
          : null;
        const prepareStep = gate
          ? gate.prepareStep
          : useGatedDiscovery ? gatedDiscoveryPrepareStep(discoveryToolNames, forcedChoice, runDiscoveryBudget) : undefined;
        // On a gated run the cap is DERIVED, not the caller's: exactly the
        // run's discovery budget + 1. Lower ends the loop before the forced
        // `done` step runs; higher hands the model extra `done` steps to
        // decline in. Ungated runs keep the caller's value. A stable-list run
        // adds room for its bounded early dones (commit-gate-policy.ts).
        const effectiveMaxSteps = gate ? gate.maxSteps : useGatedDiscovery ? runDiscoveryBudget + 1 : maxSteps;
        const mainAttempt = createAgentAttempt(meter);
        const agent = new ToolLoopAgent({
          ...mainAttempt.callbacks,
          // useDoneTool legs force tool calls → no-think model; the schema-only
          // and free-text legs keep the operator's reasoning choice.
          model: useDoneTool ? (leg.noThinkModel ?? leg.model) : leg.model,
          instructions: system,
          tools: gate ? gate.tools : allTools,
          ...(gate ? { toolOrder: gate.toolOrder } : {}),
          // A refused early `done` must not end the run, so the stable list
          // stops on the gate's own verdict, never on hasToolCall('done').
          // An exact named recording ends the loop either way.
          stopWhen: [isStepCount(effectiveMaxSteps), gate ? gate.stopWhen : hasToolCall('done'), ({ steps }: { steps: Array<{ toolResults?: Array<{ output?: unknown }> }> }) => exactRequestStop(steps)],
          temperature,
          maxOutputTokens,
          timeout: { toolMs: TOOL_TIMEOUT_MS },
          // Suppress thinking on providers that reject forced tools mid-reasoning.
          ...llmCallOptions(leg.cfg, { forceNoThink: useDoneTool }),
          ...(useDoneTool ? { toolChoice: forcedChoice } : {}),
          ...(prepareStep ? { prepareStep } : {}),
          // On the done-tool path the schema lives on `done`, so no agent output.
          ...(schema && !useDoneTool ? { output: Output.object({ schema }) } : {}),
        } as any);
        let result = await runDeadlined(deadlineAt, kind, 'agent run', agent, baseMessages, mainAttempt, abortSignal, firstAnswer);
        let steps = result.steps?.length ?? 0;
        // Only an accepted `done` is an answer. In ai@7 `staticToolCalls`
        // collects the calls of EVERY step, so on a stable-list run each early
        // `done` the gate refused is in there too, ahead of the accepted one,
        // and its made-up id was never checked against a tool result: the
        // filter is what keeps it out, keyed on the call id (Ollama gives each
        // call its own). Judged here rather than by rebuilding `result`: its
        // trail fields are getters a spread drops.
        const mainResult = result;
        const doneCallOf = (r: AgentGenerateResult) => (r.staticToolCalls || []).find((c) => c.toolName === 'done'
          && (!gate || r !== mainResult || gate.acceptedDone(c.toolCallId)));
        if (gate?.stoppedOnLateDiscovery()) console.log(`[${kind}] agent searched past its discovery budget — handing the trail to done-only recovery`);

        // The trail belongs to the MAIN run: `result` is reassigned by the
        // done-only recovery below, so reading it off the final result loses it
        // entirely. Capture here and top up from later attempts. The terminal
        // collapse renders this into its prompt, which is what stops a cornered
        // model from inventing an id.
        let discoveryTrail = [...flattenToolCalls(nativeTrail), ...flattenToolCalls(result)];
        const captureTrail = (r: AgentGenerateResult) => {
          const more = flattenToolCalls(r);
          if (more.length) discoveryTrail = [...discoveryTrail, ...more];
        };

        // Set only by the single-turn terminal collapse below.
        let terminalObject: unknown;
        let terminalPrompt: string | undefined;
        // Set only by a `done` the done-only recovery wrote as text.
        let recoveryAnswer: { value: unknown } | null = null;

        // A complete call to `name` the model wrote as TEXT in Gemma 4's own
        // syntax (#2575), schema-checked, or null when there is none.
        const leakedAnswer = (text: string, name: 'done' | 'emit'): { value: unknown } | null => {
          const leaked = leakedToolCallArgs(stripThinking(text), name);
          const answer = leaked === null ? undefined : schema!.safeParse(parseOrUndefined(leaked));
          return answer?.success ? { value: answer.data } : null;
        };

        // What the model said INSTEAD of calling `done`, one entry per declining
        // attempt. Surfaced on the eventual throw via err.text, which
        // failureDiagnostics turns into the /debug record's responseText and
        // failover.ts prints to the container log.
        const declinedAttempts: string[] = [];
        const noteIfDeclined = (label: string, r: AgentGenerateResult) => {
          if (!doneCallOf(r)
            && typeof r.text === 'string' && r.text.trim()) {
            declinedAttempts.push(`[${label}] ${r.text.trim()}`);
          }
        };
        noteIfDeclined('main', result);

        // Recovery for "agent did not call the done tool" (#140): re-run once
        // with prepareStep pinned to done-only. Carry the first run's tool-call
        // and tool-result messages forward — replaying the bare `messages`
        // strips the candidates it surfaced, leaving a cornered agent able only
        // to fabricate an id.
        const exact = exactRequestIn(discoveryTrail);
        if (useDoneTool && !exact && !doneCallOf(result)) {
          console.log(`[${kind}] agent stopped without calling done — retrying with done-only`);
          recordAgentRetry();
          lastVia = 'ai-sdk:agent:recovery';
          // The whole run's trail, never `response.messages` (final step only).
          const priorMessages = result.responseMessages || result.response?.messages || [];
          // Never end on the model's own turn: a run that stopped with plain
          // text leaves an assistant message last, and current Claude models
          // reject that as prefill (see endOnUserTurn).
          const recoveryMessages = endOnUserTurn(priorMessages.length ? [...baseMessages, ...priorMessages] : baseMessages);
          const recoveryAttempt = createAgentAttempt(meter);
          result = await runDeadlined(deadlineAt, kind, 'agent recovery',
            buildRecoveryAgent(leg, system, allTools, temperature, maxOutputTokens, forcedChoice, recoveryAttempt), recoveryMessages, recoveryAttempt, abortSignal, firstAnswer);
          steps = result.steps?.length ?? 0;
          captureTrail(result);
          noteIfDeclined('recovery', result);

          // The recovery run offers only `done`, so a `done` it wrote as text
          // is its answer, as a real call there would be. Read it now: the
          // collapse below would spend another call on a question already
          // answered, and on a slow rig run into the deadline and throw the
          // answer away.
          recoveryAnswer = doneCallOf(result) ? null : leakedAnswer(String(result.text || ''), 'done');
          if (recoveryAnswer) lastVia = 'ai-sdk:agent:recovery:text';

          // Last resort — collapse the loop into ONE single-turn forced-tool
          // call (#1157). The models that land here decline a terminal `done`
          // whatever tool_choice says, yet call a forced tool reliably from a
          // single user prompt, so the fix is conversation SHAPE. Do not add a
          // fourth leg: every attempt draws on the same shared deadline, so it
          // would never be reached on the slow rigs that need this most.
          if (!doneCallOf(result) && !recoveryAnswer) {
            console.log(`[${kind}] recovery also stopped without calling done — collapsing to a single-turn terminal call`);
            recordAgentRetry();
            lastVia = 'ai-sdk:agent:terminal';
            const prompt = renderTerminalPrompt(messages, discoveryTrail);
            try {
              const t = await runDeadlinedCall(deadlineAt, kind, 'agent terminal collapse',
                (signal) => objectViaToolCall(leg, {
                  system, prompt, schema, temperature, maxOutputTokens, signal, meter,
                }), abortSignal, firstAnswer);
              terminalObject = t.object;
              terminalPrompt = prompt;
              // A real model call the record should count.
              steps += 1;
            } catch (e) {
              if (isGenerationControlError(e) || isModelUnavailable(e)) throw e;
              // Text salvage below still gets a shot, then the caller's pool
              // fallback, so log and carry on rather than throwing past both.
              const why = (e as Error)?.message || String(e);
              // The forced `emit` itself, written as text (Gemma 4, #2575).
              const leakedEmit = leakedAnswer(String((e as { text?: unknown })?.text || ''), 'emit');
              if (leakedEmit) {
                terminalObject = leakedEmit.value;
                terminalPrompt = prompt;
                lastVia = `${lastVia}:text`;
                steps += 1;
              } else {
                console.log(`[${kind}] terminal collapse failed (${why}) — falling through to text salvage`);
                declinedAttempts.push(`[terminal] ${why}`);
              }
            }
          }
        }

        // A `done` in the step that returned the mark is still the model's
        // answer: a chat reply stands, and so do lines it wrote for the track.
        // The caller judges it against the mark (runRequestViaAgent).
        let object;
        if (exact && !(useDoneTool && doneCallOf(result))) {
          object = exactRequestAnswer(exact);
          lastVia = `${lastVia}:exact`;
        } else if (useDoneTool) {
          // staticToolCalls carries every step's valid tool calls, executed or
          // not (the pinned gate's `done` has no execute); doneCallOf takes the
          // first `done` among them, and on a stable-list main run only the one
          // the gate accepted.
          const doneCall = doneCallOf(result);
          if (doneCall) {
            object = doneCall.input;
          } else if (recoveryAnswer) {
            // Schema-checked where it was read, after the recovery run.
            object = recoveryAnswer.value;
          } else if (terminalObject !== undefined) {
            // objectViaToolCall already Zod-parsed it, so it lands here
            // schema-valid, same as a done call.
            object = terminalObject;
          } else {
            // Salvage: some models end the forced loop emitting the answer as
            // text/JSON instead of a `done` call, or the call itself as text
            // in the model's own syntax (Gemma 4, #2575). Parse and
            // Zod-validate before giving up; only throw when neither is usable.
            try {
              const reply = stripThinking(result.text || '');
              object = schema!.parse(JSON.parse(leakedToolCallArgs(reply, 'done') ?? extractJson(reply)));
              lastVia = `${lastVia}:text`;
            } catch {
              const err = new Error('agent did not call the done tool before stopping') as AgentFailureError;
              err.text = declinedAttempts.length ? declinedAttempts.join('\n\n') : (result.text || '');
              err.finishReason = result.finishReason;
              // Spend across every leg is attached by the catch below.
              err.steps = result.steps;
              throw err;
            }
          }
        } else if (schema) {
          object = result.output;
        } else {
          object = stripThinking(result.text);
        }

        // Carried from the main run rather than re-read off `result`.
        const toolCalls = discoveryTrail;
        return {
          value: { object, steps, toolCalls, extras },
          via: lastVia,
          sampling: samplingWithLocalKnobs(leg.cfg, { temperature }),
          usage: meter.usage(),
          contextPeakInput,
          perf: perfOf(result),
          warnings: warningsOf(result),
          // Full and untruncated. When the collapse answered, the flattened
          // prompt it saw rides along beside the original messages.
          extra: {
            system, messages, toolCalls, steps,
            ...(terminalPrompt ? { terminalPrompt } : {}),
            response: schema ? JSON.stringify(object, null, 2) : String(object ?? ''),
            ...telemetry,
          },
        };
      } catch (err) {
        // Attribute to the path actually attempted; withFailover writes the
        // record and decides whether this failure tries the backup. The spend
        // rides on the error whatever threw — a deadline, a provider error in
        // a later leg, or the salvage miss — so the record still counts it.
        (err as { __via?: string }).__via = lastVia;
        meter.attachTo(err);
        throw err;
      }
    },
    undefined,
    undefined,
    timeLeftMs,
  );
}

function parseOrUndefined(json: string): unknown {
  try { return JSON.parse(json); } catch { return undefined; }
}

// A leg's budget: `timeoutMs` (falsy: no deadline), capped by the caller's
// time left when it passes one. Exported for tests.
export function legBudgetMs(timeoutMs: number | undefined, timeLeftMs?: () => number): number | undefined {
  const own = timeoutMs || undefined;
  if (!timeLeftMs) return own;
  const left = Math.max(0, timeLeftMs());
  return own === undefined ? left : Math.min(own, left);
}
