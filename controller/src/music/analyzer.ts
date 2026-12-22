// Acoustic-analysis client. Two backends in priority order: the analysis
// sidecar (POST /analyze, base URL from config.analyzer.urls), then a local
// Python venv running scripts/analyze_worker.py over stdio. Neither available
// → isAvailable() is false and every analysis column stays NULL.

import { stemCacheGatePath } from './stem-cache-gate.js';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdirSync, createWriteStream, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { config } from '../config.js';
import { get as getSettings } from '../settings/store.js';
import * as subsonic from './subsonic.js';
import { recordHttpAttempt } from './subsonic-log.js';
import { warnLimiter } from '../util/warn-limiter.js';
import { describeFetchError, fetchWithTimeout } from '../util/fetch-timeout.js';
import { envInt } from '../util/env.js';
import { stopWorkerOnStdinError } from '../util/worker-stdin.js';
import { parseLoudnessCurve, type LoudnessCurve } from './loudness-curve.js';
import { parseFineLevels, type FineLevels } from './fine-levels.js';
import { parseWholeLoudnessCurve, type WholeLoudnessCurve } from './whole-loudness-curve.js';
import { getDb, trackFileSize } from './library-db.js';
import { parseBeatGridProvenance, type BeatGridProvenance, type BeatGridSource, type WholeTrackBeatGrid } from '../schemas/beat-grid.js';
import { clipQaFromWire, type ClipQa } from '../schemas/transitions.js';

// A structural span over the track, in ms. Contiguous over the analysed
// window; the first is the intro/leading section.
export interface Section {
  startMs: number;
  endMs: number;
  kind?: string;
}

// A 0..1 perceptual-energy value over a span.
export interface PaceSpan {
  startMs: number;
  endMs: number;
  value: number;
}

// Tonic note (spelled with sharps) + mode over a time range.
export interface KeyRange {
  startMs: number;
  endMs: number;
  tonic: string;
  mode: 'major' | 'minor';
}

// A null optional field means the backend did not compute it; every consumer
// must read null as "no signal, behave as today", which is what keeps a lean
// backend byte-identical.
export interface AnalysisResult {
  bpm: number | null;
  musicalKey: string | null;
  introMs: number | null;
  confidence: number | null;
  // Structural sections over the analysed window (the outro is beyond it).
  sections: Section[] | null;
  // Demucs vocal-presence ranges. [] means "analysed, instrumental" and is NOT
  // the same as null (not computed).
  vocalRanges: Section[] | null;
  // Perceptual energy/momentum curve (decoupled from BPM), 0..1 per span.
  paceCurve: PaceSpan[] | null;
  // Beat and downbeat (bar) timestamps in ms.
  beats: number[] | null;
  bars: number[] | null;
  gridProvenance?: BeatGridProvenance | null;
  // Per-region key; the scalar musicalKey stays the back-compat dominant key.
  keyRanges: KeyRange[] | null;
  // Integrated loudness (LUFS, BS.1770) + peak (dBFS); needs pyloudnorm. null
  // reads as "play at unity gain".
  loudnessLufs: number | null;
  peakDb: number | null;
  // CLAP audio embedding (512 floats); needs the model loaded.
  audioEmbedding: number[] | null;
  // Tail features, measured off the END of a COMPLETE file only.
  outro: OutroInfo | null;
  // true when head stems were written to the requested stems_dir. null = none
  // requested / backend predates the feature.
  stemsCached: boolean | null;
  // Whether the tail stems (and their meta) landed (`tail_stems_landed`), said
  // only when the tail was proven and asked for: false = a tail that could
  // have landed did not (stem-stamp-policy.ts retries it). null/absent = no
  // tail to cut, or an analyzer from before #2238. Not the facet's older
  // `tail_stems`, which an older analyzer also sends false for an unproven tail.
  tailStemsLanded?: boolean | null;
  // Dead-air gaps at the file's edges (ms), measured against an ABSOLUTE dBFS
  // floor — never the relative gates behind introMs / outro.startMs, which ask
  // where the MUSIC starts and would read a quiet intro as silence. The tail is
  // null unless the file was proven complete.
  leadSilenceMs: number | null;
  tailSilenceMs: number | null;
  // Where the trailing gap opens, absolute ms from byte zero, so the controller
  // never reconstructs it as (tagged duration - gap); tag and decoded file
  // disagree often enough to move the cut. null whenever tailSilenceMs is.
  tailStartMs: number | null;
  // Whole-file facets (absent on window answers and on older backends).
  // `loudness`: which measurement loudnessLufs/peakDb are (2 = the whole file
  // at its native rate, peakDb a true peak), with the same pass's sample peak
  // and loudness range. `edges`: silence at each end against the absolute
  // floor, and the decoded length.
  loudnessVersion?: number | null;
  samplePeakDb?: number | null;
  loudnessRangeLu?: number | null;
  // The same pass's short-term loudness curve (whole-loudness-curve.ts).
  wholeLoudnessCurve?: WholeLoudnessCurve | null;
  // Why a whole-file answer has no curve, when the analyzer ran and had none
  // to give: its own reason, or 'rejected' for one this controller's parser
  // refuses. null for an analyzer that predates the curve (it says nothing).
  loudnessCurveUnavailable?: string | null;
  // The same pass's 25 ms levels (fine-levels.ts, loudness v3), and why there
  // are none, by the same rule as the curve's reason.
  fineLevels?: FineLevels | null;
  fineLevelsUnavailable?: string | null;
  edgeLeadMs?: number | null;
  edgeTailMs?: number | null;
  decodedDurationMs?: number | null;
  // Tail facet: true when the analyzer placed the tail window from the
  // `tailWindow` it was sent (it then ends where the music stops: tail v2, or
  // v3 when its outro carries the loudness curve — facets.placedTailVersion).
  tailPlaced?: boolean;
  // Why a placed tail has no loudness curve, when the analyzer could make one
  // and had none to give: its own reason, or 'rejected' for one this
  // controller's parser refuses. null for an analyzer that cannot make the
  // curve (it says nothing): that tail waits for one that can.
  tailCurveUnavailable?: string | null;
}

// Settled-without-a-curve reason for a tail answer: the worker's own, or
// 'rejected' when it sent a curve parseOutro would not keep.
function tailCurveUnavailableOf(rawOutro: unknown, outro: OutroInfo | null, said: unknown): string | null {
  if (outro?.loudnessCurve) return null;
  if ((rawOutro as Record<string, unknown> | null)?.loudnessCurve != null) return 'rejected';
  return typeof said === 'string' ? said : null;
}

// The outgoing track's measured ending. Timestamps are absolute ms.
export interface OutroInfo {
  startMs: number;             // where the wind-down starts
  ending: 'fade' | 'cold';     // fades to silence vs ends at level
  lufs: number | null;         // integrated loudness of the tail (BS.1770)
  bpm: number | null;          // tail tempo (outros drift/ritard vs the lead)
  beats: number[] | null;
  bars: number[] | null;
  gridProvenance?: BeatGridProvenance | null;
  // Tail vocal spans. [] = analysed instrumental tail; the key must be OMITTED
  // (not null) when detection didn't run — outro_json is the JSON.stringify of
  // this object and the vocal backfill probes the raw text for '"vocalRanges"'.
  vocalRanges?: Section[];
  // Short-term loudness of the tail window (tail v3, music/loudness-curve.ts).
  // Omitted when not measured (an analyzer without pyloudnorm) or malformed.
  loudnessCurve?: LoudnessCurve;
}

