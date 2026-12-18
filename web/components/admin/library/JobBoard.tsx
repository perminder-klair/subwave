'use client';

import type { ReactNode } from 'react';
import { Activity, ArrowRight, CalendarClock, Loader2, Play, RefreshCw } from 'lucide-react';
import { cn } from '../../../lib/cn';
import { useSettingsQuery } from '../settings/queries';
import type { SettingsData } from '../settings/shared';
import { useBeatGridCoverage } from './BeatGridControls';
import { useLibrary } from './LibraryContext';

// The idle face of Library jobs: one door per job the Library tagger dialog can
// start, each showing where that job stands, so the operator reads what is worth
// doing before opening anything. A door opens the dialog on its own tab.
//
// The figures are ones the page already reads: the tagging backlog from
// coverage, the beat-grid counts from the poll BeatGridLibraryJob keeps, and the
// schedule from the settings read.
export type JobDoor = 'run' | 'redo' | 'beat-grids' | 'schedule' | 'reset';

const number = new Intl.NumberFormat('en-GB');

function Door({ icon, title, state, hint, primary, done, disabled, onOpen }: {
  icon: ReactNode;
  title: string;
  // Where the job stands, in a few words.
  state: ReactNode;
  hint: string;
  // Work is waiting: this is the one to press.
  primary?: boolean;
  done?: boolean;
  disabled?: boolean;
  onOpen: () => void;
}) {
  return (
    // The hint is the tooltip: the face stays one button high.
    <button type="button" className={cn('lib-door', primary && 'lib-door--primary')} onClick={onOpen}
      disabled={disabled} title={hint}>
      {icon}
      <span className="min-w-0 flex-1">
        <span className="lib-door-title">{title}</span>
        <span className={cn('lib-door-state', done && 'lib-door-state--done')}>{state}</span>
      </span>
      <ArrowRight size={14} className="lib-door-arrow" aria-hidden />
    </button>
  );
}

export function JobBoard({ remaining, counting, busy, analysisOff, onOpen }: {
  // Tracks still untagged; null until the library has been counted.
  remaining: number | null;
  // The first count is still running, so the backlog is unknown.
  counting: boolean;
  busy: boolean;
  analysisOff: boolean;
  onOpen: (door: JobDoor) => void;
}) {
  const { adminFetch, ready } = useLibrary();
  const settings = useSettingsQuery<SettingsData>({ adminFetch, enabled: ready });
  const auto = settings.data?.values?.tagger?.auto;
  const grids = useBeatGridCoverage();
  const waiting = remaining != null && remaining > 0;

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 px-4 py-4 sm:px-6">
      <div className="lib-doors">
        <Door
          icon={counting ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Play size={15} aria-hidden />}
          title="Tag new music"
          primary={waiting}
          done={remaining === 0}
          disabled={busy || counting}
          onOpen={() => onOpen('run')}
          state={counting ? 'Counting your library…'
            : waiting ? <><span className="mono-num">{number.format(remaining)}</span> {remaining === 1 ? 'track' : 'tracks'} waiting</>
              : remaining === 0 ? 'Nothing waiting' : 'Not counted yet'}
          hint={counting ? 'A big library takes a few minutes.'
            : waiting ? 'Tag them and they become DJ-ready.'
              : 'Run it after you add an album.'}
        />
        <Door
          icon={<RefreshCw size={15} aria-hidden />}
          title="Redo"
          disabled={busy}
          onOpen={() => onOpen('redo')}
          state="When something changed"
          hint="Retag, re-measure or rebuild similarity after a new model or new analysis settings."
        />
        <Door
          icon={<Activity size={15} aria-hidden />}
          title="Beat grids"
          disabled={busy}
          done={!!grids?.counts && grids.counts.total > 0 && grids.counts.whole >= grids.counts.total}
          onOpen={() => onOpen('beat-grids')}
          state={analysisOff ? 'Analyzer off'
            : !grids ? '…'
              : !grids.enabled ? 'Legacy grids in use'
                : grids.counts
                  ? <><span className="mono-num">{number.format(grids.counts.whole)}</span> of <span className="mono-num">{number.format(grids.counts.total)}</span> whole-track</>
                  : 'Counting coverage…'}
          hint="Bar timing, so transitions land on the beat."
        />
        <Door
          icon={<CalendarClock size={15} aria-hidden />}
          title="Schedule"
          disabled={busy}
          done={auto?.mode === 'daily'}
          onOpen={() => onOpen('schedule')}
          state={!auto ? '…' : auto.mode === 'daily' ? <>Daily at <span className="mono-num">{auto.time}</span></> : 'Off'}
          hint={auto?.mode === 'daily' ? 'New music is tagged without you.' : 'Have the station tag new music every day.'}
        />
      </div>
      <button type="button" disabled={busy} onClick={() => onOpen('reset')}
        className="ml-auto text-[11px] font-bold text-muted underline-offset-2 hover:text-[var(--danger)] hover:underline disabled:opacity-50">
        Reset the library…
      </button>
    </div>
  );
}
