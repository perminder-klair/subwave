// Facet planner for the acoustic-analysis pass: which tracks get which facets,
// read from track_facet_status (library-db/facets.ts). Pure — the caller loads
// the facet rows and capabilities, so the decisions are unit-pinned in
// scripts/acoustics-plan.test.ts and printable as a dry run.
//
// The worker protocol is still the flat one (one request computes everything a
// track's flags allow), so a work item is translated into today's request
// flags: a CLAP-only item takes the embedding-only fast path, an item without
// clap/vocal/stems turns those models OFF for that track, and anything else is
// a full analysis. Per-facet worker requests come with the protocol change.

import {
  FACETS,
  FACET_VERSIONS,
  WHOLE_FILE_FACETS,
  isAnalysisFacet,
  type Facet,
  type FacetCell,
} from './library-db/facets.js';
import { MAX_ANALYSIS_FAILURES, analysisRetryAllowed, tailVocalBackfillAvailable } from './analyze-capability.js';
import { yearDue } from './original-year-policy.js';

export type { FacetCell };

// One track's stored facet rows (absent facet = never attempted).
export type TrackFacets = ReadonlyMap<Facet, FacetCell>;

// Which stored state a facet must be in for the track to be selected.
//   needs         never attempted, outdated version, or failed < max attempts
//                 (what the normal pass would pick up)
//   missing       never attempted
//   unmeasurable  attempted and not measurable at this version (optionally
//                 only rows whose reason contains `reason`)
//   failed        a failed pass, including a kept measurement and exhausted
//                 retries (explicit retry)
//   outdated      measured by an older facet version, under the retry limit
//   all           every track in scope (force a redo)
export type WhereKind = 'needs' | 'missing' | 'unmeasurable' | 'failed' | 'outdated' | 'all';
export const WHERE_KINDS: readonly WhereKind[] = ['needs', 'missing', 'unmeasurable', 'failed', 'outdated', 'all'];

export interface Where {
  kind: WhereKind;
  reason?: string;
}

export interface PlanCapabilities {
  // null = unknown (analyzer not probed / too old to say): planned, flagged.
  clap: boolean | null;
  demucs: boolean | null;
  // Tail-only vocal backfill requires positive support, unlike missing heads.
  tailVocal: boolean | null;
  // The whole-file facets (loudness v2, edges): an analyzer with ffmpeg that
  // knows them. Absent/null = unknown (planned, flagged).
  wholeFile?: boolean | null;
  // Whole-file loudness answers carry the short-term curve. A v2 figure stored
  // without one (`no-curve`) is re-planned only on `=== true`: an analyzer that
  // predates the curve would answer without it again, every run.
  loudnessCurve?: boolean | null;
  // They carry the 25 ms levels too (loudness v3). A figure stored without
  // them (`no-fine`) is re-planned only on `=== true`, the same rule.
  fineLevels?: boolean | null;
  // Tail answers carry the tail's loudness curve (tail v3). A placed tail
  // stored without one (`no-curve`) is re-planned only on `=== true`, the
  // same rule as loudness.
  tailLoudnessCurve?: boolean | null;
  // MusicBrainz year lookups (settings.embedding.enrichment.originalYear).
  // Absent = on, the setting's own default.
  yearLookups?: boolean;
  // Days before a not-found year is due again (enrichment.originalYearRetryDays).
  // Absent = nothing expires.
  yearRetryDays?: number;
}

export interface PlanInput {
  ids: readonly string[];
  facets: readonly Facet[];
  where: Where;
  state: ReadonlyMap<string, TrackFacets>;
  capabilities: PlanCapabilities;
  limit?: number;
  // The clock the year facet's retry delays are judged against (tests pin it).
  now?: number;
}

// The worker flags one track's facets translate to.
export interface WorkRequest {
  embeddingOnly: boolean; // clap alone: skip every CPU feature
  clap: boolean;
  vocal: boolean;
  stems: boolean;
}

export interface WorkItem {
  id: string;
  facets: Facet[];
  request: WorkRequest;
}

// 'year-known': the year needs no lookup (trusted, resolved or manual).
// 'year-off': MusicBrainz lookups are switched off in the settings.
export type SkipReason = 'no-clap' | 'no-demucs' | 'no-tail-vocal' | 'no-whole-file' | 'no-curve' | 'no-fine' | 'year-known' | 'year-off' | 'limit';

