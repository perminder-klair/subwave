// The short frames the last few lines of ONE kind opened on (station IDs, the
// hourly time check), for that kind's own prompt.
//
// The general openers list (queue.getRecentOpeners: the first five words of the
// last six distinct voice lines of every kind) cannot stop an ident repeating
// itself. Idents come every ~20 minutes with links between them, so by the next
// one the previous ident has been pushed out of the six, and a five-word opener
// never matches a repeated two- or three-word frame. On a Greek station 9 of 48
// idents in a day opened on the station's own name and 5 more on one phrase.
//
// So a kind's prompt also gets six distinct openings (frames) of that kind,
// the first three words of its newest lines, however much other speech aired
// in between: a line repeating a frame already listed adds nothing, and the
// search reaches further back. The source and the rules are the general
// list's: the session's prompt memory (session.promptMemory(), so a verbatim
// line is already withheld), the leading quotes trimmed, and a leading
// delivery cue too (`[warmly]`), which a cue-rendering voice keeps in the
// aired text and would otherwise take one of the three words. Frames are compared with case, accents and
// punctuation folded («μια»/«μία» are one), and a guest's line counts by its
// words rather than its attribution label (PromptMemoryEntry.line).
//
// The queue registers where the frames come from (setKindOpenersSource); the
// prompt builders read them through kindOpenersFor() and never import the
// queue. Before a queue exists (a test that loads a writer alone) there are no
// frames, and a prompt without frames is byte-identical to before.

import type { PromptMemoryEntry } from './prompt-memory.js';

export const KIND_OPENER_WORDS = 3;
export const KIND_OPENER_LINES = 6;

// The first `words` words of an aired line, as the openers lists quote them,
// past any leading quotes and bracketed delivery cues.
export function openerFrame(message: string | null | undefined, words: number): string {
  const msg = (message || '').replace(/^(?:["'\s]+|\[[^\]\n]*\])+/, '').replace(/\s+/g, ' ').trim();
  return msg ? msg.split(/\s+/).slice(0, words).join(' ') : '';
}

// Case, accents and punctuation off: two frames with the same words are one.
export function frameKey(frame: string): string {
  return frame.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim();
}

// Up to `n` distinct openings (frames) of `kind` in `entries`, newest first
// (as promptMemory() returns them). A repeated frame is listed once and does
// not count toward `n`.
export function recentKindFrames(
  entries: readonly PromptMemoryEntry[],
  kind: string,
  { n = KIND_OPENER_LINES, words = KIND_OPENER_WORDS }: { n?: number; words?: number } = {},
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of entries) {
    if (entry?.kind !== kind) continue;
    if (entry.standIn) continue;  // no words aired to open with (prompt-memory.ts)
    const frame = openerFrame(entry.line ?? entry.message, words);
    const key = frameKey(frame);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(frame);
    if (out.length >= n) break;
  }
  return out;
}

let source: ((kind: string) => readonly string[]) | null = null;

export function setKindOpenersSource(fn: ((kind: string) => readonly string[]) | null): void {
  source = fn;
}

// The recent frames of `kind` (non-empty, at most KIND_OPENER_LINES), or []
// when no queue registered a source or it could not be read: a prompt never
// fails for want of them.
export function kindOpenersFor(kind: string): string[] {
  if (!source) return [];
  try {
    return (source(kind) ?? [])
      .filter((o): o is string => typeof o === 'string' && o.trim() !== '')
      .map((o) => o.trim())
      .slice(0, KIND_OPENER_LINES);
  } catch {
    return [];
  }
}
