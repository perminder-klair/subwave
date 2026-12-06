// What a free-text writer was handed for a line it returned, so the speech
// gate judges that line against the same names the writer did.
//
// llm djText (`speaker`) judges its reply against its whole system prompt and
// prompt (util/script-leak-policy.ts): a name the model was handed in another
// script (an operator's styled /dj/say instruction, a programme plan's
// subject, a requester's words) is the line's own, not a leak. queue.speakable
// is the gate every spoken line passes later, and it only knows the station's
// own names (Queue.spokenNames) plus what its caller supplies. Without this, a
// line the writer accepted was dropped at the gate with no retry, so the two
// halves of one rule disagreed. djText remembers the texts here under the line
// it returns; announce() and push() look the line up by its exact words.
//
// Bounded: a line airs within minutes of being written, so the last few dozen
// are enough. A line looked up after a restart, or after enough newer lines,
// finds nothing and is judged on the station's names alone, the same as a
// line no writer remembered (an agent's segment passes its own `names`).

const MAX_LINES = 64;
const sources = new Map<string, readonly string[]>();

function key(line: unknown): string {
  return String(line ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
}

/** Remember the texts a writer was handed for `line`, its exact reply. */
export function rememberWriterSources(line: unknown, texts: readonly unknown[]): void {
  const k = key(line);
  if (!k) return;
  const kept = texts.filter((t): t is string => typeof t === 'string' && t.length > 0);
  if (!kept.length) return;
  sources.delete(k);
  sources.set(k, kept);
  while (sources.size > MAX_LINES) sources.delete(sources.keys().next().value as string);
}

/** The texts a writer was handed for `line`, or [] when none remembers it. */
export function writerSources(line: unknown): readonly string[] {
  return sources.get(key(line)) ?? [];
}
