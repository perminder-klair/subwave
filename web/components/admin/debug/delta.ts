import type { DebugData } from './types';

/** What this page already holds, for GET /debug's `have`: `section.tag,…`. */
export function heldSections(held: DebugData | undefined): string {
  return Object.entries(held?.tags ?? {}).map(([name, tag]) => `${name}.${tag}`).join(',');
}

/** The answer with the sections it left out put back, each the same object as
 *  before so a card whose section didn't change doesn't re-render. An answer
 *  without tags is a whole snapshot (an older controller), and stands alone. */
export function mergeDebug(held: DebugData | undefined, answer: DebugData): DebugData {
  if (!answer.tags) return answer;
  const merged: Record<string, unknown> = {};
  const tags: Record<string, string> = {};
  for (const [name, tag] of Object.entries(answer.tags)) {
    const from = name in answer ? answer : held && name in held ? held : null;
    // In neither: leave its tag out, so the next poll asks for it.
    if (!from) continue;
    merged[name] = (from as Record<string, unknown>)[name];
    tags[name] = tag;
  }
  return { ...merged, tags };
}