export interface FacetPlanCount {
  facet: Facet;
  matched: number;
  planned: number;
  skipped: Partial<Record<SkipReason, number>>;
  // Not asked for: planned onto another facet's items (tailWithVocal).
  addedWith?: Facet;
}

export interface AcousticsPlan {
  where: Where;
  facets: Facet[];
  inScope: number;
  items: WorkItem[];
  byFacet: FacetPlanCount[];
  // Facets that ride along on a full analysis without being asked for (the
  // flat protocol recomputes them). Shown in the dry run so nothing is hidden.
  rideAlong: Facet[];
  warnings: string[];
}

export function matchesWhere(cell: FacetCell | undefined, facet: Facet, where: Where, now = Date.now(), yearRetryDays = 0): boolean {
  const current = FACET_VERSIONS[facet];
  if (facet === 'year') return yearMatchesWhere(cell, where, now, yearRetryDays);
  switch (where.kind) {
    case 'all':
      return true;
    case 'missing':
      return !cell;
    case 'outdated':
      return !!cell && analysisRetryAllowed(cell.attempts) && cell.version < current;
    case 'failed':
      return !!cell && cell.attempts > 0;
    case 'unmeasurable':
      return analysisRetryAllowed(cell?.attempts ?? 0) && (
        !!cell &&
        cell.status === 'unmeasurable' &&
        (!where.reason || (cell.reason ?? '').toLowerCase().includes(where.reason.toLowerCase()))
      );
    case 'needs':
    default:
      return analysisRetryAllowed(cell?.attempts ?? 0) && (
        !cell ||
        cell.version < current ||
        cell.status === 'failed'
      );
  }
}

// The year facet's own selection: a lookup has no analysis failure count, and a
// failed one is retried on the delays in original-year-policy.ts, not on the
// next run. 'needs' is that module's yearDue, the rule the automatic passes ask.
// `--where failed` takes every failed lookup, exhausted or not.
function yearMatchesWhere(cell: FacetCell | undefined, where: Where, now: number, retryDays: number): boolean {
  const current = FACET_VERSIONS.year;
  switch (where.kind) {
    case 'all':
      return true;
    case 'missing':
      return !cell;
    case 'outdated':
      return !!cell && cell.version < current;
    case 'failed':
      return !!cell && cell.status === 'failed';
    case 'unmeasurable':
      return !!cell && cell.status === 'unmeasurable' &&
        (!where.reason || (cell.reason ?? '').toLowerCase().includes(where.reason.toLowerCase()));
    case 'needs':
    default:
      return yearDue(cell, { now, retryDays, version: current }) != null;
  }
}

const FULL_PASS: readonly Facet[] = ['head', 'loudness', 'tail'];

// A vocal item also takes its tail when the tail is due and the stored edges
// can place it (#2318). The vocal answer's tail ranges describe the placed
// window, and they merge only into an outro on that window (tracks.ts
// sameTailWindow): over a due tail on another window (an end-of-file one past
// the placement tolerance, or a placed one the edges moved) they were refused,
// the row stayed head-only, and every `--facets vocal` run paid for Demucs
// again. With the tail in the same request the worker separates once
// (demucs_tail), the tail facet carries those ranges onto the new outro, and
// both settle. 'needs' semantics whatever the run's --where: a forced vocal
// redo does not force a tail, and a tail out of retries is left alone.
// Placeable = an edges row measured ok; without one the window is the file's
// end, the tail stays due, and adding it would buy nothing.
// A tail due only for its loudness curve already sits on the placed window,
// so it is taken along only when the analyzer can add the curve.
function tailWithVocal(state: TrackFacets, now: number, capabilities: PlanCapabilities): boolean {
  if (!tailPlaceable(state)) return false;
  const tail = state.get('tail');
  if (tailCurveHeld(tail, capabilities)) return false;
  return matchesWhere(tail, 'tail', { kind: 'needs' }, now);
}

// Can the stored edges place this track's tail window? An edges row measured
// ok; without one the window is the file's end and a tail read there stays due.
// The one rule for "placeable": tailWithVocal, the automatic tail retake
// (placeableTailIds) and the Library's re-measure count (sqlTailRetakeDue)
// all read it.
export function tailPlaceable(state: TrackFacets): boolean {
  return state.get('edges')?.status === 'ok';
}