function parseFinite(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

// Non-negative whole ms, or null. A negative/non-finite value is a broken
// measurement, not a zero-length gap, so it reads as "trim nothing".
function parseSilenceMs(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return null;
  return Math.round(v);
}

// Drops malformed/zero-length spans.
function coerceSpans(v: unknown): Section[] {
  if (!Array.isArray(v)) return [];
  const out: Section[] = [];
  for (const s of v as Record<string, unknown>[]) {
    const startMs = parseFinite(s?.startMs);
    const endMs = parseFinite(s?.endMs);
    if (startMs == null || endMs == null || endMs <= startMs) continue;
    const kind = typeof s?.kind === 'string' ? s.kind : undefined;
    out.push(kind ? { startMs, endMs, kind } : { startMs, endMs });
  }
  return out;
}

// Empty collapses to null ("no structure").
function parseSections(v: unknown): Section[] | null {
  if (!Array.isArray(v)) return null;
  const out = coerceSpans(v);
  return out.length ? out : null;
}

// Preserves an empty array: [] (analysed instrumental) is distinct from null.
function parseVocalRanges(v: unknown): Section[] | null {
  if (!Array.isArray(v)) return null;
  return coerceSpans(v);
}

// Drops malformed spans, empty → null.
function parseKeyRanges(v: unknown): KeyRange[] | null {
  if (!Array.isArray(v)) return null;
  const out: KeyRange[] = [];
  for (const s of v as Record<string, unknown>[]) {
    const startMs = parseFinite(s?.startMs);
    const endMs = parseFinite(s?.endMs);
    const tonic = s?.tonic;
    const mode = s?.mode;
    if (startMs == null || endMs == null || endMs <= startMs) continue;
    if (typeof tonic !== 'string' || (mode !== 'major' && mode !== 'minor')) continue;
    out.push({ startMs, endMs, tonic, mode });
  }
  return out.length ? out : null;
}

// ms timestamps → finite number[], empty → null.
function parseMsList(v: unknown): number[] | null {
  if (!Array.isArray(v)) return null;
  const out: number[] = [];
  for (const x of v) if (typeof x === 'number' && Number.isFinite(x)) out.push(x);
  return out.length ? out : null;
}

// Drops malformed spans, empty → null.
function parsePaceCurve(v: unknown): PaceSpan[] | null {
  if (!Array.isArray(v)) return null;
  const out: PaceSpan[] = [];
  for (const s of v as Record<string, unknown>[]) {
    const startMs = parseFinite(s?.startMs);
    const endMs = parseFinite(s?.endMs);
    const value = parseFinite(s?.value);
    if (startMs == null || endMs == null || value == null || endMs <= startMs) continue;
    out.push({ startMs, endMs, value });
  }
  return out.length ? out : null;
}

// startMs + a valid ending are required; everything else is optional.
function parseOutro(v: unknown): OutroInfo | null {
  const o = v as Record<string, unknown>;
  const startMs = parseFinite(o?.startMs);
  const ending = o?.ending;
  if (startMs == null || startMs < 0 || (ending !== 'fade' && ending !== 'cold')) return null;
  // Omit the key when not computed, so outro_json never carries a bare
  // "vocalRanges" for the backfill probe.
  const vocalRanges = parseVocalRanges(o?.vocalRanges);
  const loudnessCurve = parseLoudnessCurve(o?.loudnessCurve);
  const gridProvenance = parseBeatGridProvenance(o?.gridProvenance);
  return {
    startMs: Math.round(startMs),
    ending,
    lufs: parseFinite(o?.lufs),
    bpm: parseFinite(o?.bpm),
    beats: parseMsList(o?.beats),
    bars: parseMsList(o?.bars),
    ...(vocalRanges !== null ? { vocalRanges } : {}),
    ...(loudnessCurve ? { loudnessCurve } : {}),
    ...(gridProvenance ? { gridProvenance } : {}),
  };
}

// Clean number[] or null — a malformed array must not reach
// upsertTrackAudioVector.
function parseAudioEmbedding(v: unknown): number[] | null {
  if (!Array.isArray(v) || v.length === 0) return null;
  const out: number[] = [];
  for (const x of v) {
    if (typeof x !== 'number' || !Number.isFinite(x)) return null;
    out.push(x);
  }
  return out;
}

// Mirrors ANALYZE_MAX_BYTES in the Python worker so both fetch paths read the
// same envelope. Via envInt, never parseInt: a NaN disables the cap and flags
// every download incomplete (#1549).
const ANALYZE_MAX_BYTES = envInt('ANALYZE_MAX_BYTES', 12 * 1024 * 1024, { min: 1 });
// Staging dir for pre-fetched audio, under the shared state dir so the path the
// controller writes resolves to the same file inside the sidecar.
const ANALYZE_TMP_DIR = `${config.stateRoot}/analyze-tmp`;

function localConfigured(): boolean {
  const { python, workerScript } = config.analyzer;
  return !!python && existsSync(python) && existsSync(workerScript);
}

// A line of JSON from the stdio worker, or the sidecar's /analyze body — same
// payload; ready/fatal/id are worker-only.
type WorkerFacetAnswer = { status?: string; reason?: string; data?: WorkerMessage };

interface WorkerMessage {
  id?: string;
  ok?: boolean;
  ready?: boolean;
  fatal?: boolean;
  error?: string;
  // Ready-line capability flags (find_spec probes, no model load); the sidecar
  // surfaces the same fields via /health.
  audio_embedding_capable?: boolean;
  vocal_activity_capable?: boolean;
  tail_vocal_capable?: boolean;
  text_embedding_capable?: boolean;
  // Facet protocol (version signal): {"facets": [...]} requests. Absent on
  // workers that predate it.
  facets_capable?: boolean;
  // Whole-file facets (loudness v2, edges): the worker has ffmpeg. Absent on
  // workers that predate them.
  whole_file_capable?: boolean;
  // Whole-file loudness answers carry `loudness_curve`. Absent on workers
  // that predate it.
  loudness_curve_capable?: boolean;
  // Whole-file loudness answers carry `fine_levels` (loudness v3). Absent on
  // workers that predate them.
  fine_levels_capable?: boolean;
  // Tail answers carry the tail's short-term loudness curve (tail v3). Absent
  // on workers that predate it.
  tail_loudness_curve_capable?: boolean;
  // The `bar_structure` request. Absent on workers that predate it.
  bar_structure_capable?: boolean;
  loudness_curve?: unknown;
  loudness_curve_unavailable?: unknown;
  fine_levels?: unknown;
  fine_levels_unavailable?: unknown;
  loudness_version?: unknown;
  sample_peak_db?: unknown;
  lra_lu?: unknown;
  edge_lead_ms?: unknown;
  edge_tail_ms?: unknown;
  decoded_duration_ms?: unknown;
  tail_window?: unknown;
  tail_curve_unavailable?: unknown;
  // Facet-shape answer.
  facets?: Record<string, WorkerFacetAnswer>;
  whole_beat_grid?: unknown;
  stem_beats_cues?: unknown;
  half_bar_drop?: unknown;
  bar_structure?: unknown;
  stem_beats_window?: unknown;
  stem_beats_audition?: unknown;
  beat_grid_source?: unknown;
  beat_grid_device?: 'cpu' | 'gpu';
  beat_grid_fallback_reason?: string | null;
  source?: Record<string, unknown>;
  // Capabilities advertised at ready but lost when the model was asked to load.
  // Rides on EVERY message: the failure it exists for answers ok=true with the
  // field absent.
  capability_loss?: Record<string, string>;
  bpm?: number | null;
  key?: string | null;
  intro_ms?: number | null;
  confidence?: number | null;
  loudness_lufs?: unknown;
  peak_db?: unknown;
  sections?: unknown;
  vocal_ranges?: unknown;
  pace_curve?: unknown;
  beats?: unknown;
  bars?: unknown;
  grid_provenance?: unknown;
  key_ranges?: unknown;
  audio_embedding?: unknown;
  outro?: unknown;
  lead_silence_ms?: unknown;
  tail_silence_ms?: unknown;
  tail_start_ms?: unknown;
  stems_cached?: boolean;
  tail_stems_landed?: boolean;
  text_embeddings?: unknown;
  // render_transition op fields
  path?: string;
  blend_start_sec?: number;
  in_cue_sec?: number;
  clip_sec?: number;
  outgoing_drums_fade_start_sec?: number;
  incoming_drums_at_sec?: number;
  outgoing_drum_loop_start_sec?: number;
  outgoing_drum_loop_end_sec?: number;
  gains_db?: unknown;
  // The clip verifier's reading (clip_qa.py), parsed by clipQaFromWire.
  qa?: unknown;
}

// `worker` is the process the request line was written to: only that worker's
// exit fails it, never a later one's.
type Pending = {
  resolve: (m: WorkerMessage) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
  worker: ChildProcessWithoutNullStreams | null;
};

let proc: ChildProcessWithoutNullStreams | null = null;
let ready = false;
let booting: Promise<void> | null = null;
let buffer = '';
let reqSeq = 0;
const pending = new Map<string, Pending>();

// Local-backend capability flags, mirroring the sidecar's /health fields. Set
// from the worker's ready line (authoritative) or the one-shot find_spec probe
// below. null = not yet known.
let _localAudioCapable: boolean | null = null;
let _localVocalCapable: boolean | null = null;
let _localTailVocalCapable: boolean | null = null;
let _localFacetsCapable: boolean | null = null;
let _localWholeFileCapable: boolean | null = null;
let _localLoudnessCurveCapable: boolean | null = null;
let _localFineLevelsCapable: boolean | null = null;
let _localTailCurveCapable: boolean | null = null;
let _localBarStructureCapable = false;
let _localTextCapable: boolean | null = null;
// Local twins of _sidecarAudioError / _sidecarVocalError — see there.
let _localAudioError: string | null = null;
let _localVocalError: string | null = null;

// A reported failure beats the ready line's find_spec probe, and is applied
// downward only.
function noteLocalCapabilityLoss(msg: WorkerMessage): void {
  const lost = msg.capability_loss;
  if (!lost || typeof lost !== 'object') return;
  if (typeof lost.audio_embedding === 'string') {
    if (_localAudioError !== lost.audio_embedding) {
      console.error(`[analyze] audio embeddings unavailable: ${lost.audio_embedding}`);
    }
    _localAudioError = lost.audio_embedding;
    _localAudioCapable = false;
    // The text tower rides CLAP's load, so it goes down with it.
    _localTextCapable = false;
  }
  if (typeof lost.vocal_activity === 'string') {
    if (_localVocalError !== lost.vocal_activity) {
      console.error(`[analyze] vocal activity unavailable: ${lost.vocal_activity}`);
    }
    _localVocalError = lost.vocal_activity;
    _localVocalCapable = false;
    // Tail ranges are the same Demucs separation over the outro window.
    _localTailVocalCapable = false;
  }
}

// Clears the module's worker state only while `p` is still the current
// worker. shutdown() lets a request spawn a replacement before the old
// worker's last events land, and those must never clear the replacement.
function clearIfCurrent(p: ChildProcessWithoutNullStreams): void {
  if (proc !== p) return;
  ready = false; proc = null; booting = null;
}

function startWorker(): Promise<void> {
  if (booting) return booting;
  booting = new Promise<void>((resolve, reject) => {
    const p = spawn(config.analyzer.python, [config.analyzer.workerScript], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ANALYZE_SECONDS: String(config.analyzer.seconds) },
    });
    proc = p;
    const readyTimer = setTimeout(() => reject(new Error('analyze worker ready timeout')), 60_000);

    p.stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let msg: WorkerMessage;
        try { msg = JSON.parse(line); } catch { continue; }
        // A ready line read after shutdown() stopped this worker must not
        // mark the module ready with no current worker: every later request
        // would skip startWorker() and wait out its timeout. Its own boot
        // fails instead.
        if (msg.ready && proc !== p) {
          clearTimeout(readyTimer);
          reject(new Error('analyze worker stopped before it was ready'));
          continue;
        }
        if (msg.ready) {
          ready = true;
          // The ready line overwrites, except where a model was already seen
          // failing to load: a respawned worker announces a clean find_spec
          // probe, and raising the flag back to true re-widens the backfill to
          // the same doomed track set every pass.
          if (typeof msg.audio_embedding_capable === 'boolean' && _localAudioError === null) _localAudioCapable = msg.audio_embedding_capable;
          if (typeof msg.vocal_activity_capable === 'boolean' && _localVocalError === null) _localVocalCapable = msg.vocal_activity_capable;
          if (typeof msg.tail_vocal_capable === 'boolean' && _localVocalError === null) _localTailVocalCapable = msg.tail_vocal_capable;
          if (typeof msg.text_embedding_capable === 'boolean' && _localAudioError === null) _localTextCapable = msg.text_embedding_capable;
          _localFacetsCapable = msg.facets_capable === true;
          _localWholeFileCapable = typeof msg.whole_file_capable === 'boolean' ? msg.whole_file_capable : null;
          _localLoudnessCurveCapable = typeof msg.loudness_curve_capable === 'boolean' ? msg.loudness_curve_capable : null;
          _localFineLevelsCapable = typeof msg.fine_levels_capable === 'boolean' ? msg.fine_levels_capable : null;
          _localTailCurveCapable = typeof msg.tail_loudness_curve_capable === 'boolean' ? msg.tail_loudness_curve_capable : null;
          _localBarStructureCapable = msg.bar_structure_capable === true;
        }
        // After the ready assignments, so a reported loss always wins.
        noteLocalCapabilityLoss(msg);
        if (msg.ready) {
          clearTimeout(readyTimer);
          resolve();
          continue;
        }
        if (msg.fatal) { clearTimeout(readyTimer); reject(new Error(msg.error || 'analyze worker fatal')); continue; }
        const waiter = pending.get(msg.id!);
        if (!waiter) continue;
        clearTimeout(waiter.timer);
        pending.delete(msg.id!);
        if (msg.ok) waiter.resolve(msg);
        else waiter.reject(new Error(msg.error || 'analyze failed'));
      }
    });
    p.stderr.on('data', (c: Buffer) => {
      const t = c.toString('utf8').trimEnd();
      if (t) console.error(`[analyze] ${t}`);
    });
    stopWorkerOnStdinError(p, 'analyze');
    // A spawn that never starts (an interpreter that is not executable) emits
    // 'error' and no 'exit', and an unheard 'error' event crashes the
    // controller (#2711). Clear this worker's state as an exit would, so the
    // next request spawns afresh instead of reusing a boot that never ends.
    p.on('error', (err: Error) => {
      if (p.pid !== undefined) {
        console.error(`[analyze] worker error: ${err.message}`);
        return;
      }
      console.error(`[analyze] worker spawn failed: ${err.message}`);
      clearTimeout(readyTimer);
      clearIfCurrent(p);
      reject(err);
    });
    // Only this worker's own state and requests. shutdown() lets a request
    // spawn a replacement before the old worker's exit lands, and clearing the
    // module state then orphaned the replacement and failed its requests.
    p.on('exit', (code, signal) => {
      clearIfCurrent(p);
      const err = new Error(`analyze worker exited (${code ?? signal})`);
      // A worker gone during its boot (an exit with no fatal line, or
      // shutdown() mid-boot) fails its boot now, not at the ready timeout.
      // After ready the boot has settled and this changes nothing.
      clearTimeout(readyTimer);
      reject(err);
      for (const [id, waiter] of pending) {
        if (waiter.worker !== p) continue;
        clearTimeout(waiter.timer);
        pending.delete(id);
        waiter.reject(err);
      }
    });
  });
  return booting;
}

