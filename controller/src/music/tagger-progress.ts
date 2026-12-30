// Structured progress channel from the tagger/analyzer children: one sentinel
// line per update on stdout, parsed by broadcast/tagger.ts into `tagger.progress`.
// Dependency-free so both the CLI scripts and the server can import it.
export const PROGRESS_PREFIX = '[progress] ';

export type TaggerPhase =
  | 'walk'
  | 'enrich'
  | 'embed'
  | 'seed'
  | 'propagate'
  | 'learn'
  | 'analyze'
  | 'done';

export interface TaggerProgress {
  phase: TaggerPhase;
  // Authored here so the UI needs no phase->label map.
  label: string;
  done?: number;
  // Absent total = indeterminate (the Navidrome walk reports no count up front).
  total?: number;
  // Active-learning round (phase 'learn' only).
  round?: number;
  // Cumulative failures within the current phase.
  errors?: number;
  // Tagged counts by the model that answered: one per leg in dual-LLM mode,
  // and the backup beside the primary when a one-worker run failed over (#2929).
  llm?: { legs: Record<string, number> };
  // Cumulative wall-clock per phase in ms. Attached to the terminal 'done' event
  // only; absent on in-flight events.
  timings?: Record<string, number>;
  updatedAt: string;
}

export function reportProgress(p: Omit<TaggerProgress, 'updatedAt'>): void {
  console.log(PROGRESS_PREFIX + JSON.stringify({ ...p, updatedAt: new Date().toISOString() }));
}

// Second sentinel channel: discrete typed status events, so the panel renders by
// kind instead of regex-scraping log lines (a song title containing "failed" used
// to read as a failure).
export const EVENT_PREFIX = '[event] ';

export type TaggerEventKind = 'info' | 'success' | 'warning' | 'error';

export interface TaggerEvent {
  kind: TaggerEventKind;
  // Operator-facing sentence, composed at the call site.
  text: string;
  at: string;
  // The run held something back for the operator (a mass removal, a mass
  // replaced-file clear). Kept once the run ends (broadcast/tagger.ts `holds`),
  // because such a run still exits 0 and nothing else would say so.
  hold?: boolean;
  // A replaced-file hold's candidates by signal (#2549), so a client can
  // recommend an answer without parsing `text` (broadcast/tagger.ts `replacedHold`).
  replaced?: { bySize: number; byChangeTime: number };
}

export function reportEvent(e: Omit<TaggerEvent, 'at'>): void {
  console.log(EVENT_PREFIX + JSON.stringify({ ...e, at: new Date().toISOString() }));
}

// Adoption is phase 0 of a potentially long run. Tell the controller as soon
// as the recovery map is durable so track blocks/likes/pins follow the new IDs.
// The exit and boot hooks also replay it if this notification is lost.
export const ROTATION_PREFIX = '[rotation] ';

export interface TaggerRotation {
  adopted: number;
  at: string;
}

export function reportRotation(r: Omit<TaggerRotation, 'at'>): void {
  console.log(ROTATION_PREFIX + JSON.stringify({ ...r, at: new Date().toISOString() }));
}

// The first walk after a music-source switch found track blocks it could not
// place on the new library (music/source-switch.ts strandedTrackBlocks). The
// controller puts them in the booth log, where an operator will see them.
export const SWITCH_BLOCKS_PREFIX = '[switch-blocks] ';

export interface SwitchBlocksReport {
  count: number;
  /** The first few, for the log line. */
  tracks: Array<{ name: string | null; artist: string | null }>;
}

export function reportSwitchBlocks(r: SwitchBlocksReport): void {
  console.log(SWITCH_BLOCKS_PREFIX + JSON.stringify(r));
}

// A nonempty authoritative walk has finished adoption AND pruning. Consumers
// may now rebuild without waiting for enrichment/tagging/analysis to finish.
// Separate from [rotation], which can arrive before pruning and is only a
// notification that the journal is durable.
export const CATALOGUE_PREFIX = '[catalogue] ';

export function reportCatalogueReady(walked: number): void {
  console.log(CATALOGUE_PREFIX + JSON.stringify({ walked }));
}

// Bind an event logger to a module's console tag ('tag' / 'analyze'). Each call
// emits BOTH the terse `[tag] …` line (docker logs stay greppable) AND the event
// sentinel, so call sites stay one line. Both go to stdout back-to-back so the
// capture side can drop the plain echo and keep only the structured entry.
export function makeEventLogger(prefix: string) {
  return (kind: TaggerEventKind, text: string, opts: Pick<TaggerEvent, 'hold' | 'replaced'> = {}): void => {
    // Collapse newlines: a multi-line echo defeats the controller's de-dup.
    const line = text.replace(/\s*\n\s*/g, ' ');
    console.log(`[${prefix}] ${line}`);
    reportEvent({ kind, text: line, ...opts });
  };
}

// A run-log line (music/run-log-format.ts) carries its own mark or its own
// indentation, so the log box and the log file put no kind in front of it.
// MIRROR: web/lib/runLogLine.ts `carriesOwnMark`.
const OWN_MARK_RE = /^(?:\s|━━|[▶▷✔⚠✖…■])/;
export function carriesOwnMark(text: string): boolean {
  return OWN_MARK_RE.test(text);
}

// The words of a run-log line, for a reader with a mark or a heading of its own
// (a hold in the panel, the last run's error).
export function withoutMark(text: string): string {
  return text.replace(/^\s*(?:━━|[▶▷✔⚠✖…■])\s*/, '');
}

// Slowest-first, zero-duration phases dropped: the 'done' event's `timings`.
export function sortedPhaseTimings(timings: Record<string, number>): Array<[string, number]> {
  return Object.entries(timings)
    .filter(([, ms]) => ms > 0)
    .sort((a, b) => b[1] - a[1]);
}