// SQL twin of tailPlaceable over track_facet_status, for an outer row aliased
// `p` (e.g. 's.'): the track's edges row is measured ok. The alias is required:
// unqualified, `track_id` inside the subquery would name its own row.
export const sqlTailPlaceable = (p: string): string =>
  `EXISTS (SELECT 1 FROM track_facet_status pe WHERE pe.track_id = ${p}track_id AND pe.facet = 'edges' AND pe.status = 'ok')`;

// The automatic tail retake (#2482): the regular run plans `tail` ('needs')
// over these ids, so a stored tail read off the file's end before its edges
// existed (or from a capped download) is taken again once the edges can place
// it. Only a tail already stored is retaken: a track with none is the regular
// pass's. Tracks without placeable edges are left out: their window would be
// the file's end again, and the tail would stay due.
export const TAIL_RETAKE_FACETS: readonly Facet[] = ['tail', 'edges'];
export function placeableTailIds(ids: readonly string[], state: ReadonlyMap<string, TrackFacets>): string[] {
  const empty: TrackFacets = new Map();
  return ids.filter((id) => {
    const s = state.get(id) ?? empty;
    return s.has('tail') && tailPlaceable(s);
  });
}

// SQL twin of what the retake plans: a `track_facet_status` tail row (aliased
// `p`, e.g. 's.') that placeableTailIds keeps and planAcoustics selects
// ('needs': under the retry limit, below the current version or failed; a
// `no-curve` row only when the analyzer can add the curve). `edgesFirst`: the
// whole-file lane runs in the same run before the retake and measures the
// edges a due tail lacks, so a tail whose edges are still due counts too.
// The Library's "to re-measure" count reads this; a test pins it to the
// planner.
export function sqlTailRetakeDue(p: string, opts: { edgesFirst: boolean; tailLoudnessCurve: boolean | null }): string {
  const due = (a: string, f: Facet) =>
    `${a}attempts < ${Number(MAX_ANALYSIS_FAILURES)} AND (${a}version < ${Number(FACET_VERSIONS[f])} OR ${a}status = 'failed')`;
  const edgesDue = `NOT EXISTS (SELECT 1 FROM track_facet_status pd WHERE pd.track_id = ${p}track_id AND pd.facet = 'edges' AND NOT (${due('pd.', 'edges')}))`;
  return `(${p}facet = 'tail' AND ${due(p, 'tail')}` +
    (opts.tailLoudnessCurve === true ? '' : ` AND COALESCE(${p}reason, '') <> 'no-curve'`) +
    ` AND (${sqlTailPlaceable(p)}${opts.edgesFirst ? ` OR ${edgesDue}` : ''}))`;
}

// A placed tail stored without the loudness curve (`no-curve`, one version
// below) waits for an analyzer that says it can add one.
function tailCurveHeld(cell: FacetCell | undefined, capabilities: PlanCapabilities): boolean {
  return cell?.reason === 'no-curve' && capabilities.tailLoudnessCurve !== true;
}

// The facet rows planAcoustics reads for `facets`: a vocal plan also judges
// each track's tail and edges (tailWithVocal). Callers load the state with it.
export function planStateFacets(facets: readonly Facet[]): Facet[] {
  return facets.includes('vocal')
    ? FACETS.filter((f) => facets.includes(f) || f === 'tail' || f === 'edges')
    : FACETS.filter((f) => facets.includes(f));
}

export function requestFor(facets: readonly Facet[]): WorkRequest {
  const has = (f: Facet) => facets.includes(f);
  const clap = has('clap');
  const vocal = has('vocal');
  const stems = has('stems');
  return {
    embeddingOnly: clap && !vocal && !stems && !FULL_PASS.some(has),
    clap,
    vocal,
    stems,
  };
}