// Per-request analysis options. Snake-cased keys are wire-named: both backends
// spread opts verbatim into the worker request.
export interface AnalyzeRequestOpts {
  // Force a lazy CLAP load even when the backend's env doesn't enable it.
  // Omitted → the backend's env-driven default.
  embed?: boolean;
  // Same, for a lazy Demucs load for vocal-activity ranges.
  vocal?: boolean;
  // Whether the handed-over `path` holds the COMPLETE file; false vetoes outro
  // analysis. Omitted on the url path: the backend's own fetch decides.
  complete?: boolean;
  // Stem-cache target dir on the shared volume; implies the Demucs separation
  // even without `vocal`.
  stems_dir?: string;
  stem_cache_gate?: string;
  // Write stems only if the stems root (the parent of stems_dir) carries the
  // `.subwave-stems` marker (music/stem-cache.ts). Lets an analyzer on another
  // machine refuse to write into its own unmounted share; an older backend
  // ignores the field.
  stems_require_marker?: boolean;
  // The library's size for the file (tracks.file_size), set with stems_dir by
  // withStemSource, never by a caller: the stamp the worker writes beside the
  // stems (#2238). An older backend ignores it.
  source_size?: number;
  // Baseline analysis is already current; compute only the CLAP vector.
  embedding_only?: boolean;
  // Where the music stops (from the stored edges): the tail window ends there.
  // `stream_url` is what the worker decodes that window from when the staged
  // copy cannot prove it reaches it. Both from flatTailOpts().
  tail_window?: { end_ms: number; duration_ms: number };
  stream_url?: string;
}

// The flat request's tail placement for a track, or nothing when its edges
// are not stored (the end-of-file window, as before).
export function flatTailOpts(songId: string, tw: TailWindow | null): Pick<AnalyzeRequestOpts, 'tail_window' | 'stream_url'> {
  if (!tw) return {};
  return { tail_window: { end_ms: tw.endMs, duration_ms: tw.durationMs }, stream_url: subsonic.getRawStreamUrl(songId) };
}

// The flat field names (worker message, sidecar body, facet `data`) mapped to
// an AnalysisResult; absent fields read null.
function toAnalysisResult(msg: WorkerMessage): AnalysisResult {
  const curve = msg.loudness_curve == null ? null : parseWholeLoudnessCurve(msg.loudness_curve);
  const fine = msg.fine_levels == null ? null : parseFineLevels(msg.fine_levels);
  const outro = parseOutro(msg.outro);
  return {
          bpm: msg.bpm ?? null,
          musicalKey: msg.key ?? null,
          introMs: msg.intro_ms ?? null,
          confidence: msg.confidence ?? null,
          loudnessLufs: parseFinite(msg.loudness_lufs),
          peakDb: parseFinite(msg.peak_db),
          sections: parseSections(msg.sections),
          vocalRanges: parseVocalRanges(msg.vocal_ranges),
          paceCurve: parsePaceCurve(msg.pace_curve),
          beats: parseMsList(msg.beats),
          bars: parseMsList(msg.bars),
          gridProvenance: parseBeatGridProvenance(msg.grid_provenance),
          keyRanges: parseKeyRanges(msg.key_ranges),
          audioEmbedding: parseAudioEmbedding(msg.audio_embedding),
          outro,
          leadSilenceMs: parseSilenceMs(msg.lead_silence_ms),
          tailSilenceMs: parseSilenceMs(msg.tail_silence_ms),
          tailStartMs: parseSilenceMs(msg.tail_start_ms),
          stemsCached: typeof msg.stems_cached === 'boolean' ? msg.stems_cached : null,
          tailStemsLanded: typeof msg.tail_stems_landed === 'boolean' ? msg.tail_stems_landed : null,
          loudnessVersion: parseFinite(msg.loudness_version),
          samplePeakDb: parseFinite(msg.sample_peak_db),
          loudnessRangeLu: parseFinite(msg.lra_lu),
          wholeLoudnessCurve: curve,
          loudnessCurveUnavailable: curve ? null
            : msg.loudness_curve != null ? 'rejected'
            : typeof msg.loudness_curve_unavailable === 'string' ? msg.loudness_curve_unavailable : null,
          fineLevels: fine,
          fineLevelsUnavailable: fine ? null
            : msg.fine_levels != null ? 'rejected'
            : typeof msg.fine_levels_unavailable === 'string' ? msg.fine_levels_unavailable : null,
          edgeLeadMs: parseSilenceMs(msg.edge_lead_ms),
          edgeTailMs: parseSilenceMs(msg.edge_tail_ms),
          decodedDurationMs: parseSilenceMs(msg.decoded_duration_ms),
          tailPlaced: msg.tail_window === 'edges',
          tailCurveUnavailable: tailCurveUnavailableOf(msg.outro, outro, msg.tail_curve_unavailable),
  };
}

// Carries either `url` (worker downloads) or `path` (already-local).
function localRequest(req: ({ url: string } | { path: string }) & AnalyzeRequestOpts): Promise<AnalysisResult> {
  return localRequestRaw(req, analyzeRequestTimeoutMs(req)).then(toAnalysisResult);
}

// The worker's raw answer (flat or facet shape), for the facet protocol.
function localRequestRaw(req: object, timeoutMs = config.analyzer.requestTimeoutMs): Promise<WorkerMessage> {
  const id = `a${++reqSeq}`;
  return new Promise<WorkerMessage>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('analyze request timed out'));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer, worker: proc });
    proc?.stdin.write(JSON.stringify({ id, ...req }) + '\n');
  });
}

// The same find_spec checks the worker runs before its ready line (keep the
// module lists in sync with analyze_worker.py), in a throwaway `python -c` so
// the doctor can answer without booting the resident worker. Fills only
// still-null flags: a booted worker's ready line is authoritative.
// `whole_file`, `loudness_curve` and `fine_levels` are the worker's own ffmpeg test: without
// them the whole-file slice planned before the regular pass started the worker
// saw "unknown" and planned nothing, so a new track's tail was read before its
// edges existed (#2482).
const LOCAL_CAPABILITY_PROBE = [
  'import importlib.util as u, json, shutil',
  'h = lambda *m: all(u.find_spec(x) is not None for x in m)',
  'f = shutil.which("ffmpeg") is not None',
  'print(json.dumps({"audio": h("torch", "transformers"), "vocal": h("torch", "demucs"), "text": h("torch", "transformers"), "whole_file": f, "loudness_curve": f, "fine_levels": f}))',
].join('\n');

let _localProbe: Promise<void> | null = null;

function probeLocalCapabilities(): Promise<void> {
  if (_localProbe) return _localProbe;
  _localProbe = new Promise<void>((resolve) => {
    let out = '';
    const p = spawn(config.analyzer.python, ['-c', LOCAL_CAPABILITY_PROBE], { stdio: ['ignore', 'pipe', 'ignore'] });
    const timer = setTimeout(() => p.kill(), 15_000);
    p.stdout.on('data', (c: Buffer) => { out += c.toString('utf8'); });
    p.on('error', () => { clearTimeout(timer); _localProbe = null; resolve(); });
    p.on('close', () => {
      clearTimeout(timer);
      try {
        const caps = JSON.parse(out.trim()) as {
          audio?: boolean; vocal?: boolean; text?: boolean; whole_file?: boolean; loudness_curve?: boolean; fine_levels?: boolean;
        };
        if (_localAudioCapable === null && typeof caps.audio === 'boolean') _localAudioCapable = caps.audio;
        if (_localVocalCapable === null && typeof caps.vocal === 'boolean') _localVocalCapable = caps.vocal;
        // The worker ships with the controller, so tail-vocal is version-matched
        // to vocal.
        if (_localTailVocalCapable === null && typeof caps.vocal === 'boolean') _localTailVocalCapable = caps.vocal;
        if (_localTextCapable === null && typeof caps.text === 'boolean') _localTextCapable = caps.text;
        if (_localWholeFileCapable === null && typeof caps.whole_file === 'boolean') _localWholeFileCapable = caps.whole_file;
        if (_localLoudnessCurveCapable === null && typeof caps.loudness_curve === 'boolean') _localLoudnessCurveCapable = caps.loudness_curve;
        if (_localFineLevelsCapable === null && typeof caps.fine_levels === 'boolean') _localFineLevelsCapable = caps.fine_levels;
      } catch {
        _localProbe = null; // bad/empty output — stay unknown, allow retry
      }
      resolve();
    });
  });
  return _localProbe;
}

