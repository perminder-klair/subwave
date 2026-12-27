// The station mode on the Dash (subwave-pro#25): the three choices and the
// line under them. The controller decides what each mode does
// (broadcast/station-mode.ts) and reports it on GET /state; this only words it.
// Who changed it and when comes from the admin read, GET /dj/mode.
import type { StationModePublic, StationModeView } from '../../../lib/schemas.generated';

/** The four choices. Assist says it is missing only while the station says so. */
export function modeOptions(view: StationModePublic | null | undefined): { id: string; label: string; title?: string }[] {
  return [
    { id: 'auto', label: 'Auto', title: 'The DJ picks the music, writes the links and talks on its schedule' },
    { id: 'assist', label: 'Assist', title: view?.assistAvailable ? undefined : 'Not on this station yet: runs as Manual' },
    { id: 'manual', label: 'Manual', title: 'You pick every track and trigger every word' },
    { id: 'show-only', label: 'Show only', title: 'No songs or fallback: scheduled shows and speech continue' },
  ];
}

/** What the mode does on air, in one line. Assist says it runs as Manual.
 *  Outside Auto it also says when the station goes back to Auto by itself
 *  (S19): counted down from the station's own deadline while its clock runs,
 *  else the rule (a DJ track queued or still playing holds the clock). The
 *  clock comes from the admin GET /dj/mode, never the public /state, which
 *  would date the operator's last press. The Dash keeps no timer; it rereads. */
export function modeNote(
  view: StationModePublic | null | undefined,
  autoReturn?: StationModeView['autoReturn'] | null,
  now = Date.now(),
): string {
  if (!view) return 'mode unknown';
  if (view.runsAs === 'auto') return 'the DJ picks, links and talks on its schedule';
  if (view.mode === 'show-only') return 'songs, the fallback, jingles and station IDs are off. Shows, scheduled speech and TTS continue; listener song requests are closed.';
  const lead = view.mode === 'assist' ? 'Assist is not on this station yet, so it runs as Manual: ' : '';
  return `${lead}nothing picks or talks by itself. Your presses, jingles, requests and the fallback playlist still play.${autoReturnNote(autoReturn, now)}`;
}

function autoReturnNote(ar: StationModeView['autoReturn'] | null | undefined, now: number): string {
  // Absent while the admin read is loading, and from a controller older than S19.
  if (!ar) return '';
  const at = ar.at ? Date.parse(ar.at) : NaN;
  if (Number.isFinite(at)) {
    const left = Math.ceil((at - now) / 60_000);
    return left <= 0
      ? ' Going back to Auto now.'
      : ` Back to Auto in ${left} min: queue a track to stay.`;
  }
  return ` With nothing of yours queued or playing for ${ar.minutes} min, it goes back to Auto.`;
}

/** Who changed it, without the time (the Dash formats that in the station zone). */
export function modeChangedBy(view: StationModeView | null | undefined): string | null {
  if (!view?.changedAt) return null;
  if (view.reason === 'auto-return') return 'went back by itself';
  if (view.reason === 'schedule') return 'set by the schedule';
  return view.via === 'web-admin' ? 'set from the web admin' : view.via === 'api' ? 'set through the API' : 'set by an operator';
}
