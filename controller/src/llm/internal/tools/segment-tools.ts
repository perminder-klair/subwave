// Wrap each loaded skill tool as toolFn(ctx, state, services, config, input).
// All skills run with a hard timeout and error recovery; failed tools return no data.
// Built-ins and custom skills use the same state/skills loader path.
//
// Every tool gets settings.spokenContext(ctx), never the raw context: a
// tool.mjs is self-contained and seeded into state/skills once, so the weather
// tool a station booted with keeps returning `location: ctx.weather.location`.
// Withholding the place here (#2099) reaches that copy, an edited one and a
// custom skill alike, without replacing an operator-owned file.

import { rememberLookAheadSource } from '../../../skills/look-ahead.js';
import { tool } from 'ai';
import { z } from 'zod';
import { buildStationServices } from './station-services.js';
import { spokenContext } from '../../../settings.js';
import { repairLegacySkillData } from '../../../skills/abstain-policy.js';
import { servicesForSkill } from '../../../skills/song-lookup.js';
import { fullDateText, skillWantsFullDate, stationYear, withPublishedAgo, withYearsAgo } from '../../../broadcast/date-policy.js';

// `onResult(kind, data)` reports what each tool handed back, including the
// `{ error }` degradation. Every agent path needs it because the AGENT calls
// the tool, not the caller: without it, "did this skill actually get anything
// to write from" could only be asserted in the prompt, and a model that speaks
// anyway would face no check (#1412, #2757; skills/abstain-policy.ts
// groundingWatch).
export function buildSegmentTools(
  ctx: any,
  state: any,
  caps: any[],
  { onResult, speakerPersonaId }: { onResult?: (kind: string, data: any) => void; speakerPersonaId?: string | null } = {},
) {
  const toolCtx = spokenContext(ctx);
  const tools: any = {};

  for (const cap of caps as any[]) {
    if (typeof cap.toolFn !== 'function' || !cap.toolName) continue;
    const services = servicesForSkill(cap.kind, buildStationServices({ speakerPersonaId, notebookSnapshot: cap.notebookSnapshot }));
    // A skill's optional `inputs` export ({ name: description }) becomes
    // agent-steerable string parameters — nullable (required-but-null, the
    // same convention as the segment schema's sfx field, which small models
    // handle better than optional keys), so a model that passes null still
    // gets the skill's own default behaviour. No `inputs` → the historical
    // zero-arg tool.
    const shape: Record<string, any> = {};
    for (const [name, desc] of Object.entries(cap.toolInputs || {})) {
      shape[name] = z.string().nullable().describe(String(desc));
    }
    tools[cap.toolName] = tool({
      description: cap.toolDesc,
      inputSchema: z.object(shape),
      execute: async (input: any) => {
        let data: any;
        try {
          const p = Promise.resolve(cap.toolFn(toolCtx, state, services, cap.config, input || {}));
          data = await withTimeout(p, 8000);
        } catch (err: any) {
          data = { error: err?.message || String(err) };
        }
        // Reported inside execute, after the catch, so the observer sees the
        // degraded shape too — a tool that threw is exactly the case the
        // grounding check exists for. A throwing observer must not turn a
        // usable tool result into a tool error.
        data = repairLegacySkillData(cap, data, input || {});
        data = withSkillDate(cap, ctx, data);
        rememberLookAheadSource(ctx, cap.kind, data);
        try { onResult?.(cap.kind, data); } catch { /* observation is never fatal */ }
        return data;
      },
    });
  }

  return tools;
}

// The date for a skill whose subject it is (broadcast/date-policy.ts). The
// director's situation names only the weekday, since it offers every eligible
// skill at once and anything it writes would otherwise be handed the date; so
// the date rides on the date-subject skill's own result, and reaches the
// model only when that skill's tool is called. `today` names the year, and
// each dated item gains `yearsAgo` (withYearsAgo): an "on this day" item from
// 2025 read against a model's own training year was a fact "from the future"
// to it, and the segment stood down (#2503). Both tool paths apply it (the
// agent's tool call above, fetchSegmentData below). A result that is not a
// plain object, or an error, is left as it is; a `today` the tool wrote
// itself is kept.
//
// Every other skill gets no `today` and no year, but its dated items (a feed's
// `published` day) gain a relative `publishedAgo` from the station's day
// (withPublishedAgo, #2513), so a news item from yesterday never reads as
// "from the future" against a guessed year either.
export function withSkillDate(cap: any, ctx: any, data: any): any {
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.error) return data;
  const dated = withPublishedAgo(data, ctx?.date?.iso);
  if (!skillWantsFullDate(cap)) return dated;
  const today = 'today' in dated ? null : fullDateText(ctx?.date);
  return withYearsAgo(cap, today ? { ...dated, today } : dated, stationYear(ctx?.date));
}

// Direct-call variant for the non-agentic segment path (pool mode, where the
// operator's model isn't trusted with tool loops): code invokes the chosen
// capability's data tool itself and inlines the result into a single
// structured-output prompt. Same timeout and same error-shape degradation as
// the agent-facing wrapper above, so a slow or throwing skill yields
// `{ error }` rather than hanging the tick. Inputs are the skill's own
// defaults ({} — the agent-steerable `inputs` params are a tool-loop nicety).
export async function fetchSegmentData(cap: any, ctx: any, state: any, { speakerPersonaId = null }: { speakerPersonaId?: string | null } = {}): Promise<any> {
  if (typeof cap?.toolFn !== 'function') return null;
  const services = servicesForSkill(cap.kind, buildStationServices({ speakerPersonaId, notebookSnapshot: cap.notebookSnapshot }));
  try {
    const p = Promise.resolve(cap.toolFn(spokenContext(ctx), state, services, cap.config, {}));
    const data = withSkillDate(cap, ctx, repairLegacySkillData(cap, await withTimeout(p, 8000)));
    rememberLookAheadSource(ctx, cap.kind, data);
    return data;
  } catch (err: any) {
    return { error: err?.message || String(err) };
  }
}

// The fetched tool data, rendered into the prompt. Compact but readable;
// capped so a fat feed can't crowd the system prompt out of a small context.
//
// Lives beside fetchSegmentData rather than in skills/_agent.ts because both
// code-driven (pool-mode) callers need it — the segment director and the
// co-hosted discussion path — and skills/cohosted.ts cannot import _agent.js
// without closing an eval-time cycle. _agent.ts re-exports it, so llm-bench
// and every other importer keep their existing path.
export function dataBlock(data: unknown) {
  if (data == null) return '';
  let body: string;
  try { body = JSON.stringify(data, null, 1); } catch { body = String(data); }
  if (body.length > 6000) body = body.slice(0, 6000) + '\n…(truncated)';
  return `\n\nSource data for this segment (write only from this and the current moment — do not invent facts):\n${body}`;
}

// Resolve `p`, or reject after `ms` — keeps any skill's tool.mjs from stalling
// the segment tick indefinitely.
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((res, rej) => {
    const t = setTimeout(() => rej(new Error(`tool timed out after ${ms}ms`)), ms);
    p.then(v => { clearTimeout(t); res(v); }, e => { clearTimeout(t); rej(e); });
  });
}
