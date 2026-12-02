// The station mode on the Dash (subwave-pro#25): the three choices and the
// line under them. The controller decides what each mode does
// (broadcast/station-mode.ts) and reports it on GET /state; this only words it.
// Who changed it and when comes from the admin read, GET /dj/mode.
import type { StationModePublic, StationModeView } from '../../../lib/schemas.generated';

/** The three choices. Assist says it is missing only while the station says so. */
export function modeOptions(view: StationModePublic | null | undefined): { id: string; label: string; title?: string }[] {
  return [
    { id: 'auto', label: 'Auto', title: 'The DJ picks the music, writes the links and talks on its schedule' },
    { id: 'assist', label: 'Assist', title: view?.assistAvailable ? undefined : 'Not on this station yet: runs as Manual' },
    { id: 'manual', label: 'Manual', title: 'You pick every track and trigger every word' },
  ];
}

/** What the mode does on air, in one line. Assist says it runs as Manual. */
export function modeNote(view: StationModePublic | null | undefined): string {
  if (!view) return 'mode unknown';
  if (view.runsAs === 'auto') return 'the DJ picks, links and talks on its schedule';
  const lead = view.mode === 'assist' ? 'Assist is not on this station yet, so it runs as Manual: ' : '';
  return `${lead}nothing picks or talks by itself. Your presses, jingles, requests and the fallback playlist still play.`;
}

/** Who changed it, without the time (the Dash formats that in the station zone). */
export function modeChangedBy(view: StationModeView | null | undefined): string | null {
  if (!view?.changedAt) return null;
  if (view.reason === 'auto-return') return 'went back by itself';
  if (view.reason === 'schedule') return 'set by the schedule';
  return view.via === 'web-admin' ? 'set from the web admin' : view.via === 'api' ? 'set through the API' : 'set by an operator';
}
