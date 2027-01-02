// djChat — a streamed answer to a person, with tools (DJ Doc's chat, #2792).
//
// The other primitives produce something for the air: one value, all or
// nothing. This one is read as it is written, so it differs in three ways.
//
// 1. It runs one model step at a time, never the SDK's own loop. A step can be
//    cut when the station needs the model (core/on-air-priority.ts) and written
//    again from the finished steps before it, without repeating a tool.
// 2. It can take back what it has shown. A step that is cut or retried, and a
//    call that moves to the backup leg, start their text again: `onReset(step)`
//    says everything from that step on is void.
// 3. It has no deadline of its own. The caller's signal ends it, and the
//    provider request timeout applies to each step (generation.ts).
//
// Tools may run twice: a failover starts the whole call again. A tool that
// changes anything must recognise the second run itself.
//
// The last step is asked without tools, with the findings as text
// (renderTerminalPrompt), because a history of tool calls sent with no tool list
// is refused by some providers. The same call rescues a model that ends its turn
// with nothing written.

import { isStepCount, streamText } from 'ai';
import type { ModelMessage, ToolSet } from 'ai';
import { withFailover } from '../core/failover.js';
import { withTransientRetry } from '../core/retry.js';
import { throwIfCancelled } from '../core/generation.js';
import { MAX_YIELDS, OnAirBusyError, waitForClearAir, yieldToAir } from '../core/on-air-priority.js';
import { createUsageMeter, failureDiagnostics, flattenToolCalls, renderTerminalPrompt, stripThinking, usageOf, warningsOf } from '../core/pure.js';
import type { StepLike, ToolCallSummary } from '../core/pure.js';
import { llmCallOptions, samplingWithLocalKnobs, sharesOneServer } from '../provider/capabilities.js';
import type { Leg } from '../provider/legs.js';
import { resolveMaxOutputTokens } from '../../../settings.js';

const MAX_TOKENS_CHAT = 4000;

export interface ChatEvents {
  /** The whole visible text of a step so far, never a fragment. */
  onText?: (step: number, text: string) => void;
  /** Everything shown from this step on is void. */
  onReset?: (step: number) => void;
  /** A step is being asked for, before anything of it arrives. */
  onStep?: (step: number) => void;
  /** Waiting for the DJ's own calls (true), or answering again (false). */
  onWaiting?: (waiting: boolean) => void;
}

export interface DjChatOptions {
  system: string;
  messages: ModelMessage[];
  tools: ToolSet;
  /** Model calls in one answer, the last one without tools. */
  maxSteps: number;
  kind: string;
  signal?: AbortSignal;
  temperature?: number;
  events?: ChatEvents;
}

// What may be shown of a step still being written: no reasoning, and nothing
// that could turn out to be the start of a tag.
export function visibleText(raw: string): string {
  return stripThinking(raw).replace(/<[|/]?[a-z|]{0,9}$/i, '').trimEnd();
}

interface StepOutcome {
  text: string;
  finishReason: unknown;
  step: StepLike & { response?: { messages?: ModelMessage[] } };
  warnings?: string[];
}

