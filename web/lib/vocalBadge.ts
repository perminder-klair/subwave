// The vocal verdict's badge, shown both ways.
//
// Why: the admin lists used to badge only `instrumental`, so a vocal track and
// one the analysis never measured looked the same (no badge). The verdict is
// the controller's `isInstrumental` (music/lyric-vocal.ts): true, false, or null
// when the head window was never measured. One helper, so the Library and the
// playlist builder cannot word it two ways.
//
// `unknown` decides what a null means where it is shown. The Library's rows
// always carry the verdict, so null there is "not measured" and is badged. The
// playlist builder's rows carry it from the generator and from an opened
// playlist, but a track added by hand (a search result) arrives with null, so
// there null means the view does not know, and shows nothing. Undefined (a payload without the
// field) never shows a badge.

export type VocalVerdict = boolean | null | undefined;

export interface VocalBadge {
  label: string;
  title: string;
}

export function vocalBadge(instrumental: VocalVerdict, opts: { unknown?: 'badge' | 'hide' } = {}): VocalBadge | null {
  if (instrumental === true) return { label: 'instrumental', title: 'no singing detected in the analysed windows' };
  if (instrumental === false) return { label: 'vocal', title: 'singing detected in the analysed windows' };
  if (instrumental === null && opts.unknown === 'badge') {
    return { label: 'not analysed', title: 'vocals not analysed yet' };
  }
  return null;
}