async function analyzeViaLocal(url: string, opts: AnalyzeRequestOpts = {}): Promise<AnalysisResult> {
  if (!ready) await startWorker();
  return localRequest({ url, ...opts });
}

async function analyzeViaLocalPath(path: string, opts: AnalyzeRequestOpts = {}): Promise<AnalysisResult> {
  if (!ready) await startWorker();
  return localRequest({ path, ...opts });
}

// Last sidecar /health read of each capability. null = unknown (not yet probed,
// or the field is absent on an old sidecar).
let _sidecarAudioCapable: boolean | null = null;
let _sidecarVocalCapable: boolean | null = null;
// Tail vocal ranges. Doubles as a worker-version signal: sidecars predating the
// feature never emit the field, so this stays null and the backfill widening
// (which requires === true) can't churn.
let _sidecarTailVocalCapable: boolean | null = null;
// Facet protocol (version signal; null on old sidecars).
let _sidecarFacetsCapable: boolean | null = null;
let _sidecarWholeFileCapable: boolean | null = null;
let _sidecarLoudnessCurveCapable: boolean | null = null;
let _sidecarFineLevelsCapable: boolean | null = null;
let _sidecarTailCurveCapable: boolean | null = null;
let _sidecarBarStructureCapable = false;
let _sidecarWholeFileConcurrency: number | null = null;
// The sidecar's analysis pool size (ANALYZE_CONCURRENCY); null on a sidecar
// that predates the field.
let _sidecarConcurrency: number | null = null;
// The CLAP TEXT tower (embed-text).
let _sidecarTextCapable: boolean | null = null;
// Why a capability is false, when the cause is a failed model load rather than
// a lean build. Sourced from /health only: the sidecar remembers the failure
// across its idle worker respawn, so a second write path could only disagree.
let _sidecarAudioError: string | null = null;
let _sidecarVocalError: string | null = null;
// Base URL that last reported the 'analyze' engine — what sidecarRequest POSTs
// to. Set by sidecarReachable; '' until a probe succeeds.
let _sidecarBase = '';

async function probeSidecar(url: string): Promise<boolean> {
  try {
    const res = await fetchWithTimeout(`${url}/health`, { timeoutMs: 5000, bodyDeadline: true, retryStaleSocket: true });
    if (!res.ok) return false;
    const body = (await res.json()) as {
      ok?: boolean;
      engines?: string[];
      analyze_audio_capable?: boolean | null;
      analyze_vocal_capable?: boolean | null;
      analyze_tail_vocal_capable?: boolean | null;
      analyze_text_capable?: boolean | null;
      analyze_facets_capable?: boolean | null;
      analyze_whole_file_capable?: boolean | null;
      analyze_loudness_curve_capable?: boolean | null;
      analyze_fine_levels_capable?: boolean | null;
      analyze_tail_loudness_curve_capable?: boolean | null;
      analyze_bar_structure_capable?: boolean | null;
      analyze_whole_file_concurrency?: number | null;
      analyze_concurrency?: number | null;
      analyze_audio_error?: string | null;
      analyze_vocal_error?: string | null;
    };
    const reachable = !!body.ok && Array.isArray(body.engines) && body.engines.includes('analyze');
    if (reachable) {
      _sidecarBase = url;
      _sidecarAudioCapable = typeof body.analyze_audio_capable === 'boolean' ? body.analyze_audio_capable : null;
      _sidecarVocalCapable = typeof body.analyze_vocal_capable === 'boolean' ? body.analyze_vocal_capable : null;
      _sidecarTailVocalCapable = typeof body.analyze_tail_vocal_capable === 'boolean' ? body.analyze_tail_vocal_capable : null;
      _sidecarFacetsCapable = typeof body.analyze_facets_capable === 'boolean' ? body.analyze_facets_capable : null;
      _sidecarWholeFileCapable = typeof body.analyze_whole_file_capable === 'boolean' ? body.analyze_whole_file_capable : null;
      _sidecarLoudnessCurveCapable = typeof body.analyze_loudness_curve_capable === 'boolean' ? body.analyze_loudness_curve_capable : null;
      _sidecarFineLevelsCapable = typeof body.analyze_fine_levels_capable === 'boolean' ? body.analyze_fine_levels_capable : null;
      _sidecarTailCurveCapable = typeof body.analyze_tail_loudness_curve_capable === 'boolean' ? body.analyze_tail_loudness_curve_capable : null;
      _sidecarBarStructureCapable = body.analyze_bar_structure_capable === true;
      _sidecarWholeFileConcurrency = Number.isInteger(body.analyze_whole_file_concurrency) && (body.analyze_whole_file_concurrency as number) > 0
        ? (body.analyze_whole_file_concurrency as number) : null;
      _sidecarConcurrency = Number.isInteger(body.analyze_concurrency) && (body.analyze_concurrency as number) > 0
        ? (body.analyze_concurrency as number) : null;
      _sidecarTextCapable = typeof body.analyze_text_capable === 'boolean' ? body.analyze_text_capable : null;
      _sidecarAudioError = typeof body.analyze_audio_error === 'string' ? body.analyze_audio_error : null;
      _sidecarVocalError = typeof body.analyze_vocal_error === 'string' ? body.analyze_vocal_error : null;
    }
    return reachable;
  } catch {
    return false;
  }
}

// Stop at the first configured candidate advertising the 'analyze' engine.
async function sidecarReachable(): Promise<boolean> {
  for (const url of config.analyzer.urls) {
    if (await probeSidecar(url)) return true;
  }
  return false;
}

class AnalyzerPathUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AnalyzerPathUnavailableError';
  }
}

async function sidecarFailure(res: Response): Promise<never> {
  const raw = await res.text().catch(() => '');
  let detail: unknown = null;
  try {
    detail = JSON.parse(raw)?.detail;
  } catch {
    // Non-JSON responses retain the previous status + raw-body error shape.
  }
  if (
    res.status === 422
    && detail != null
    && typeof detail === 'object'
    && (detail as Record<string, unknown>).code === 'path_unavailable'
  ) {
    const message = (detail as Record<string, unknown>).message;
    throw new AnalyzerPathUnavailableError(
      typeof message === 'string' ? message : 'analyzer cannot read controller path',
    );
  }
  const message = typeof detail === 'string' ? detail : raw;
  throw new Error(`analyze sidecar ${res.status}: ${message}`);
}

async function sidecarRequest(body: ({ url: string } | { path: string }) & AnalyzeRequestOpts): Promise<AnalysisResult> {
  const base = _sidecarBase;
  const res = await fetchWithTimeout(`${base}/analyze`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    timeoutMs: analyzeRequestTimeoutMs(body),
    bodyDeadline: true,
    retryStaleSocket: true,
  });
  if (!res.ok) return sidecarFailure(res);
  const resBody = (await res.json()) as WorkerMessage;
  if (!resBody.ok) throw new Error(resBody.error || 'analysis failed');
  const outro = parseOutro(resBody.outro);
  return {
    bpm: resBody.bpm ?? null,
    musicalKey: resBody.key ?? null,
    introMs: resBody.intro_ms ?? null,
    confidence: resBody.confidence ?? null,
    loudnessLufs: parseFinite(resBody.loudness_lufs),
    peakDb: parseFinite(resBody.peak_db),
    sections: parseSections(resBody.sections),
    vocalRanges: parseVocalRanges(resBody.vocal_ranges),
    paceCurve: parsePaceCurve(resBody.pace_curve),
    beats: parseMsList(resBody.beats),
    bars: parseMsList(resBody.bars),
    gridProvenance: parseBeatGridProvenance(resBody.grid_provenance),
    keyRanges: parseKeyRanges(resBody.key_ranges),
    audioEmbedding: parseAudioEmbedding(resBody.audio_embedding),
    outro,
    leadSilenceMs: parseSilenceMs(resBody.lead_silence_ms),
    tailSilenceMs: parseSilenceMs(resBody.tail_silence_ms),
    tailStartMs: parseSilenceMs(resBody.tail_start_ms),
    stemsCached: typeof resBody.stems_cached === 'boolean' ? resBody.stems_cached : null,
    tailStemsLanded: typeof resBody.tail_stems_landed === 'boolean' ? resBody.tail_stems_landed : null,
    tailPlaced: resBody.tail_window === 'edges',
    tailCurveUnavailable: tailCurveUnavailableOf(resBody.outro, outro, resBody.tail_curve_unavailable),
  };
}

function analyzeViaSidecar(url: string, opts: AnalyzeRequestOpts = {}): Promise<AnalysisResult> {
  return sidecarRequest({ url, ...opts });
}

function analyzeViaSidecarPath(path: string, opts: AnalyzeRequestOpts = {}): Promise<AnalysisResult> {
  return sidecarRequest({ path, ...opts });
}

let _backend: 'sidecar' | 'local' | null = null;
// When the last MISS was resolved, or 0 for "never asked".
let _missAt = 0;

// Sidecar advertising 'analyze', else a configured local venv, else none. A HIT
// is cached for the process lifetime, a MISS only for
// config.analyzer.missProbeIntervalMs: an unreachable host costs a 5s probe per
// candidate per call, but the analyzer container may come up after the controller.
export async function resolveBackend(): Promise<'sidecar' | 'local' | null> {
  if (_backend) return _backend;
  if (_missAt && Date.now() - _missAt < config.analyzer.missProbeIntervalMs) return null;
  if (await sidecarReachable()) { _backend = 'sidecar'; return _backend; }
  if (localConfigured()) { _backend = 'local'; return _backend; }
  _missAt = Date.now();
  return null;
}

