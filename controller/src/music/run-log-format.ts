// The run log's wording: the one place a tagging run's lines are worded and
// shaped (docs/internals/music.md → "The run log"). `npm run tag` and the admin's
// Start tagging, Re-scan and Reconcile, which spawn it, report through
// music/run-log.ts, which takes its lines from here, so every step reads the
// same way:
//
//   ▶ [3/9] Build similarity vectors with bge-m3
//       Runs on : embeddings bge-m3 at embed.local:8090
//       Scope   : 29 tracks without an up-to-date similarity vector, out of 74,725 in the library
//     … 25/29 done
//   ✔ [3/9] Build similarity vectors with bge-m3 — 29 vectors built · 37 s
//
// Plain English, no internal names: a step is named by what it produces, a
// machine by its host (hostOf), and a problem by its cause and its fix. Tuning
// numbers stay out of the normal log (run-log.ts `debug`). Pure: no I/O and no
// settings, pinned by scripts/run-log-format.test.ts.
//
// Each line starts with one of the marks below or with indentation. The admin's
// log box and the run's log file recognise that (tagger-progress.ts
// `carriesOwnMark`) and put no prefix of their own in front.

const MARK = {
  banner: '━━',
  start: '▶',
  skip: '▷',
  ok: '✔',
  warn: '⚠',
  fail: '✖',
  progress: '…',
  end: '■',
} as const;

export type Outcome = 'ok' | 'partial' | 'failed';
export type ProblemKind = 'error' | 'warning';

const INDENT = '    ';

export function fmtCount(n: number): string {
  return Math.round(n).toLocaleString('en-GB');
}

// "1 track", "1,204 tracks".
export function count(n: number, one: string): string {
  return `${fmtCount(n)} ${n === 1 ? one : `${one}s`}`;
}

// 37 s · 2 min 34 s · 2 h 1 min. Seconds are dropped past an hour.
function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return m ? `${h} h ${m} min` : `${h} h`;
  return r ? `${m} min ${r} s` : `${m} min`;
}

// host[:port] of a configured URL. Never the userinfo, path or query string: a
// music server, LLM or analyzer URL can carry credentials in any of them.
export function hostOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).host || null;
  } catch {
    return null;
  }
}

// One line, with every URL in it cut down to its host. Error messages quote the
// URL they failed on (fetch refuses one with a password by printing it whole),
// so this is applied to every line, not left to the caller.
const URL_RE = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi;
function oneLine(text: string): string {
  return text.replace(/\s*\n\s*/g, ' ').replace(URL_RE, u => hostOf(u) ?? '(address hidden)').trim();
}

