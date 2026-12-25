// What a DJ Hot Mix show still lacks on this station, for the line under its
// switch in the show editor (HotMixNotice.tsx): the whole-track beat grids it
// reads, their automatic preparation, the grids themselves, or the bar lines of
// grids already saved. Library runs measure only new tracks, so what the rest of
// the library lacks is the operator's to start, and each line names the job.
// One line is advice, not a lack: which beat model measured the saved grids.
// Pure. The figures are the controller's (GET /library/beat-grids?hotMix=1).

import { BAR_LINES_JOB_LABEL } from '../library/beat-grid-jobs';

export interface HotMixGridStatus {
  enabled: boolean;
  paused: boolean;
  /** Saved grids that still want the bar-line job; null until counted. */
  barLinesOwed: number | null;
  /** The library's coverage; null until counted. `small0`: how many of the
   *  `whole` current grids that model measured. */
  counts: { total: number; missing: number; whole: number; small0: number } | null;
  /** New Style Stem Beats or Blends are on: the grid jobs are on the Stems page. */
  prepareCues: boolean;
  prepareBlend: boolean;
}

export interface HotMixNoticeLine { key: 'off' | 'paused' | 'no-grid' | 'bar-lines' | 'model'; text: string; link: 'settings' | 'library' | 'stems' | 'models' }

const number = new Intl.NumberFormat('en-GB');

export function hotMixNoticeLines(s: HotMixGridStatus | undefined): HotMixNoticeLine[] {
  if (!s) return [];
  if (!s.enabled) {
    return [{
      key: 'off', link: 'settings',
      text: 'Whole-track beat grids are off, so this show cannot mix: the DJ has no tempo to pick on and every transition is the safe one. Library runs measure nothing for it either.',
    }];
  }
  const lines: HotMixNoticeLine[] = [];
  const stems = s.prepareCues || s.prepareBlend;
  const jobs = stems ? 'stems' : 'library';
  if (s.paused) {
    lines.push({
      key: 'paused', link: 'library',
      text: 'Automatic beat-grid preparation is paused, so library runs do not measure new tracks for this show.',
    });
  }
  if (s.counts?.missing) {
    const { total, missing } = s.counts;
    lines.push({
      key: 'no-grid', link: jobs,
      text: `${number.format(missing)} of ${number.format(total)} library tracks ${missing === 1 ? 'has' : 'have'} no beat grid, so the DJ cannot pick ${missing === 1 ? 'it' : 'them'} for this show. Library runs measure only tracks added while a saved show has Hot Mix on. For the rest, run “${stems ? 'Prepare transition data' : 'Prepare beat grids'}”.`,
    });
  }
  if (s.barLinesOwed) {
    const one = s.barLinesOwed === 1;
    lines.push({
      key: 'bar-lines', link: jobs,
      text: `${number.format(s.barLinesOwed)} saved beat ${one ? 'grid still needs its' : 'grids still need their'} bar line or bar structure measured, and no phrase mix can use ${one ? 'it' : 'them'} until then: run “${BAR_LINES_JOB_LABEL}”.`,
    });
  }
  if (s.counts && s.counts.small0 * 2 > s.counts.whole) {
    lines.push({
      key: 'model', link: 'models',
      text: 'Hot Mix works with this library’s beat grids, which were mostly measured by the small0 model. The larger final0 model gives more beat-matched transitions. To change it, set BEAT_THIS_MODEL on the analyzer and measure the grids again.',
    });
  }
  return lines;
}