// Forget a cached miss so the next resolveBackend() probes again. For tests and
// operator actions that could have just started a backend — never a read path.
export function _resetBackendCacheForTests(): void {
  _backend = null;
  _missAt = 0;
}

export async function isAvailable(): Promise<boolean> {
  return (await resolveBackend()) !== null;
}

export function backendLabel(): string {
  return _backend || 'none';
}

// null = unknown (not yet probed); false = built without the CLAP stack, which
// the admin UI turns into a "switch to the heavy image" warning.
export function audioEmbeddingAvailable(): boolean | null {
  if (_backend === 'sidecar') return _sidecarAudioCapable;
  if (_backend === 'local') return _localAudioCapable;
  return null;
}

// Demucs vocal-activity ranges. Same semantics as audioEmbeddingAvailable.
export function vocalActivityAvailable(): boolean | null {
  if (_backend === 'sidecar') return _sidecarVocalCapable;
  if (_backend === 'local') return _localVocalCapable;
  return null;
}

// Why the CLAP capability is false, when the cause is a model that failed to
// load rather than an image built without it (null in every other case).
export function audioEmbeddingError(): string | null {
  if (_backend === 'sidecar') return _sidecarAudioError;
  if (_backend === 'local') return _localAudioError;
  return null;
}

// Demucs twin of audioEmbeddingError.
export function vocalActivityError(): string | null {
  if (_backend === 'sidecar') return _sidecarVocalError;
  if (_backend === 'local') return _localVocalError;
  return null;
}

// Backends predating the feature never report it, so consumers must treat only
// `=== true` as capable.
// The whole-file facets (loudness v2, edges): the backend's worker has
// ffmpeg. null = unknown (not probed, or a backend that predates them).
export function wholeFileAvailable(): boolean | null {
  if (_backend === 'sidecar') return _sidecarWholeFileCapable;
  if (_backend === 'local') return _localWholeFileCapable;
  return null;
}

// Whole-file loudness answers carry the short-term curve. A v2 figure stored
// without one is re-planned only on `=== true`: an analyzer that predates the
// curve would answer without it again, every run.
export function loudnessCurveAvailable(): boolean | null {
  if (_backend === 'sidecar') return _sidecarLoudnessCurveCapable;
  if (_backend === 'local') return _localLoudnessCurveCapable;
  return null;
}

// Whole-file loudness answers carry the 25 ms levels (loudness v3). The same
// `=== true` rule as the curve, for a figure stored without them (`no-fine`).
export function fineLevelsAvailable(): boolean | null {
  if (_backend === 'sidecar') return _sidecarFineLevelsCapable;
  if (_backend === 'local') return _localFineLevelsCapable;
  return null;
}

// Tail answers carry the tail's short-term loudness curve (tail v3,
// pyloudnorm). A placed tail stored without one is re-planned only on
// `=== true`: an analyzer that cannot add it would answer without it again,
// every run (acoustics-plan, `no-curve`).
export function tailLoudnessCurveAvailable(): boolean | null {
  if (_backend === 'sidecar') return _sidecarTailCurveCapable;
  if (_backend === 'local') return _localTailCurveCapable;
  return null;
}

// Can this analyzer take the regular run's automatic tail retake (#2482)?
// true: it speaks the facet protocol and knows placed tails, which it says by
// reporting the tail curve either way. false: it said otherwise (no facet
// protocol, an older one that would run a full analysis per track; or facets
// with no tail-curve answer, one that predates placement and would read the
// file's end again). null: not asked yet (no probe, or the local worker not
// started). Read from what is already known, never asking: the retake
// (analyze.ts tailRetakePlan) asks first, the Library count
// (library-overview.ts) reads it as it stands.
export function tailRetakeSupport(): boolean | null {
  const facets = _backend === 'sidecar' ? _sidecarFacetsCapable : _backend === 'local' ? _localFacetsCapable : null;
  if (facets == null) return null;
  return facets && tailLoudnessCurveAvailable() != null;
}

// How many whole-file requests the sidecar runs at once in its own lane.
// null = not advertised (local backend, or an older sidecar).
export function wholeFileConcurrency(): number | null {
  return _backend === 'sidecar' ? _sidecarWholeFileConcurrency : null;
}

// How many analysis workers the sidecar's pool holds (its ANALYZE_CONCURRENCY).
// null = not advertised (local backend, or a sidecar that predates the field).
export function sidecarConcurrency(): number | null {
  return _backend === 'sidecar' ? _sidecarConcurrency : null;
}

export function tailVocalAvailable(): boolean | null {
  if (_backend === 'sidecar') return _sidecarTailVocalCapable;
  if (_backend === 'local') return _localTailVocalCapable;
  return null;
}

// Re-read capability under a long-lived controller: the sidecar can be rebuilt
// with WITH_CLAP=1 while the controller stays up.
export async function refreshCapabilities(): Promise<void> {
  const backend = await resolveBackend();
  if (backend === 'sidecar') { await sidecarReachable(); return; }
  if (backend === 'local' && !ready) await probeLocalCapabilities();
}

// The CLAP text tower. Same semantics as audioEmbeddingAvailable.
export function textEmbeddingAvailable(): boolean | null {
  if (_backend === 'sidecar') return _sidecarTextCapable;
  if (_backend === 'local') return _localTextCapable;
  return null;
}

// One finite-valued vector per input text, all the same length. Anything less
// is "no text embedding this pass" — callers degrade, never throw.
function parseVectors(v: unknown, expected: number): number[][] | null {
  if (!Array.isArray(v) || v.length !== expected) return null;
  const out: number[][] = [];
  for (const row of v) {
    const vec = parseAudioEmbedding(row);
    if (!vec || (out.length && vec.length !== out[0].length)) return null;
    out.push(vec);
  }
  return out;
}

function localEmbedTexts(texts: string[], timeoutMs: number, signal?: AbortSignal): Promise<number[][] | null> {
  const id = `a${++reqSeq}`;
  return new Promise<number[][] | null>((resolve, reject) => {
    // A cancelled caller stops waiting at once. The worker still finishes the
    // line it was handed (stdin is already written); its answer finds no
    // waiter and is dropped.
    const onAbort = () => {
      clearTimeout(timer);
      pending.delete(id);
      reject(new Error('embed-text request cancelled'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      pending.delete(id);
      reject(new Error('embed-text request timed out'));
    }, timeoutMs);
    pending.set(id, {
      resolve: (msg: WorkerMessage) => {
        signal?.removeEventListener('abort', onAbort);
        resolve(parseVectors(msg.text_embeddings, texts.length));
      },
      reject: (err: Error) => {
        signal?.removeEventListener('abort', onAbort);
        reject(err);
      },
      timer,
      worker: proc,
    });
    signal?.addEventListener('abort', onAbort, { once: true });
    proc?.stdin.write(JSON.stringify({ id, texts }) + '\n');
  });
}

// A deadline that expired mid-request, as opposed to a refused connection or a
// capability 404/500.
export function isTimeoutError(err: unknown): boolean {
  const name = (err as { name?: unknown } | null)?.name;
  const message = (err as { message?: unknown } | null)?.message;
  return name === 'AbortError' || (typeof message === 'string' && message.includes('timed out'));
}

// An analyzer outage fails every embed call, and a tagger run makes hundreds:
// name the cause at most once per EMBED_WARN_EVERY_MS, then say how many more
// failed in between, so the log shows the outage without one line per track.
export const EMBED_WARN_EVERY_MS = 60_000;
const embedWarnings = warnLimiter(EMBED_WARN_EVERY_MS);

export function warnEmbedFailure(cause: string, now: number = Date.now()): boolean {
  return embedWarnings.warn(`[analyzer] text embedding failed: ${cause}`, now);
}

/** Test hook: forget the last warning. */
export function _resetEmbedWarningsForTests(): void {
  embedWarnings.reset();
}

// Embed texts through the CLAP text tower — 512-d L2-normalised vectors in the
// same space as stored track audio vectors, so cosine against them is
// meaningful. Returns null whenever the capability is absent; callers degrade,
// never throw. One retry on TIMEOUT only, since with the idle model release
// (#1204) a call can land on a cold worker whose CLAP reload eats the deadline;
// bulk callers pass `coldRetry: false`. `signal` is the caller's own deadline
// (a picker tool's abortSignal): an abort ends the call with null and is never
// retried.
export async function embedTexts(
  texts: string[],
  opts: { timeoutMs?: number; coldRetry?: boolean; signal?: AbortSignal } = {},
): Promise<number[][] | null> {
  if (texts.length === 0) return [];
  const { signal } = opts;
  if (signal?.aborted) return null;
  const timeoutMs = opts.timeoutMs ?? config.analyzer.requestTimeoutMs;
  const backend = await resolveBackend();
  if (!backend || signal?.aborted) return null;
  if (backend === 'sidecar' && _sidecarTextCapable === false) return null;
  const attempt = async (): Promise<number[][] | null> => {
    if (backend === 'sidecar') {
      const res = await fetchWithTimeout(`${_sidecarBase}/embed-text`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ texts }),
        timeoutMs,
        bodyDeadline: true,
        retryStaleSocket: true,
        ...(signal ? { signal } : {}),
      });
      // 404 = pre-text-tower sidecar, 500 = lean build; both mean "no text
      // embeddings", not an error worth surfacing per call.
      if (!res.ok) return null;
      const body = (await res.json()) as { ok?: boolean; embeddings?: unknown };
      return body?.ok ? parseVectors(body.embeddings, texts.length) : null;
    }
    if (!ready) await startWorker();
    if (signal?.aborted) return null;
    return await localEmbedTexts(texts, timeoutMs, signal);
  };
  // A failure still degrades to null, but names its cause once: a caller's
  // "text embedding failed" warning cannot see it.
  const failed = (err: unknown): null => {
    if (!signal?.aborted) warnEmbedFailure(describeFetchError(err));
    return null;
  };
  try {
    return await attempt();
  } catch (err) {
    if (opts.coldRetry === false || signal?.aborted || !isTimeoutError(err)) return failed(err);
    try {
      return await attempt();
    } catch (retryErr) {
      return failed(retryErr);
    }
  }
}