export function planAcoustics(input: PlanInput): AcousticsPlan {
  const facets = FACETS.filter((f) => input.facets.includes(f));
  const counts = new Map<Facet, FacetPlanCount>(
    facets.map((f) => [f, { facet: f, matched: 0, planned: 0, skipped: {} }]),
  );
  const skip = (f: Facet, why: SkipReason) => {
    const c = counts.get(f)!;
    c.skipped[why] = (c.skipped[why] ?? 0) + 1;
  };
  const unavailable = (f: Facet, cell: FacetCell | undefined): SkipReason | null => {
    if (f === 'clap' && input.capabilities.clap === false) return 'no-clap';
    if ((f === 'vocal' || f === 'stems') && input.capabilities.demucs === false) return 'no-demucs';
    if (f === 'vocal' && cell?.reason === 'head-only' &&
      !tailVocalBackfillAvailable(input.capabilities.tailVocal)) return 'no-tail-vocal';
    // An analyzer without them would answer `loudness` with a window figure
    // (still due) and `edges` not at all: a guaranteed no-op.
    if (WHOLE_FILE_FACETS.includes(f) && input.capabilities.wholeFile === false) return 'no-whole-file';
    if (f === 'loudness' && cell?.reason === 'no-curve' && input.capabilities.loudnessCurve !== true) return 'no-curve';
    if (f === 'loudness' && cell?.reason === 'no-fine' && input.capabilities.fineLevels !== true) return 'no-fine';
    if (f === 'tail' && tailCurveHeld(cell, input.capabilities)) return 'no-curve';
    if (f === 'year' && input.capabilities.yearLookups === false) return 'year-off';
    if (f === 'year' && cell?.status === 'ok') return 'year-known';
    return null;
  };
  const now = input.now ?? Date.now();

  const items: WorkItem[] = [];
  let addedTail = 0;
  const limit = input.limit && input.limit > 0 ? Math.floor(input.limit) : Infinity;
  const empty: TrackFacets = new Map();
  for (const id of input.ids) {
    const state = input.state.get(id) ?? empty;
    const picked: Facet[] = [];
    for (const f of facets) {
      if (!matchesWhere(state.get(f), f, input.where, now, input.capabilities.yearRetryDays)) continue;
      counts.get(f)!.matched += 1;
      const why = unavailable(f, state.get(f));
      if (why) {
        skip(f, why);
        continue;
      }
      picked.push(f);
    }
    if (picked.length === 0) continue;
    if (items.length >= limit) {
      for (const f of picked) skip(f, 'limit');
      continue;
    }
    for (const f of picked) counts.get(f)!.planned += 1;
    if (!facets.includes('tail') && picked.includes('vocal') && tailWithVocal(state, now, input.capabilities)) {
      picked.splice(picked.findIndex((f) => FACETS.indexOf(f) > FACETS.indexOf('tail')), 0, 'tail');
      addedTail += 1;
    }
    items.push({ id, facets: picked, request: requestFor(picked.filter(isAnalysisFacet)) });
  }

  // A full analysis recomputes head/loudness/tail whatever was asked: say so.
  const anyFull = items.some((i) => i.facets.some(isAnalysisFacet) && !i.request.embeddingOnly);
  const rideAlong = anyFull ? FULL_PASS.filter((f) => !facets.includes(f)) : [];

  const warnings: string[] = [];
  if (addedTail) {
    warnings.push(
      `tail: ${addedTail} vocal item${addedTail === 1 ? '' : 's'} also place${addedTail === 1 ? 's' : ''} a due tail from the stored edges, ` +
        'so one separation settles both',
    );
  }
  if (facets.includes('clap') && input.capabilities.clap === null) {
    warnings.push('CLAP capability unknown (analyzer not probed) — clap items are planned but may produce no vector');
  }
  if ((facets.includes('vocal') || facets.includes('stems')) && input.capabilities.demucs === null) {
    warnings.push('Demucs capability unknown (analyzer not probed) — vocal/stems items are planned but may be no-ops');
  }
  if (facets.includes('tail')) {
    warnings.push(
      'tail: the window ends where the music stops when the edges facet is measured (run `--facets edges` first); ' +
        'without edges it is the end of the file, and the tail stays due',
    );
  }
  if (facets.includes('stems')) {
    warnings.push('stems: the stem-cache byte budget is enforced at run time, so fewer than planned may be written');
  }
  const whole = WHOLE_FILE_FACETS.filter((f) => facets.includes(f));
  if (whole.length) {
    warnings.push(
      `${whole.join(', ')}: read${whole.length === 1 ? 's' : ''} the whole file (one decode per track, streamed from the music server)` +
        (input.capabilities.wholeFile == null ? ' — whole-file capability unknown (analyzer not probed or predates it)' : ''),
    );
  }
  const yearItems = items.filter((i) => i.facets.includes('year')).length;
  if (yearItems) {
    warnings.push(
      `year: MusicBrainz allows about 1 lookup a second, so ${yearItems} tracks take about ${Math.max(1, Math.ceil(yearItems * 1.1 / 60))} min; ` +
        'a failed lookup is retried after 1 h, 1 day, then 7 days',
    );
  }

  return {
    where: input.where,
    facets,
    inScope: input.ids.length,
    items,
    byFacet: [
      ...facets.map((f) => counts.get(f)!),
      ...(addedTail ? [{ facet: 'tail' as const, matched: addedTail, planned: addedTail, skipped: {}, addedWith: 'vocal' as const }] : []),
    ],
    rideAlong,
    warnings,
  };
}

