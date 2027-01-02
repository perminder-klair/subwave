// Which tools a chat turn offers, and how far it may go. Pure.
//
// A capable model gets them all. A small one, a code model, or one with a short
// context window picks badly from a long list and runs out of room reading the
// definitions, so it gets the few that fit the question: the two that answer
// most of them, then whatever the operator's words and the page they are on
// point to.

import { classifyModel } from '../util.js';
import { contextWindowTooSmall } from '../agent-fit.js';

/** At or above this many billions of parameters a local model gets every tool. */
const FULL_TOOLS_MIN_SIZE_B = 20;
export const COMPACT_TOOLS = 5;

export interface ToolHint {
  name: string;
  /** Always offered. */
  core?: boolean;
  /** A tool this one is no use without, offered with it. */
  needs?: string;
  /** Matched as word starts, lower case. */
  words: readonly string[];
  /** Admin paths, without `/admin/`. */
  pages: readonly string[];
}

export interface ChatPlan {
  compact: boolean;
  tools: string[];
  /** Model calls in one answer (llm/sdk djChat). */
  maxSteps: number;
  /** Characters of one tool result the model is given. */
  resultChars: number;
  /** Characters of the conversation so far it is given. */
  historyChars: number;
}

export function isCompactModel(label: string, provider: unknown, numCtx: unknown): boolean {
  if (contextWindowTooSmall(provider, numCtx) !== null) return true;
  const cls = classifyModel(label);
  return cls.code || (cls.sizeB !== null && cls.sizeB < FULL_TOOLS_MIN_SIZE_B);
}

export function planChat({ compact, hints, question, page }: {
  compact: boolean;
  hints: readonly ToolHint[];
  question: string;
  page?: string;
}): ChatPlan {
  if (!compact) {
    return { compact, tools: hints.map((h) => h.name), maxSteps: 8, resultChars: 9_000, historyChars: 24_000 };
  }
  const words = question.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const here = (page ?? '').replace(/^\/admin\/?/, '');
  const ranked = hints
    .map((h, order) => ({
      name: h.name,
      needs: h.needs,
      order,
      score: (h.core ? 100 : 0)
        + 10 * h.words.filter((w) => words.some((q) => q.startsWith(w))).length
        + (here && h.pages.some((p) => here === p || here.startsWith(`${p}/`)) ? 5 : 0),
    }))
    .sort((a, b) => b.score - a.score || a.order - b.order);
  const tools: string[] = [];
  for (const h of ranked) {
    const wanted = [h.needs, h.name].filter((n): n is string => !!n && !tools.includes(n));
    if (tools.length + wanted.length <= COMPACT_TOOLS) tools.push(...wanted);
  }
  return {
    compact,
    tools,
    maxSteps: 4,
    resultChars: 2_500,
    historyChars: 5_000,
  };
}