// What the stem-blend render op needs to align and mix — straight from
// library.db, the worker never re-detects. Wire-shaped (snake keys pass through
// verbatim). `gain_db` is the dB the station itself would apply to that side
// (music/loudness.ts) and is what the worker mixes with; `lufs` is the
// pre-#1240 input, kept so an older analyzer image still renders.
export interface RenderTransitionPayload {
  out: {
    stems_dir: string;
    duration_s: number; // tagged duration, advisory — tail alignment comes from the stems' tail-meta.json
    outro: { start_ms: number; bars: number[]; lufs?: number | null };
    gain_db?: number | null;
    lufs?: number | null;
  };
  in: {
    stems_dir: string;
    bars: number[];
    // The incoming grid's metre (music/bar-metre.ts), for the clip verifier's
    // kick readings only; absent, they are absent.
    beats_per_bar?: number | null;
    gain_db?: number | null;
    lufs?: number | null;
  };
  out_dir: string;
  clip_name: string;
  target_lufs?: number | null;
  stem_cache_gate?: string;
  // This request's own timeout: the worker's clip verifier spends only what
  // is left of it, so it can never make a render answer late. Set by
  // renderTransition.
  answer_within_ms?: number;
}

export interface RenderTransitionResult {
  path: string;
  blendStartSec: number; // absolute in the OUTGOING track — where the clip's first sample continues it
  inCueSec: number;      // absolute in the INCOMING track — where the clip's last sample reaches it
  // (the stamped liq_cue_out / liq_cue_in sit one seam overlap outside these:
  // broadcast/stem-seam.ts)
  clipSec: number;
  legacyTiming?: {
    outgoingDrumsFadeStartSec: number;
    incomingDrumsAtSec: number;
    outgoingDrumLoopStartSec: number;
    outgoingDrumLoopEndSec: number;
    gainsDb: [number, number];
  };
  // The clip verifier's reading (#2636 step 1, log only). Absent: not
  // measured (an older analyzer image, a verifier that failed or ran out of
  // time), never a failure.
  qa?: ClipQa;
}

// Mix a pre-rendered transition WAV from two tracks' cached stems. Returns null
// on ANY miss or failure — the caller falls back to a plain pair-aware
// crossfade. Needs only numpy+soundfile, so it works on the lean image as long
// as a heavy backend cached the stems earlier.
export async function renderTransition(
  payload: RenderTransitionPayload,
  opts: { timeoutMs?: number } = {},
): Promise<RenderTransitionResult | null> {
  const timeoutMs = opts.timeoutMs ?? config.analyzer.renderTimeoutMs;
  payload = { ...payload, stem_cache_gate: stemCacheGatePath, answer_within_ms: timeoutMs };
  const backend = await resolveBackend();
  if (!backend) return null;
  if (backend === 'sidecar') {
    try {
      const res = await fetchWithTimeout(`${_sidecarBase}/render-transition`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        timeoutMs,
        bodyDeadline: true,
        retryStaleSocket: true,
      });
      if (!res.ok) return null; // 404 = pre-render sidecar — silently no blend
      const body = (await res.json()) as WorkerMessage & { ok?: boolean };
      return coerceRenderResult(body);
    } catch {
      return null;
    }
  }
  try {
    if (!ready) await startWorker();
    return await localRenderTransition(payload, timeoutMs);
  } catch {
    return null;
  }
}

function coerceRenderResult(msg: WorkerMessage & { ok?: boolean }): RenderTransitionResult | null {
  if (!msg?.ok || typeof msg.path !== 'string') return null;
  const blendStartSec = parseFinite(msg.blend_start_sec);
  const inCueSec = parseFinite(msg.in_cue_sec);
  const clipSec = parseFinite(msg.clip_sec);
  if (blendStartSec == null || inCueSec == null || clipSec == null) return null;
  const outgoingDrumsFadeStartSec = parseFinite(msg.outgoing_drums_fade_start_sec);
  const incomingDrumsAtSec = parseFinite(msg.incoming_drums_at_sec);
  const outgoingDrumLoopStartSec = parseFinite(msg.outgoing_drum_loop_start_sec);
  const outgoingDrumLoopEndSec = parseFinite(msg.outgoing_drum_loop_end_sec);
  const gainsDb = Array.isArray(msg.gains_db) ? msg.gains_db.map(parseFinite) : [];
  const legacyTiming = outgoingDrumsFadeStartSec != null && incomingDrumsAtSec != null
    && outgoingDrumLoopStartSec != null && outgoingDrumLoopEndSec != null
    && gainsDb.length === 2 && gainsDb[0] != null && gainsDb[1] != null
    ? { outgoingDrumsFadeStartSec, incomingDrumsAtSec, outgoingDrumLoopStartSec, outgoingDrumLoopEndSec,
      gainsDb: [gainsDb[0], gainsDb[1]] as [number, number] }
    : undefined;
  const qa = clipQaFromWire(msg.qa);
  return { path: msg.path, blendStartSec, inCueSec, clipSec, ...(legacyTiming ? { legacyTiming } : {}), ...(qa ? { qa } : {}) };
}

function localRenderTransition(payload: RenderTransitionPayload, timeoutMs: number): Promise<RenderTransitionResult | null> {
  const id = `a${++reqSeq}`;
  return new Promise<RenderTransitionResult | null>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('render-transition request timed out'));
    }, timeoutMs);
    pending.set(id, {
      resolve: (msg: WorkerMessage) => resolve(coerceRenderResult({ ...msg, ok: true })),
      reject, // a worker {ok:false} rejects here — caller maps to null
      timer,
      worker: proc,
    });
    proc?.stdin.write(JSON.stringify({ id, op: 'render_transition', ...payload }) + '\n');
  });
}

// Analyse one track by id over the URL path (the backend fetches the audio).
// Throws on failure — the caller leaves the row NULL and retries next run.
// Stem provenance (#2238): a request that writes stems carries the library's
// size for the file, which the worker stamps on each window it writes
// (head-meta.json/tail-meta.json) and stem-cache.hasWindow checks against the
// row. The raw stream's bytes are the file, so this is the size even when the
// worker only holds a capped prefix (most lossless files) or cuts a placed
// tail from the stream, where it could not measure one itself. Unknown (no
// row size, no library open) sends nothing, and the worker falls back to what
// it can prove.
// One place, keyed on the song id, so no request path can leave it out.
function withStemSource<T extends { stems_dir?: string }>(songId: string, opts: T): T & { source_size?: number; stem_cache_gate?: string } {
  if (!opts.stems_dir) return opts;
  const size = getDb() ? trackFileSize(songId) : null;
  return { ...opts, ...(size != null ? { source_size: size } : {}), stem_cache_gate: stemCacheGatePath };
}

export async function analyze(songId: string, opts: AnalyzeRequestOpts = {}): Promise<AnalysisResult> {
  const backend = await resolveBackend();
  if (!backend) throw new Error('no analysis backend available');
  const url = subsonic.getRawStreamUrl(songId);
  const req = withStemSource(songId, opts);
  return backend === 'sidecar' ? analyzeViaSidecar(url, req) : analyzeViaLocal(url, req);
}

// Navidrome answers a request for a file missing on disk with an HTTP 200
// Subsonic error envelope, not audio. Typed so the analysis loop can tell it
// apart from a transient network failure and skip the url retry.
export class NonAudioResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NonAudioResponseError';
  }
}

// The human-readable message out of a Subsonic error envelope (JSON or the XML
// attribute form), else a trimmed snippet.
function subsonicErrorMessage(body: string): string {
  if (!body) return 'empty response';
  try {
    const j = JSON.parse(body);
    const msg = j?.['subsonic-response']?.error?.message;
    if (msg) return String(msg);
  } catch { /* not JSON — try the XML attribute form below */ }
  const m = body.match(/message="([^"]+)"/);
  return m ? m[1] : body.slice(0, 200).replace(/\s+/g, ' ').trim();
}

// Download a track's audio to a capped temp file on the shared state volume,
// ahead of the backend's compute so the fetch overlaps its DSP. `complete` is
// false when the cap truncated the file, which vetoes outro analysis. Throws on
// any error; the caller falls back to the url path for that one track.
export async function downloadCapped(
  songId: string,
): Promise<{ path: string; complete: boolean }> {
  mkdirSync(ANALYZE_TMP_DIR, { recursive: true });
  const dest = `${ANALYZE_TMP_DIR}/${encodeURIComponent(songId)}.audio`;
  const url = subsonic.getRawStreamUrl(songId);
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), config.analyzer.requestTimeoutMs);
  try {
    recordHttpAttempt('stream', 'analysis-download');
    const res = await fetch(url, {
      headers: { 'User-Agent': 'subwave-analyzer/1' },
      signal: ac.signal,
    });
    if (!res.ok || !res.body) {
      throw new Error(`download ${res.status}: ${await res.text().catch(() => '')}`);
    }
    // Catch the HTTP 200 Subsonic error envelope on content type; streamed to
    // disk as `.audio` it fails opaquely in the decoder instead.
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('json') || contentType.includes('xml') || contentType.startsWith('text/')) {
      const body = await res.text().catch(() => '');
      throw new NonAudioResponseError(
        `navidrome returned ${contentType || 'a non-audio response'}, not audio: ${subsonicErrorMessage(body)}`,
      );
    }
    // Must stay a capped async generator feeding pipeline: a `data` listener
    // alongside pipeline flips the web-backed Readable into flowing mode and
    // deadlocks every download.
    let read = 0;
    async function* capped() {
      for await (const chunk of res.body as AsyncIterable<Uint8Array>) {
        read += chunk.length;
        yield chunk;
        if (read >= ANALYZE_MAX_BYTES) return; // enough audio for the window
      }
    }
    await pipeline(capped(), createWriteStream(dest));
    if (read === 0) throw new Error('downloaded empty audio');
    // Backstop for the content-type guard: an envelope that slipped past the
    // headers is tiny and starts with '{' or '<'; real audio never does.
    if (read < 1024) {
      const head = readFileSync(dest);
      if (head[0] === 0x7b /* { */ || head[0] === 0x3c /* < */) {
        throw new NonAudioResponseError(
          `navidrome returned a ${read}-byte non-audio response: ${subsonicErrorMessage(head.toString('utf8'))}`,
        );
      }
    }
    // A read that hit the cap stopped early, so the tail is missing. Exactly
    // cap bytes counts as incomplete too: that only skips outro analysis,
    // never mis-measures it.
    return { path: dest, complete: read < ANALYZE_MAX_BYTES };
  } catch (err) {
    // Drop the staging file on every failure: createWriteStream truncates
    // `dest` into existence, and only the success path hands a path back for
    // the caller to clean up. Best-effort, so a failed cleanup cannot replace
    // the real error.
    await rm(dest, { force: true }).catch(() => {});
    throw err;
  } finally {
    clearTimeout(t);
  }
}