export async function djChat({
  system,
  messages,
  tools,
  maxSteps,
  kind,
  signal,
  temperature = 0.4,
  events = {},
}: DjChatOptions): Promise<{ text: string; steps: number; toolCalls: ToolCallSummary[] }> {
  let shown = false;
  return withFailover(
    kind,
    (err) => ({ system, messages, ...failureDiagnostics(err) }),
    async (leg: Leg) => {
      // A second leg starts the answer again.
      if (shown) events.onReset?.(0);
      shown = true;
      const target = sharesOneServer(leg.cfg) ? leg.targetId : undefined;
      const meter = createUsageMeter();
      let contextPeakInput = 0;
      let yields = 0;
      const warnings: string[] = [];

      async function streamStep(index: number, stepMessages: ModelMessage[], withTools: boolean): Promise<StepOutcome> {
        for (;;) {
          let waited = false;
          if (target) {
            await waitForClearAir(target, signal, () => { waited = true; events.onWaiting?.(true); });
            if (waited) events.onWaiting?.(false);
          }
          const air = target ? yieldToAir(target) : null;
          const signals = [signal, air?.signal].filter((s): s is AbortSignal => !!s);
          let wrote = false;
          try {
            return await withTransientRetry(kind, async () => {
              if (wrote) events.onReset?.(index);
              events.onStep?.(index);
              const result = streamText({
                model: leg.model,
                instructions: system,
                messages: stepMessages,
                ...(withTools ? { tools } : {}),
                stopWhen: isStepCount(1),
                temperature,
                maxOutputTokens: resolveMaxOutputTokens(MAX_TOKENS_CHAT),
                ...llmCallOptions(leg.cfg),
                ...(signals.length ? { abortSignal: AbortSignal.any(signals) } : {}),
                onLanguageModelCallEnd: (event: { usage?: unknown }) => {
                  contextPeakInput = Math.max(contextPeakInput, usageOf({ usage: event.usage } as never).input);
                  meter.onLanguageModelCallEnd(event as never);
                },
                // Read off the stream below; the default also prints it.
                onError: () => {},
              } as never);
              let raw = '';
              for await (const part of result.fullStream) {
                if (part.type === 'text-delta') {
                  wrote = true;
                  raw += part.text;
                  events.onText?.(index, visibleText(raw));
                } else if (part.type === 'tool-call') {
                  // The model has said what it wants, and the tool is running.
                  wrote = true;
                  air?.release();
                } else if (part.type === 'error') {
                  throw part.error;
                } else if (part.type === 'abort') {
                  throwIfCancelled(signal);
                  throw new OnAirBusyError();
                }
              }
              const steps = await result.steps;
              const step = steps[steps.length - 1];
              const text = stripThinking(raw);
              if (raw) events.onText?.(index, text);
              return { text, finishReason: step?.finishReason, step: step as never, warnings: warningsOf({ steps } as never) };
            }, signal);
          } catch (err) {
            throwIfCancelled(signal);
            if (!air?.yielded()) throw err;
            if (wrote) events.onReset?.(index);
            if (++yields > MAX_YIELDS) throw new OnAirBusyError();
          } finally {
            air?.release();
          }
        }
      }

      const trail: ModelMessage[] = [];
      const steps: StepLike[] = [];
      let via = 'ai-sdk:chat';
      try {
        let text = '';
        for (let i = 0; i < maxSteps - 1; i += 1) {
          const out = await streamStep(i, [...messages, ...trail], true);
          steps.push(out.step);
          if (out.warnings) warnings.push(...out.warnings);
          text = out.text;
          if (!(out.step?.toolCalls || []).length) break;
          trail.push(...(out.step.response?.messages ?? []));
          text = '';
        }
        const toolCalls = flattenToolCalls({ steps });
        if (!text) {
          via = 'ai-sdk:chat:final';
          const out = await streamStep(steps.length, [{ role: 'user', content: renderTerminalPrompt(messages as never, toolCalls) }], false);
          steps.push(out.step);
          text = out.text;
        }
        return {
          value: { text, steps: steps.length, toolCalls },
          via,
          sampling: samplingWithLocalKnobs(leg.cfg, { temperature }),
          usage: meter.usage(),
          contextPeakInput,
          warnings: warnings.length ? [...new Set(warnings)] : undefined,
          extra: { system, messages, toolCalls, steps: steps.length, response: text },
        };
      } catch (err) {
        meter.attachTo(err);
        if (err && typeof err === 'object') {
          try { (err as { __via?: string }).__via ??= via; } catch { /* a frozen error keeps its own */ }
        }
        throw err;
      }
    },
    undefined,
    signal,
  );
}