// The analyzer's share of a plan: year dropped from every item, items left with
// nothing for the analyzer dropped. Null when the plan has no analyzer work.
export function analysisPart(plan: AcousticsPlan): AcousticsPlan | null {
  const items = plan.items
    .map((i) => ({ ...i, facets: i.facets.filter(isAnalysisFacet) }))
    .filter((i) => i.facets.length > 0);
  if (!items.length) return null;
  return { ...plan, facets: plan.facets.filter(isAnalysisFacet), items };
}

// The tracks a plan asks a year lookup for, in plan order.
export function yearPart(plan: AcousticsPlan): string[] {
  return plan.items.filter((i) => i.facets.includes('year')).map((i) => i.id);
}

// Parse `--facets tail,clap`. Throws on an unknown facet name.
export function parseFacets(spec: string): Facet[] {
  const names = spec.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (names.length === 0) throw new Error('--facets needs at least one facet');
  for (const n of names) {
    if (!(FACETS as readonly string[]).includes(n)) {
      throw new Error(`unknown facet "${n}" (known: ${FACETS.join(', ')})`);
    }
  }
  return FACETS.filter((f) => names.includes(f));
}

// Parse `--where unmeasurable:capped` / `--where failed`. Default: needs.
export function parseWhere(spec: string | undefined): Where {
  if (!spec) return { kind: 'needs' };
  const [kind, ...rest] = spec.split(':');
  const k = kind.trim().toLowerCase() as WhereKind;
  if (!WHERE_KINDS.includes(k)) {
    throw new Error(`unknown --where "${kind}" (known: ${WHERE_KINDS.join(', ')})`);
  }
  const reason = rest.join(':').trim();
  if (reason && k !== 'unmeasurable') throw new Error('a :reason filter only applies to --where unmeasurable');
  return reason ? { kind: k, reason } : { kind: k };
}

// Human summary for --dry-run and the pass log.
export function formatPlan(plan: AcousticsPlan, sample = 10): string[] {
  const out: string[] = [];
  const where = plan.where.kind + (plan.where.reason ? `:${plan.where.reason}` : '');
  out.push(`plan: facets ${plan.facets.join(',')} where ${where} — ${plan.items.length} of ${plan.inScope} tracks in scope`);
  out.push(`  facet      matched  planned  skipped`);
  for (const c of plan.byFacet) {
    const skipped = Object.entries(c.skipped).map(([k, v]) => `${k} ${v}`).join(', ') || '-';
    const added = c.addedWith ? `  (added to ${c.addedWith} items)` : '';
    out.push(`  ${c.facet.padEnd(9)} ${String(c.matched).padStart(8)} ${String(c.planned).padStart(8)}  ${skipped}${added}`);
  }
  const analysis = plan.items.filter((i) => i.facets.some(isAnalysisFacet));
  if (analysis.length) {
    const embedOnly = analysis.filter((i) => i.request.embeddingOnly).length;
    out.push('  facet-capable analyzer: one request per track for exactly its facets');
    out.push(`  older analyzer: ${analysis.length - embedOnly} full analysis, ${embedOnly} CLAP-only`);
  }
  const years = plan.items.filter((i) => i.facets.includes('year')).length;
  if (years) out.push(`  year: ${years} MusicBrainz lookups (no analyzer involved)`);
  if (plan.rideAlong.length) {
    out.push(`  note: on an older analyzer a full analysis also recomputes ${plan.rideAlong.join(', ')}`);
  }
  for (const w of plan.warnings) out.push(`  note: ${w}`);
  if (plan.items.length) {
    out.push(`  first ${Math.min(sample, plan.items.length)}: ` +
      plan.items.slice(0, sample).map((i) => `${i.id}[${i.facets.join('+')}]`).join(' '));
  }
  return out;
}