// Analyse from an already-local file on the shared volume (downloadCapped), so
// the backend skips its own fetch.
export async function analyzePath(localPath: string, opts: AnalyzeRequestOpts = {}): Promise<AnalysisResult> {
  const backend = await resolveBackend();
  if (!backend) throw new Error('no analysis backend available');
  return backend === 'sidecar' ? analyzeViaSidecarPath(localPath, opts) : analyzeViaLocalPath(localPath, opts);
}

let pathFallbackWarned = false;

// Prefer the shared-path handoff, degrading a sidecar that cannot see the
// controller's state mount to the URL input. Only the machine-readable
// path-unavailable response earns the retry; a decode/model failure must not be
// doubled. `complete` and `stems_dir` are dropped: neither is valid when the
// sidecar downloads its own copy.
export async function analyzePathWithUrlFallback(
  songId: string,
  localPath: string,
  opts: AnalyzeRequestOpts = {},
  // Told when the URL input was used instead, so the caller records where the
  // analysed audio really came from (facet source 'url', not the local copy's).
  onUrlFallback?: () => void,
): Promise<AnalysisResult> {
  try {
    return await analyzePath(localPath, withStemSource(songId, opts));
  } catch (err) {
    if (!(err instanceof AnalyzerPathUnavailableError)) throw err;
    if (!pathFallbackWarned) {
      pathFallbackWarned = true;
      console.error(
        '[analyze] analyzer cannot read controller staging paths; using URL downloads ' +
        '(slower, and stem caching still requires shared state)',
      );
    }
    const urlOpts = { ...opts };
    // The url input IS the stream; the placement still applies.
    delete urlOpts.stream_url;
    delete urlOpts.complete;
    delete urlOpts.stems_dir;
    delete urlOpts.stems_require_marker;
    delete urlOpts.source_size;
    onUrlFallback?.();
    return analyze(songId, urlOpts);
  }
}

// ---------------------------------------------------------------------------
// Facet protocol: ask the backend for named facets, each answered on its own
// (ok + data | unmeasurable | unavailable | failed + reason). Only sent when
// the backend advertises it; callers fall back to the flat request otherwise.
// ---------------------------------------------------------------------------

export type FacetName = 'head' | 'loudness' | 'tail' | 'clap' | 'vocal' | 'stems' | 'edges';
// Read off one decode of the WHOLE file (the stream URL, or a staged copy
// known to be complete), not the analysis windows.
const WHOLE_FILE_FACET_NAMES: readonly FacetName[] = ['loudness', 'edges'];
const readsWholeFile = (body: Record<string, unknown>) =>
  Array.isArray(body.facets) && body.facets.some(f => (WHOLE_FILE_FACET_NAMES as readonly unknown[]).includes(f));
// A placed tail window may be decoded from the stream URL (a capped copy cannot
// reach it), so it needs the URL and the whole-file timeout too.
const readsStream = (body: Record<string, unknown>) => readsWholeFile(body) || body.tail_window != null
  || (Array.isArray(body.facets) && body.facets.some(f => f === 'beat_grid' || f === 'beat_grid_source' || f === 'stem_beats_cues'
    || f === 'half_bar_drop' || f === 'bar_structure'));

// THE deadline of an analyze request, flat or facet, local worker or sidecar.
// One that may decode from the stream URL (readsStream: the whole-file facets,
// or a placed tail window) gets the whole-file deadline, which a caller's own
// deadline can only lengthen. That includes a complete local copy read in
// place: a damaged file's placed window falls back to an ffmpeg decode that
// counts samples from the start (analyze_worker.py _placed_tail). Any other
// request keeps the caller's deadline as given, shorter than the pass's
// included (a pick-time separation's own budget, and the tests that shorten
// it), else the pass's.
export function analyzeRequestTimeoutMs(body: object, callerTimeoutMs?: number): number {
  return readsStream(body as Record<string, unknown>)
    ? Math.max(config.analyzer.requestTimeoutMs, config.analyzer.wholeFileTimeoutMs, callerTimeoutMs ?? 0)
    : callerTimeoutMs ?? config.analyzer.requestTimeoutMs;
}
export type FacetAnswerStatus = 'ok' | 'unmeasurable' | 'unavailable' | 'failed';

export interface FacetAnswer {
  status: FacetAnswerStatus;
  reason: string | null;
  // The facet's data in AnalysisResult terms (only its own fields matter).
  result: AnalysisResult;
  // vocal: the outro's vocal ranges (absolute ms) when the tail was measured.
  tailVocalRanges: Section[] | null;
}

export interface FacetSourceInfo {
  kind: string; // 'path' | 'capped-download'
  durationS: number | null;
  complete: boolean | null;
}

export interface FacetAnalysis {
  facets: Partial<Record<FacetName, FacetAnswer>>;
  source: FacetSourceInfo;
}

// Where the music stops, from the stored edges: the tail window ends there
// instead of at the end of the file.
export interface TailWindow {
  endMs: number;
  durationMs: number;
}

// The facets the worker reads the tail window for: the tail itself, and the
// Demucs tail pass behind vocal (tail vocal ranges) and stems (tail stems),
// which separates that same window. A vocal- or stems-only request without the
// placement had the worker find the end on its own copy: on a capped download
// it never reached it, no tail vocals came back, and the vocal row stayed
// head-only, re-planned on every run.
const TAIL_WINDOW_FACETS: readonly FacetName[] = ['tail', 'vocal', 'stems'];
export const usesTailWindow = (facets: readonly string[]): boolean =>
  facets.some(f => (TAIL_WINDOW_FACETS as readonly string[]).includes(f));

// The placement the stored edges give, or null when they are unmeasured or
// leave nothing to place (a wholly silent file).
export function tailWindowFor(t: { edgeTailMs?: number | null; decodedDurationMs?: number | null } | null | undefined): TailWindow | null {
  const dur = t?.decodedDurationMs;
  const tail = t?.edgeTailMs;
  if (dur == null || tail == null || !Number.isFinite(dur) || !Number.isFinite(tail)) return null;
  const endMs = Math.round(dur - tail);
  return endMs > 0 && endMs <= dur ? { endMs, durationMs: Math.round(dur) } : null;
}

// A CPU pick bypasses the worker's global CUDA preference. GPU picks use
// the analyzer's configured device and its existing CPU fallback.
export function pickTimeStemDevice(): 'cpu' | undefined {
  return getSettings().audio.beatGridPickTimeDevice === 'cpu' ? 'cpu' : undefined;
}

export type StemWindow = 'head' | 'tail';

export interface FacetRequestOpts {
  facets: FacetName[];
  // Tail facet: place the window from the stored edges.
  tailWindow?: TailWindow | null;
  // Tail facet also carries the outro's vocal ranges (Demucs on the tail only).
  tailVocals?: boolean;
  stems_dir?: string;
  // Which windows the stems facet separates; omitted = both. Only sent with a
  // stems_dir. A worker that predates it separates both (pick-stems-policy.ts
  // stemsWindowsFor).
  stems_windows?: StemWindow[];
  stems_device?: 'cpu';
  complete?: boolean;
  // The request's deadline. Omitted, the pass's ANALYZE_REQUEST_TIMEOUT_MS. A
  // pick-time separation passes its own longer one (pick-stems-policy.ts).
  timeoutMs?: number;
}

// null = unknown (not probed / old backend). Callers use the facet protocol
// only on === true.
export async function facetsAvailable(): Promise<boolean | null> {
  const backend = await resolveBackend();
  if (backend === 'sidecar') return _sidecarFacetsCapable;
  if (backend === 'local') {
    if (!ready) await startWorker();
    return _localFacetsCapable;
  }
  return null;
}

// Whether the analyzer is there and measures the bar structure, asked of it now
// (a sidecar's /health, the local worker's ready line) rather than of the flag
// read when the backend was found, so an updated analyzer is used without a
// controller restart. Never throws.
export async function barStructureAvailable(): Promise<boolean> {
  try {
    const backend = await resolveBackend();
    if (backend === 'sidecar') return await probeSidecar(_sidecarBase) && _sidecarBarStructureCapable;
    if (backend === 'local' && !ready) await startWorker();
    return backend === 'local' && _localBarStructureCapable;
  } catch {
    return false;
  }
}

const FACET_STATUSES: readonly string[] = ['ok', 'unmeasurable', 'unavailable', 'failed'];

export function parseFacetAnswer(msg: WorkerMessage): FacetAnalysis {
  const facets: Partial<Record<FacetName, FacetAnswer>> = {};
  for (const [name, cell] of Object.entries(msg.facets ?? {})) {
    if (!cell || typeof cell !== 'object') continue;
    const status = FACET_STATUSES.includes(String(cell.status)) ? (cell.status as FacetAnswerStatus) : 'failed';
    const data = (cell.data && typeof cell.data === 'object' ? cell.data : {}) as WorkerMessage & {
      tail_vocal_ranges?: unknown;
    };
    facets[name as FacetName] = {
      status,
      reason: typeof cell.reason === 'string' ? cell.reason : null,
      result: toAnalysisResult(data),
      tailVocalRanges: parseVocalRanges(data.tail_vocal_ranges),
    };
  }
  const src = (msg.source ?? {}) as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return {
    facets,
    source: {
      kind: typeof src.kind === 'string' ? src.kind : 'unknown',
      durationS: num(src.duration_s),
      complete: typeof src.complete === 'boolean' ? src.complete : null,
    },
  };
}

