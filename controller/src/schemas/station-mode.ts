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

export const STATION_MODES = ['auto', 'assist', 'manual', 'show-only'] as const;
export type StationMode = (typeof STATION_MODES)[number];

/** What the station does on air while in a mode: Assist answers as Manual. */
export const STATION_MODE_RUNS_AS = ['auto', 'manual'] as const;

/** Why the mode last changed: `operator` (a switch by hand), `auto-return`
 *  (S19, the station went back to Auto after its queue sat empty in Manual) and
 *  `schedule` (S12), reserved so a console can name it. */
export const STATION_MODE_REASONS = ['operator', 'auto-return', 'schedule'] as const;
export type StationModeReason = (typeof STATION_MODE_REASONS)[number];

/** The surface an operator change came from: the web admin (it sends
 *  X-Subwave-Console) or any other API client. */
export const STATION_MODE_VIA = ['web-admin', 'api'] as const;
export type StationModeVia = (typeof STATION_MODE_VIA)[number];

/** POST /dj/mode. */
export const stationModeBodySchema = z.object({
  mode: z.enum(STATION_MODES, { error: 'must be auto, assist, manual or show-only' }),
});
export type StationModeBody = z.infer<typeof stationModeBodySchema>;

/** Auto-return (S19, broadcast/auto-return-policy.ts). `minutes` is always
 *  there, so a console can state the rule before a switch out of Auto. `at` is
 *  the ISO instant the station goes back to Auto, present only while the clock
 *  runs: the mode runs as Manual and no DJ track is queued or on air, so from
 *  the moment the DJ's last track ends. A console counts
 *  down from it and keeps no timer of its own. Station time, not shifted by the
 *  listener buffer. */
export const stationModeAutoReturnSchema = z.object({
  minutes: z.number().int(),
  at: z.string().optional(),
});
export type StationModeAutoReturn = z.infer<typeof stationModeAutoReturnSchema>;

/** The mode as GET/POST /dj/mode report it, to an operator, with the
 *  auto-return clock, which only this admin read carries. `changedAt`,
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
  autoReturn: stationModeAutoReturnSchema,
});
export type StationModeView = z.infer<typeof stationModeViewSchema>;

/** The mode as the public GET /state reports it: what the station is doing,
 *  without the change record. When, why and from which surface it last changed
 *  is operator activity, and stays on the admin read. So does the auto-return
 *  clock (S19): its deadline moves with every operator press, so it would
 *  publish when the operator last pressed something, and its minutes are a
 *  behaviour dial. */
export const stationModePublicSchema = stationModeViewSchema.pick({
  mode: true,
  runsAs: true,
  assistAvailable: true,
});
export type StationModePublic = z.infer<typeof stationModePublicSchema>;
