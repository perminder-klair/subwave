// The station mode (subwave-pro#25): who drives the air. `auto` is the station
// as it always was: the AI picks, links and talks on its schedule. `manual`
// means the AI does nothing on air by itself; the operator picks every track
// and triggers every word, and manual presses stay exempt from every automatic
// gate. `assist` is accepted and stored, but runs as `manual` until Assist
// exists (subwave-pro#103), and every read says so through `runsAs`.
//
// The decision itself (broadcast/station-mode.ts) and why the mode is its own
// state file rather than a settings field are in docs/internals/broadcast.md.
//
// Zod only: this file is mirrored into the admin bundle.
import { z } from 'zod';

export const STATION_MODES = ['auto', 'assist', 'manual'] as const;
export type StationMode = (typeof STATION_MODES)[number];

/** What the station does on air while in a mode: Assist answers as Manual. */
export const STATION_MODE_RUNS_AS = ['auto', 'manual'] as const;

/** Why the mode last changed. Only `operator` is written today; `auto-return`
 *  (S19) and `schedule` (S12) are reserved so a console can name them. */
export const STATION_MODE_REASONS = ['operator', 'auto-return', 'schedule'] as const;
export type StationModeReason = (typeof STATION_MODE_REASONS)[number];

/** The surface an operator change came from: the web admin (it sends
 *  X-Subwave-Console) or any other API client. */
export const STATION_MODE_VIA = ['web-admin', 'api'] as const;
export type StationModeVia = (typeof STATION_MODE_VIA)[number];

/** POST /dj/mode. */
export const stationModeBodySchema = z.object({
  mode: z.enum(STATION_MODES, { error: 'must be auto, assist or manual' }),
});
export type StationModeBody = z.infer<typeof stationModeBodySchema>;

/** The mode as GET/POST /dj/mode report it, to an operator. `changedAt`,
 *  `reason` and `via` are absent on a station whose mode was never set, which
 *  runs in Auto as it always did. */
export const stationModeViewSchema = z.object({
  mode: z.enum(STATION_MODES),
  runsAs: z.enum(STATION_MODE_RUNS_AS),
  /** False until the station has Assist; `assist` runs as Manual meanwhile. */
  assistAvailable: z.boolean(),
  changedAt: z.string().optional(),
  reason: z.enum(STATION_MODE_REASONS).optional(),
  via: z.enum(STATION_MODE_VIA).optional(),
});
export type StationModeView = z.infer<typeof stationModeViewSchema>;

/** The mode as the public GET /state reports it: what the station is doing,
 *  without the change record. When, why and from which surface it last changed
 *  is operator activity, and stays on the admin read. */
export const stationModePublicSchema = stationModeViewSchema.pick({
  mode: true,
  runsAs: true,
  assistAvailable: true,
});
export type StationModePublic = z.infer<typeof stationModePublicSchema>;