async function rawFacetRequest(
  body: Record<string, unknown>,
  { timeoutMs, deadlineMs }: { timeoutMs?: number; deadlineMs?: number } = {},
): Promise<WorkerMessage> {
  const remainingMs = () => {
    const remaining = deadlineMs === undefined ? Infinity : deadlineMs - Date.now();
    if (remaining < 1) throw new Error('analyze request timed out');
    return remaining;
  };
  const readyBackend = async () => {
    const backend = await resolveBackend();
    remainingMs();
    if (!backend) throw new Error('no analysis backend available');
    if (backend === 'local' && !ready) await startWorker();
    return backend;
  };
  let backend: 'sidecar' | 'local';
  if (deadlineMs === undefined) {
    backend = await readyBackend();
  } else {
    const startupBudget = remainingMs();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      backend = await Promise.race([
        readyBackend(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('analyze request timed out')), startupBudget);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  // A pair deadline also covers backend startup and must beat the stream floor.
  const requestTimeoutMs = deadlineMs === undefined
    ? analyzeRequestTimeoutMs(body, timeoutMs)
    : Math.min(timeoutMs ?? Infinity, remainingMs());
  let msg: WorkerMessage;
  if (backend === 'sidecar') {
    const res = await fetchWithTimeout(`${_sidecarBase}/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      timeoutMs: requestTimeoutMs,
      bodyDeadline: true,
      retryStaleSocket: true,
    });
    if (!res.ok) return sidecarFailure(res);
    msg = (await res.json()) as WorkerMessage;
  } else {
    msg = await localRequestRaw(body, requestTimeoutMs);
  }
  if (!msg.ok) throw new Error(msg.error || 'analysis failed');
  return msg;
}

async function facetRequest(body: Record<string, unknown>, timeoutMs?: number): Promise<FacetAnalysis> {
  return parseFacetAnswer(await rawFacetRequest(body, { timeoutMs }));
}

export type BeatGridDevice = 'auto' | 'cpu' | 'gpu';

export async function requestWholeBeatGrid(
  songId: string,
  facet: 'beat_grid' | 'beat_grid_source',
  cachedSource?: BeatGridSource,
  device: BeatGridDevice = 'cpu',
  localPath?: string,
  deadlineMs?: number,
): Promise<WorkerFacetAnswer | undefined> {
  if (deadlineMs === undefined && !await resolveBackend()) return { status: 'unavailable', reason: 'The analyzer is not ready. Try again shortly.' };
  const body = {
    ...(localPath ? { path: localPath, complete: true } : { url: subsonic.getRawStreamUrl(songId) }),
    facets: [facet],
    whole_beat_grid_opt_in: true,
    ...(facet === 'beat_grid' ? { beat_grid_device: device } : {}),
    ...(cachedSource ? { beat_grid_source: cachedSource } : {}),
  };
  let result: WorkerMessage;
  try {
    result = await rawFacetRequest(body, { deadlineMs });
  } catch (err) {
    if (!localPath || !(err instanceof AnalyzerPathUnavailableError)) throw err;
    result = await rawFacetRequest({ ...body, path: undefined, complete: undefined, url: subsonic.getRawStreamUrl(songId) }, { deadlineMs });
  }
  return result.facets?.[facet];
}

export async function requestStemBeatsCues(songId: string, grid: WholeTrackBeatGrid, deadlineMs?: number): Promise<WorkerFacetAnswer | undefined> {
  const result = await rawFacetRequest({
    url: subsonic.getRawStreamUrl(songId), facets: ['stem_beats_cues'],
    whole_beat_grid_opt_in: true, stem_beats_grid: grid,
  }, { deadlineMs });
  return result.facets?.stem_beats_cues;
}

// The half-bar drop of a stored whole-track grid (analyze_worker.py
// half_bar_drop), and with `kicks` the kicks on the same line: the audio is
// read again and measured on `line`, the grid line the controller fitted
// (grid-fit.ts mainSegmentLine); Beat This does not run and no beat comes
// back. `source` is the stored grid's fingerprint: the
// worker refuses another recording.
export async function requestHalfBarDrop(
  songId: string,
  source: BeatGridSource,
  line: { anchorS: number; periodS: number; lastK: number },
  localPath?: string,
  deadlineMs?: number,
  kicks = false,
): Promise<WorkerFacetAnswer | undefined> {
  return requestOnStoredGrid(songId, 'half_bar_drop', {
    half_bar_drop_line: { source, ...line },
    // The kicks on the same line too (analyze_worker.py beat_kicks); an
    // analyzer from before them answers without.
    ...(kicks ? { half_bar_drop_kicks: true } : {}),
  }, localPath, deadlineMs);
}

// The per-bar structure on a stored grid's trusted bar line (analyze_worker.py
// measure_structure), read from the audio like the drop.
export function requestBarStructure(
  songId: string,
  grid: Pick<WholeTrackBeatGrid, 'source' | 'durationMs'>,
  line: { beatsPerBar: number; segments: readonly unknown[] },
  localPath?: string,
): Promise<WorkerFacetAnswer | undefined> {
  return requestOnStoredGrid(songId, 'bar_structure', {
    bar_structure_grid: {
      source: grid.source, beats_per_bar: line.beatsPerBar, decoded_ms: grid.durationMs, segments: line.segments,
    },
  }, localPath);
}

async function requestOnStoredGrid(
  songId: string,
  facet: 'half_bar_drop' | 'bar_structure',
  fields: Record<string, unknown>,
  localPath?: string,
  deadlineMs?: number,
): Promise<WorkerFacetAnswer | undefined> {
  if (deadlineMs === undefined && !await resolveBackend()) return { status: 'unavailable', reason: 'The analyzer is not ready. Try again shortly.' };
  const body = {
    ...(localPath ? { path: localPath, complete: true } : { url: subsonic.getRawStreamUrl(songId) }),
    facets: [facet],
    whole_beat_grid_opt_in: true,
    ...fields,
  };
  let result: WorkerMessage;
  try {
    result = await rawFacetRequest(body, { deadlineMs });
  } catch (err) {
    if (!localPath || !(err instanceof AnalyzerPathUnavailableError)) throw err;
    result = await rawFacetRequest({ ...body, path: undefined, complete: undefined, url: subsonic.getRawStreamUrl(songId) }, { deadlineMs });
  }
  return result.facets?.[facet];
}

export interface StemBeatsWindowRequest {
  side: 'head' | 'tail';
  startSample: number;
  endSample: number;
  source: BeatGridSource;
  destination: string;
  originalEdgeSamples?: number;
  cacheKey?: string;
}

export async function requestStemBeatsWindow(songId: string, window: StemBeatsWindowRequest, deadlineMs: number) {
  const result = await rawFacetRequest({
    url: subsonic.getRawStreamUrl(songId), facets: ['stem_beats_window'], stem_beats_window: window,
    stems_device: pickTimeStemDevice(), stem_cache_gate: stemCacheGatePath,
  }, { deadlineMs });
  return result.facets?.stem_beats_window;
}

const STEM_BEATS_AUDITION_TIMEOUT_MS = 120_000;

// A Stem Beats or New Style render. `answer_within_ms` is this request's own
// time limit (the timeout or the deadline, whichever is nearer), so the
// worker's clip verifier spends only what is left of it.
export async function requestStemBeatsAudition(request: Record<string, unknown>, deadlineMs: number) {
  const answerWithinMs = Math.max(0, Math.min(STEM_BEATS_AUDITION_TIMEOUT_MS, deadlineMs - Date.now()));
  const result = await rawFacetRequest(
    { facets: ['stem_beats_audition'], stem_beats_audition: { ...request, answer_within_ms: answerWithinMs } },
    { deadlineMs, timeoutMs: STEM_BEATS_AUDITION_TIMEOUT_MS },
  );
  return result.facets?.stem_beats_audition;
}

// Facet request for one track. A pre-fetched `localPath` is preferred, with
// the same url retry as the flat path when the sidecar can't see the
// controller's staging dir. A stems target always travels with
// stems_require_marker, as on the flat path, so an unmounted share on the
// analyzer's machine is never written to as if it were the cache.
export async function analyzeFacets(
  songId: string,
  opts: FacetRequestOpts,
  localPath?: string,
): Promise<FacetAnalysis> {
  const body: Record<string, unknown> = { facets: opts.facets };
  if (opts.tailVocals) body.tail_vocals = true;
  if (opts.tailWindow && usesTailWindow(opts.facets)) {
    body.tail_window = { end_ms: opts.tailWindow.endMs, duration_ms: opts.tailWindow.durationMs };
  }
  const stems = opts.stems_dir
    ? withStemSource(songId, {
        stems_dir: opts.stems_dir,
        stems_require_marker: true,
        ...(opts.stems_device ? { stems_device: opts.stems_device } : {}),
        ...(opts.stems_windows?.length ? { stems_windows: opts.stems_windows } : {}),
      })
    : {};
  const url = subsonic.getRawStreamUrl(songId);
  const timeoutMs = opts.timeoutMs; // undefined: facetRequest's default
  if (!localPath) return facetRequest({ url, ...body, ...stems }, timeoutMs);
  try {
    return await facetRequest({
      path: localPath,
      ...body,
      ...(opts.complete !== undefined ? { complete: opts.complete } : {}),
      // The whole-file facets read the stream URL unless the staged copy is
      // known to be complete; the worker decides, never the sidecar.
      ...(readsStream(body) ? { stream_url: url } : {}),
      ...stems,
    }, timeoutMs);
  } catch (err) {
    if (!(err instanceof AnalyzerPathUnavailableError)) throw err;
    // Same degrade as analyzePathWithUrlFallback: no stems without shared state.
    const facets = opts.facets.filter(f => f !== 'stems');
    return facets.length ? facetRequest({ url, ...body, facets }, timeoutMs)
      : { facets: {}, source: { kind: 'unknown', durationS: null, complete: null } };
  }
}

export function shutdown(): void {
  try { proc?.stdin.end(); } catch { /* ignore */ }
  try { proc?.kill(); } catch { /* ignore */ }
  proc = null; ready = false; booting = null;
}