// Someone else's error message, short enough to sit inside a sentence.
export function shorten(message: string, max = 160): string {
  const line = oneLine(String(message));
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

function joined(parts: string[]): string {
  return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

// ── A step's lines ─────────────────────────────────────────────────────────

export interface StepRef {
  n: number;
  total: number;
  title: string;
}

const stepName = (s: StepRef): string => `[${s.n}/${s.total}] ${s.title}`;

export function headerLines(h: StepRef & { runsOn?: string | null; scope?: string | null }): string[] {
  const lines = [`${MARK.start} ${stepName(h)}`];
  if (h.runsOn) lines.push(`${INDENT}Runs on : ${oneLine(h.runsOn)}`);
  if (h.scope) lines.push(`${INDENT}Scope   : ${oneLine(h.scope)}`);
  return lines;
}

export function skipLine(s: StepRef & { reason: string }): string {
  return `${MARK.skip} ${stepName(s)} — skipped: ${oneLine(s.reason)}`;
}

// `what` names the series when one step counts several things in turn.
export function progressLine(done: number, total: number, what = 'done'): string {
  return `  ${MARK.progress} ${fmtCount(done)}/${fmtCount(total)} ${what}`;
}

// Progress with no total known up front (the library walk).
export function progressCountLine(done: number, what: string): string {
  return `  ${MARK.progress} ${fmtCount(done)} ${what}`;
}

// One rule for every step's progress lines: said once the step has moved on by
// a tenth of its total AND 15 s have passed since the last one, so a step prints
// about ten at most whatever its size. Never the last one: the result line says
// it. No total known: time alone.
const PROGRESS_EVERY_FRACTION = 0.1;
const PROGRESS_MIN_GAP_MS = 15_000;

export function progressDue(p: { done: number; total: number | null; lastDone: number; sinceLastMs: number }): boolean {
  if (p.total != null && p.done >= p.total) return false;
  if (p.sinceLastMs < PROGRESS_MIN_GAP_MS) return false;
  if (p.total == null || p.total <= 0) return true;
  return p.done - p.lastDone >= Math.max(1, Math.ceil(p.total * PROGRESS_EVERY_FRACTION));
}

// An indented line under the current step: a detail of its scope or result.
export function detailLine(text: string): string {
  return `${INDENT}${oneLine(text)}`;
}

const OUTCOME_MARK: Record<Outcome, string> = { ok: MARK.ok, partial: MARK.warn, failed: MARK.fail };

export function resultLine(r: StepRef & { outcome: Outcome; summary: string; ms: number }): string {
  const summary = oneLine(r.summary);
  return `${OUTCOME_MARK[r.outcome]} ${stepName(r)}${summary ? ` — ${summary}` : ''} · ${fmtDuration(r.ms)}`;
}

export function problemLine(kind: ProblemKind, text: string): string {
  return `${kind === 'error' ? MARK.fail : MARK.warn} ${oneLine(text)}`;
}

// A step's closing words, with the mark they deserve.
export interface StepResult { summary: string; outcome: Outcome }

// Nothing done although there was work is a failure; some of it is partial.
function outcomeOf(done: number, notDone: number): Outcome {
  if (notDone === 0) return 'ok';
  return done === 0 ? 'failed' : 'partial';
}

// ── Opening and closing blocks ─────────────────────────────────────────────

export function bannerLines(b: { title: string; steps: string[]; machines: string[] }): string[] {
  const lines = [`${MARK.banner} ${b.title} · ${count(b.steps.length, 'step')}`];
  b.steps.forEach((s, i) => lines.push(`${INDENT}${i + 1}. ${s}`));
  if (b.machines.length) lines.push(`${INDENT}Machines : ${oneLine(b.machines.join(' · '))}`);
  return lines;
}

interface SummaryStep {
  n: number;
  title: string;
  ms: number | null;
  // null: the run ended before it was reached.
  outcome: Outcome | 'skipped' | null;
}

// A long list of warnings would bury the rest of the block; the log above has
// every one of them.
const SUMMARY_WARNINGS_MAX = 20;

export function summaryLines(s: {
  // The run ended before its last step.
  stopped?: boolean;
  totalMs: number;
  headline: string;
  steps: SummaryStep[];
  library: string;
  warnings: Array<{ line: string; times: number }>;
}): string[] {
  const lines = [`${MARK.end} ${s.stopped ? 'Stopped after' : 'Finished in'} ${fmtDuration(s.totalMs)}${s.headline ? ` — ${oneLine(s.headline)}` : ''}`];
  if (s.steps.length) {
    lines.push(`${INDENT}Step times :`);
    for (const st of s.steps) {
      const ran = st.outcome != null && st.outcome !== 'skipped';
      const mark = ran ? OUTCOME_MARK[st.outcome as Outcome] : MARK.skip;
      const time = ran ? fmtDuration(st.ms ?? 0) : st.outcome === 'skipped' ? 'skipped' : 'not reached';
      lines.push(`${INDENT}  ${mark} [${st.n}] ${st.title} · ${time}`);
    }
  }
  if (s.library) lines.push(`${INDENT}Library    : ${oneLine(s.library)}`);
  if (s.warnings.length) {
    lines.push(`${INDENT}Warnings   : ${fmtCount(s.warnings.length)}`);
    for (const w of s.warnings.slice(0, SUMMARY_WARNINGS_MAX)) lines.push(`${INDENT}  ${w.line}${w.times > 1 ? ` (${fmtCount(w.times)} times)` : ''}`);
    const more = s.warnings.length - SUMMARY_WARNINGS_MAX;
    if (more > 0) lines.push(`${INDENT}  ${MARK.progress} ${fmtCount(more)} more above`);
  }
  return lines;
}

// The library as the run leaves it. 'uncertain-llm' is the LLM's answer for a
// track its similar tracks could not settle: by the LLM all the same.
const SOURCE_NAME: Record<string, string> = {
  llm: 'by the LLM', 'uncertain-llm': 'by the LLM', propagated: 'from similar tracks', manual: 'by hand', 'legacy-v1': 'by an older tagger',
};

export function librarySummary(s: { tagged: number; moods: number; genres: number; embedded: number; bySource: Record<string, number> }): string {
  const by = new Map<string, number>();
  for (const [k, n] of Object.entries(s.bySource)) {
    if (n > 0) by.set(SOURCE_NAME[k] ?? k, (by.get(SOURCE_NAME[k] ?? k) ?? 0) + n);
  }
  const sources = [...by].sort((a, b) => b[1] - a[1]).map(([name, n]) => `${fmtCount(n)} ${name}`);
  return `${count(s.tagged, 'track')} tagged${sources.length ? ` (${sources.join(', ')})` : ''} · ` +
    `${fmtCount(s.embedded)} with similarity vectors · ${count(s.moods, 'mood')} · ${count(s.genres, 'genre')}`;
}

export function runHeadline(tagged: number, calls: number): string {
  return `${count(tagged, 'track')} tagged by the LLM (${count(calls, 'LLM call')})`;
}

// ── The steps' names, by what each one produces ────────────────────────────

export const STEP_TITLE = {
  walk: 'Read the music library',
  spread: 'Spread moods to similar tracks',
  energy: 'Check energies against the audio',
  analyze: 'Analyse the audio',
  reask: 'Ask the LLM again about the tracks it could not tell, now measured',
  refresh: 'Refresh the similarity vectors of the analysed tracks',
  years: 'Look up original release years',
} as const;

// What the enrich step fetches, by the operator's switches.
export interface EnrichSwitches { lastfm: boolean; discogs: boolean; lyrics: boolean; years: boolean }

export function enrichTitle(on: EnrichSwitches): string {
  const parts = [
    on.lastfm ? 'Last.fm tags' : '', on.lyrics ? 'lyrics' : '',
    on.years ? 'original release years' : '', on.discogs ? 'Discogs genres and styles' : '',
  ].filter(Boolean);
  return `Fetch ${joined(parts) || 'track details'}`;
}

// ── The library walk ───────────────────────────────────────────────────────

export function walkScope(known: number): string {
  return known > 0 ? `the whole library (${count(known, 'track')} known before this run)` : 'the whole library (first read)';
}

// `newTracks` absent: a run that tags nothing new (a re-scan, Reconcile).
export function walkResult(s: { walked: number; newTracks?: number }): StepResult {
  return {
    summary: `${count(s.walked, 'track')} read${s.newTracks === undefined ? '' : `, ${fmtCount(s.newTracks)} new to tag`}`,
    outcome: s.walked > 0 ? 'ok' : 'partial',
  };
}

export const EMPTY_WALK = 'The music server listed no tracks, so nothing was removed from the library. ' +
  'Check that it has finished scanning and that the station can see its library.';

// Tracks re-linked after an ID change, and tracks removed: one line each, only
// when there are any.
export function walkChangeLines(s: { adopted: number; pruned: number }): string[] {
  return [
    s.adopted ? `Re-linked: ${count(s.adopted, 'track')} whose ID changed on the music server — tags and analysis kept` : '',
    s.pruned ? `Removed: ${count(s.pruned, 'track')} no longer on the music server` : '',
  ].filter(Boolean);
}

// Tracks on albums whose year looks like a reissue's (music/era-suspect.ts).
export function eraSuspectLine(n: number): string {
  return `Release years: ${count(n, 'track')} on compilations or reissues — the album's year is not used for them, ` +
    'and the original year is looked up instead';
}

// The replaced-file check at the end of the walk (replaced-file-policy.ts): what
// it found and did, in one line. The counts by signal are debug.
export interface ReplacedCheck {
  walkedNothing: boolean;
  // null: the change times could not be read, so file sizes alone were compared.
  changeTimes: { complete: boolean; futureDated: number } | null;
  cleared: number;
  stems?: { removed: number; failed: number; offline?: string };
  accepted: number;
  held: number;
}

export function replacedFilesLine(c: ReplacedCheck): string {
  if (c.walkedNothing) return 'Replaced files: not checked (no track was read)';
  const stems = [
    c.stems?.removed ? `${count(c.stems.removed, 'stem set')} dropped` : '',
    c.stems?.failed ? `${count(c.stems.failed, 'stem folder')} could not be removed` : '',
    c.stems?.offline ? `the stem cache is offline: ${shorten(c.stems.offline, 80)}` : '',
  ].filter(Boolean);
  // Each signal is answered on its own, so one walk can clear some and accept others.
  const found = [
    c.held ? `${fmtCount(c.held)} found, on hold until you answer (see the warning)` : '',
    c.cleared ? `${fmtCount(c.cleared)} found, their audio analysis is due again${stems.length ? ` (${stems.join(', ')})` : ''}` : '',
    c.accepted ? `${fmtCount(c.accepted)} accepted as they are, their audio analysis is kept` : '',
  ].filter(Boolean);
  const notes = [
    c.changeTimes ? '' : 'compared by file size only, because the change times could not be read (the server is not Navidrome ' +
      'or did not answer, its API refused or timed out, or the station kept the password back)',
    c.changeTimes && !c.changeTimes.complete ? 'the list of changes was only partly read, so the next run reads it again' : '',
    c.changeTimes?.futureDated ? `${count(c.changeTimes.futureDated, 'file')} dated in the future skipped (a wrong clock)` : '',
  ].filter(Boolean);
  return `Replaced files: ${[found.join('; ') || 'none', ...notes].join(' · ')}`;
}

export function replacedFilesDebug(d: { read: number; since: string | null; bySize: number; byTime: number }): string {
  return `replaced-file check: ${fmtCount(d.read)} change(s) read since ${d.since ?? 'the start'}; ` +
    `${d.bySize} by size, ${d.byTime} by change time`;
}

// ── Fetching track details ─────────────────────────────────────────────────

export function enrichScope(s: {
  lastfm: boolean; lyrics: boolean;
  tracks: number; trackTags: number; years: number;
  discogs: { tracks: number; albums: number; backfill: boolean } | null;
  pool: number;
}): string {
  const what = [s.lastfm ? 'Last.fm tags' : '', s.lyrics ? 'lyrics' : ''].filter(Boolean);
  const parts = [
    s.tracks && what.length ? `${count(s.tracks, 'track')} for ${joined(what)}` : '',
    s.trackTags ? `${count(s.trackTags, 'track')} for the song's own Last.fm tags` : '',
    s.years ? `${count(s.years, 'track')} for an original release year` : '',
    s.discogs?.albums ? `${count(s.discogs.tracks, 'track')} on ${count(s.discogs.albums, 'album')} for Discogs genres and styles` +
      (s.discogs.backfill ? ' (the whole library, on request)'
        : ' (only tracks enriched this run; the rest of the library is looked up only on request)') : '',
  ].filter(Boolean);
  return `${parts.join(', ') || 'no track'}, out of ${fmtCount(s.pool)} in the library`;
}

interface YearCounts { asked: number; found: number; discogs: number; notFound: number; errors: number }

export function yearsResult(s: YearCounts): StepResult {
  return {
    summary: `${fmtCount(s.found)} of ${fmtCount(s.asked)} found${s.discogs ? ` (${fmtCount(s.discogs)} from Discogs)` : ''}, ` +
      `${fmtCount(s.notFound)} not found${yearErrors(s)}`,
    outcome: outcomeOf(s.found + s.notFound, s.errors),
  };
}

function yearErrors(s: YearCounts): string {
  return s.errors ? `, ${count(s.errors, 'lookup')} failed (tried again after 1 hour, 1 day, then every 7 days)` : '';
}

export function enrichSummary(s: {
  // Tags found out of the tracks asked about; null when Last.fm is off.
  lastfm: { found: number; of: number; refused: boolean } | null;
  lyrics: { found: number; of: number } | null;
  years: YearCounts;
  discogs: { matched: number; albums: number } | null;
}): string {
  return [
    s.lastfm?.refused ? 'Last.fm tags skipped (the API key was refused)'
      : s.lastfm?.of ? `Last.fm tags for ${fmtCount(s.lastfm.found)} of ${count(s.lastfm.of, 'track')}` : '',
    s.lyrics?.of ? `lyrics for ${fmtCount(s.lyrics.found)} of ${count(s.lyrics.of, 'track')}` : '',
    s.years.asked ? `original years for ${fmtCount(s.years.found)} of ${count(s.years.asked, 'track')}${yearErrors(s.years)}` : '',
    s.discogs?.albums ? `Discogs genres and styles for ${fmtCount(s.discogs.matched)} of ${count(s.discogs.albums, 'album')}` : '',
  ].filter(Boolean).join(', ') || 'nothing new found';
}

// ── Similarity vectors ─────────────────────────────────────────────────────

// Which embed step it is: this run's tracks, the trailing refresh of the tracks
// the analysis measured, or a re-scan's rebuild.
export type EmbedKind = 'new' | 'refresh' | 'rebuild';

export function embedScope(s: { kind: EmbedKind; tracks: number; pool: number }): string {
  const what = s.kind === 'refresh' ? 'whose measured sound changed what their vector should say'
    : s.kind === 'rebuild' ? 'to rebuild' : 'without an up-to-date similarity vector';
  return `${count(s.tracks, 'track')} ${what}, out of ${fmtCount(s.pool)} in the library`;
}

export function embedSummary(kind: EmbedKind, n: number): string {
  return `${count(n, 'vector')} ${kind === 'new' ? 'built' : 'rebuilt'}`;
}

// ── Asking the LLM ─────────────────────────────────────────────────────────

export function tagScope(s: { asked: number; newTracks: number }): string {
  return `${count(s.asked, 'track')} to ask the LLM about` +
    (s.asked < s.newTracks ? `, chosen from ${fmtCount(s.newTracks)} new ones (the others get their moods from similar tracks)` : '');
}

// `failed`: asked, and no usable answer came. What is left was never asked (the
// LLM was paused or gone).
export function tagResult(s: { asked: number; tagged: number; untaggable: number; failed: number; calls: number }): StepResult {
  const left = Math.max(0, s.asked - s.tagged - s.untaggable - s.failed);
  return {
    summary: `${fmtCount(s.tagged)} tagged, ${fmtCount(s.failed)} failed` +
      (s.untaggable ? `, ${fmtCount(s.untaggable)} the model could not tell` : '') +
      (left ? `, ${fmtCount(left)} left for the next run` : '') +
      ` · ${count(s.calls, 'LLM call')}`,
    outcome: outcomeOf(s.tagged + s.untaggable, s.failed + left),
  };
}

export function redecideScope(n: number, blind: boolean): string {
  return `${count(n, 'track')} ${blind ? 'tagged before their audio was measured' : 'tagged with an older prompt or model'}`;
}

// ── Spreading moods ────────────────────────────────────────────────────────

export function spreadRoundLine(round: number, unsure: number): string {
  return `Round ${round}: asking the LLM about ${count(unsure, 'track')} that similar tracks could not settle`;
}

export function spreadSummary(s: { considered: number; spread: number; byLlm: number; rounds: number }): string {
  const without = Math.max(0, s.considered - s.spread - s.byLlm);
  return `${fmtCount(s.spread)} of ${count(s.considered, 'track')} got moods from similar tracks` +
    (s.rounds ? `, ${fmtCount(s.byLlm)} from asking the LLM again (${count(s.rounds, 'round')})` : '') +
    `, ${fmtCount(without)} still without`;
}

// After the analysis, the tracks that took their moods from similar tracks are
// compared again over their refreshed vectors.
export function respreadLine(changed: number, of: number): string {
  return `Moods from similar tracks worked out again with the measured sound: ${fmtCount(changed)} of ${count(of, 'track')} renewed`;
}

// ── Energies ───────────────────────────────────────────────────────────────

// The fields of propagated-energy.ts AudioEnergyStats; a switch that is off
// leaves its own out.
interface EnergyCounts {
  scope: number; corrected: number; agreed: number; undecided: number;
  fillScope?: number; filled?: { high: number; medium: number; low: number };
  overruleScope?: number; overruled?: number;
}

export function energySummary(s: EnergyCounts): string {
  const f = s.filled;
  return [
    s.scope ? `copied from similar tracks: ${fmtCount(s.corrected)} of ${fmtCount(s.scope)} corrected, ${fmtCount(s.agreed)} confirmed, ` +
      `${fmtCount(s.undecided)} kept (the audio is not clear-cut)` : 'none copied from similar tracks to check',
    f ? (s.fillScope ? `missing: ${fmtCount(f.high + f.medium + f.low)} of ${fmtCount(s.fillScope)} filled in ` +
      `(${fmtCount(f.high)} high, ${fmtCount(f.medium)} medium, ${fmtCount(f.low)} low)` : 'none missing') : '',
    s.overruled !== undefined ? (s.overruleScope ? `from the LLM: ${fmtCount(s.overruled)} of ${fmtCount(s.overruleScope)} changed where the audio ` +
      'clearly says otherwise' : 'none from the LLM to check') : '',
  ].filter(Boolean).join('; ');
}

// ── The audio analysis, one step here (its own lines are analyze.ts's) ─────

interface PassCounts { analyzed: number; failed: number; scope: number }

export function analysisResult(s: PassCounts & { wholeFile?: PassCounts; tailRetake?: PassCounts }): StepResult {
  const passes = [s, s.wholeFile, s.tailRetake].filter((p): p is PassCounts => !!p);
  const sum = (key: keyof PassCounts) => passes.reduce((n, p) => n + p[key], 0);
  if (sum('scope') === 0) return { summary: 'every track is already measured', outcome: 'ok' };
  const extra = (p: PassCounts | undefined, what: string) =>
    p?.scope ? `, ${what}: ${fmtCount(p.analyzed)} done, ${fmtCount(p.failed)} failed` : '';
  return {
    summary: `${count(s.analyzed, 'track')} analysed, ${fmtCount(s.failed)} failed` +
      extra(s.wholeFile, 'loudness and silence at both ends') + extra(s.tailRetake, 'endings measured again'),
    outcome: outcomeOf(sum('analyzed'), sum('failed')),
  };
}

// ── Problems: the cause, then the fix ──────────────────────────────────────

const RETRY = 'then start the run again';

export function musicServerProblem(where: string, walked: number, error: string): string {
  return `The library could not be read from the ${where} (${shorten(error)})${walked ? ` after ${count(walked, 'track')}` : ''}, ` +
    `so nothing was removed. Check that it is running and that the station can reach it, ${RETRY}.`;
}

// `error` null: no embedding provider is set up at all.
export function embeddingPreflightProblem(where: string, error: string | null): string {
  if (error == null) {
    return 'The run cannot start: it needs an embedding provider, and none is set up. ' +
      `Turn embeddings on and choose a provider in Settings → Library tagger → Embedding, ${RETRY}.`;
  }
  return `The run cannot start: ${where} did not give a usable answer (${shorten(error)}). ` +
    `Check that the server is running and has the model, or change it in Settings → Library tagger → Embedding, ${RETRY}.`;
}

export function embeddingProblem(where: string, error: string): string {
  return `Similarity vectors could not be built: ${where} failed (${shorten(error)}). ` +
    `Check that the server is running and has the model, ${RETRY}; vectors already built are kept.`;
}
