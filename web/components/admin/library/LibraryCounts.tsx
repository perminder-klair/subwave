'use client';

import { useRef, useState, type ReactNode } from 'react';
import { Download, Server, TriangleAlert } from 'lucide-react';
import { useDynamicStyle } from '../../../hooks/useDynamicStyle';
import { relTime } from '../../../lib/format';
import { cn } from '../../../lib/cn';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../../ui/tooltip';
import type { Tab } from './types';
import { adminResponse } from '../../../lib/admin-query';
import { notify } from '../../../lib/notify';
import { Btn } from '../ui';
import { useLibrary } from './LibraryContext';
import { StatusList, StatusRow } from './StatusRow';

// The Library page's counts, as one readout: the sum the library obeys
// (Library = Can air + Never play), the band that draws that sum to scale, and
// the band's key, which carries what the station really airs and how much of it
// is DJ-ready. Each figure is explained on hover (or keyboard focus). Under it
// sits a status list: one row per fact that is fine, automatic or waiting on
// the operator (StatusRow.tsx). The figures come from the controller's
// `coverage.overview` (music/library-overview.ts) and the music server's last
// count (`coverage.total`). Words stay backend-neutral: SUB/WAVE runs on any
// Subsonic-compatible server, so it is "the music server" here.

export interface LibraryOverview {
  library: number;
  canAir: number;
  taggedCanAir: number;
  djReady: number;
  // `byEntry`: the same tally per entry and rule, keyed `type:id` (the Blocked tab's figures).
  blocked: { total: number; track: number; album: number; artist: number; rule: number; byEntry: Record<string, number> };
  lengthLimits: { show: string | null; minSec: number | null; maxSec: number | null; within: number } | null;
  aired: { windowDays: number; recent: number; ever: number; never: number; since: string | null };
  // `remeasureManual` is absent from a controller that predates it.
  attention: {
    eraAlbums: number; unmeasurable: number; remeasure: number; remeasureManual?: number;
    yearFailed: number; analysisFailed: number; damaged: number; total: number;
  };
  computedAt: string;
}

const num = (n: number | null | undefined) => (n == null ? '…' : n.toLocaleString('en-GB'));
// A share to one decimal, rounded DOWN: 99.96 % reads 99.9 %, so 100.0 % means
// every one. Rounding to nearest showed "100.0 % DJ-ready" beside a heading
// that, flooring to whole percent, said 99 %. Integer arithmetic, so n === of
// is exactly 100.0 and never 99.9 through a float. The heading uses it too.
export const share = (n: number, of: number) =>
  (of > 0 ? `${(Math.floor((Math.max(0, n) * 1000) / of) / 10).toFixed(1)} %` : '—');
const plural = (n: number, one: string, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;

function dayLabel(iso: string | null): string {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

function limitsLabel(l: NonNullable<LibraryOverview['lengthLimits']>): string {
  const parts = [l.minSec != null ? `≥ ${l.minSec} s` : null, l.maxSec != null ? `≤ ${l.maxSec} s` : null].filter(Boolean);
  return parts.join(', ');
}

// One figure of the readout. `opens` says where a press goes, for a screen reader.
function Figure({ tone, mark, label, value, note, tip, onOpen, opens, href }: {
  tone: 'library' | 'air' | 'never' | 'aired' | 'rest' | 'ready' | 'needs' | 'needs-clear' | 'server';
  // An icon, or the swatch that ties the figure to the band.
  mark?: ReactNode;
  label: string;
  value: string;
  note?: ReactNode;
  tip: ReactNode;
  onOpen?: () => void;
  opens?: string;
  // An outside page, opened in a new tab (the music server's own UI).
  href?: string | null;
}) {
  const linked = !!(href || onOpen);
  const cls = cn('lib-fig', `lib-fig--${tone}`, linked && 'lib-fig-link');
  const body = (
    <>
      {mark}
      <span className="lib-fig-k">{label}</span>
      <span className="lib-fig-n mono-num">{value}</span>
      {note && <span className="lib-fig-s">{note}</span>}
      {linked && opens && <span className="sr-only">, opens {opens}</span>}
    </>
  );
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {href ? (
          <a href={href} target="_blank" rel="noopener noreferrer" className={cls}>{body}</a>
        ) : onOpen ? (
          <button type="button" className={cls} onClick={onOpen}>{body}</button>
        ) : (
          <span className={cls} tabIndex={0}>{body}</span>
        )}
      </TooltipTrigger>
      <TooltipContent side="bottom" align="start" className="lib-count-tip">
        {tip}
      </TooltipContent>
    </Tooltip>
  );
}

const Swatch = ({ seg }: { seg: string }) => <i className={cn('lib-swatch', seg)} aria-hidden />;

export function LibraryCounts({ overview: o, serverTotal, countedAt, scanning, onOpenTab, musicServerUrl, children }: {
  overview: LibraryOverview | null;
  serverTotal: number | null;
  countedAt: string | null;
  scanning: boolean;
  onOpenTab?: (tab: Tab) => void;
  // Already checked by music-server-link.ts: an http(s) address or null.
  musicServerUrl?: string | null;
  // More rows for the status list under the readout (`StatusRow`s): the tagging
  // and similarity state the panel owns.
  children?: ReactNode;
}) {
  const { adminFetch } = useLibrary();
  const [downloading, setDownloading] = useState(false);
  // The tracks behind Needs you (unreadable, to re-measure, year lookup failed,
  // analysis gave up, damaged) as a CSV with their file paths; the Era albums have the Era
  // tab's CSV.
  const downloadAttention = async () => {
    setDownloading(true);
    try {
      // admin-query-imperative: needs-you-csv-export
      const r = await adminResponse(adminFetch, '/library/attention/csv');
      const url = URL.createObjectURL(await r.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = 'needs-you-tracks.csv';
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      notify.err(e instanceof Error ? e.message : String(e));
    } finally {
      setDownloading(false);
    }
  };
  const airedRef = useRef<HTMLSpanElement>(null);
  const restRef = useRef<HTMLSpanElement>(null);
  const neverRef = useRef<HTMLSpanElement>(null);
  const readyRef = useRef<HTMLSpanElement>(null);
  const lib = o?.library ?? 0;
  const pct = (n: number) => (lib > 0 ? `${(n / lib) * 100}%` : '0%');
  useDynamicStyle(airedRef, { width: o ? pct(o.aired.recent) : '0%' });
  useDynamicStyle(restRef, { width: o ? pct(o.canAir - o.aired.recent) : '0%' });
  useDynamicStyle(neverRef, { width: o ? pct(o.blocked.total) : '0%' });
  useDynamicStyle(readyRef, { width: o ? pct(o.djReady) : '0%' });

  const b = o?.blocked;
  const blockedParts = b
    ? [
        b.track ? plural(b.track, 'track') : null,
        b.album ? `${num(b.album)} via albums` : null,
        b.artist ? `${num(b.artist)} via artists` : null,
        b.rule ? `${num(b.rule)} via rules` : null,
      ].filter(Boolean).join(' · ') || 'nothing blocked'
    : '…';
  const a = o?.attention;
  const attentionParts = a
    ? [
        a.eraAlbums ? `${plural(a.eraAlbums, 'album')} to review (Era)` : null,
        a.unmeasurable ? `${plural(a.unmeasurable, 'track')} unreadable` : null,
        a.yearFailed ? `${plural(a.yearFailed, 'track')}: year lookup failed` : null,
        a.analysisFailed ? `${plural(a.analysisFailed, 'track')}: analysis gave up` : null,
        a.damaged ? `${plural(a.damaged, 'track')} damaged` : null,
      ].filter(Boolean).join(' · ') || 'all clear'
    : '…';
  // Shown, never summed: analysis runs take `remeasure` by themselves (a batch
  // a run), and `remeasureManual` waits on a command (see the check line below).
  const remeasureAll = a ? a.remeasure + (a.remeasureManual ?? 0) : 0;
  const remeasureNote = remeasureAll ? `${plural(remeasureAll, 'track')} to re-measure (not counted)` : null;
  const gap = o && serverTotal != null ? serverTotal - o.library : null;
  // The tracks only the operator can settle: Needs you less the Era albums,
  // which have the Era tab.
  const byHand = a ? a.total - a.eraAlbums : 0;
  const attentionShort = a
    ? [
        a.eraAlbums ? plural(a.eraAlbums, 'album') : null,
        byHand ? plural(byHand, 'track') : null,
      ].filter(Boolean).join(', ') || 'all clear'
    : null;
  const limits = o?.lengthLimits;
  const csvButton = (
    <Btn sm onClick={downloadAttention} disabled={downloading}
      title="Every one of these tracks, what went wrong and where its file lives, as CSV (the Era albums are in the Era tab's own CSV)">
      <Download size={11} aria-hidden /> {downloading ? 'Preparing…' : 'Download CSV'}
    </Btn>
  );

  return (
    <TooltipProvider delayDuration={250}>
      <div className="lib-tally">
        <div className="lib-tally-line">
          <div className="lib-tally-sum">
            <Figure
              tone="library"
              label="Library"
              value={num(o?.library)}
              onOpen={onOpenTab ? () => onOpenTab('browse') : undefined}
              opens="the Browse tab"
              tip={<>
                Every track SUB/WAVE has mirrored from your music server into its own library, blocked
                ones included. It grows when a tagging run walks the server, and Reconcile removes
                tracks that left it.
                <br /><b>Library = Can air + Never play.</b>
                <br />Click to open the Browse tab.
              </>}
            />
            <span className="lib-tally-term">
              <span className="lib-tally-op">=</span>
              <Figure
                tone="air"
                label="Can air"
                value={num(o?.canAir)}
                onOpen={onOpenTab ? () => onOpenTab('browse') : undefined}
                opens="the Browse tab"
                tip={<>
                  The tracks the DJ may pick: the library minus the never-play list.
                  <br />Click to open the Browse tab.
                </>}
              />
            </span>
            <span className="lib-tally-term">
              <span className="lib-tally-op">+</span>
              <Figure
                tone="never"
                label="Never play"
                value={num(o?.blocked.total)}
                onOpen={onOpenTab ? () => onOpenTab('blocked') : undefined}
                opens="the Blocked tab"
                tip={<>
                  <b>{blockedParts}</b>
                  <br />Tracks the never-play list keeps off air everywhere: picks, requests and the fallback playlist.
                  Split by what blocks them; a track matched twice counts once, under its most specific entry.
                  Rules count while they are active (their season and shows).
                  <br />Click to open the Blocked tab.
                </>}
              />
            </span>
          </div>
          <div className="lib-tally-side">
            <Figure
              tone={a && a.total > 0 ? 'needs' : 'needs-clear'}
              mark={<TriangleAlert size={13} aria-hidden />}
              label="Needs you"
              value={num(a?.total)}
              note={attentionShort}
              onOpen={onOpenTab && a && a.eraAlbums > 0 ? () => onOpenTab('era') : undefined}
              opens="the Era tab"
              tip={<>
                <b>{attentionParts}{remeasureNote && <> · {remeasureNote}</>}</b>
                <br />What only you can settle, as one sum of albums and tracks:
                <br />· <b>albums</b> to review in the Era tab (the same count as its &ldquo;To review&rdquo;)
                <br />· <b>tracks</b> the analyzer could not read for some measure (a silent, corrupt or unusual file), each counted once
                <br />· <b>tracks</b> whose original-year lookup failed (not &ldquo;not found&rdquo;: an error, retried later)
                <br />· <b>tracks</b> the analysis gave up on after repeated failures
                <br />· <b>tracks</b> whose file decodes into bursts far over full scale (corrupt frames): they air too quiet or click
                <br />Tracks with a measurement still due (a tail read before its edges
                were known) are &ldquo;to re-measure&rdquo; and not counted: analysis runs
                take them again, a batch each run, once their edges are measured, which whole-file
                analysis (ANALYZE_WHOLE_FILE) does by itself.
              </>}
            />
            <Figure
              tone="server"
              mark={<Server size={13} aria-hidden />}
              label="Music server"
              value={serverTotal != null ? num(serverTotal) : scanning ? 'counting…' : '—'}
              note={countedAt ? <>{relTime(countedAt)} ago</> : scanning ? null : 'not counted yet'}
              href={musicServerUrl}
              opens="your music server in a new tab"
              tip={<>
                Your music server&apos;s own track count, from the last full count (one request per album,
                so it is not live). Never-play tracks are on the server too, so they are counted; only
                the station archive is left out. It should match Library.
                <br />The count button at the top of this card refreshes it.
                {musicServerUrl && <><br />Click to open your music server ({musicServerUrl}) in a new tab.</>}
              </>}
            />
          </div>
        </div>

        <div className="lib-band" aria-hidden>
          <span ref={airedRef} className="seg-aired" />
          <span ref={restRef} className="seg-rest" />
          <span ref={neverRef} className={cn('seg-never', !!b?.total && 'seg-some')} />
        </div>
        <div className="lib-band-ready" aria-hidden><span ref={readyRef} className="seg-ready" /></div>

        <div className="lib-tally-line lib-tally-key">
          <Figure
            tone="aired"
            mark={<Swatch seg="seg-aired" />}
            label={`Aired in ${o?.aired.windowDays ?? 30} days`}
            value={num(o?.aired.recent)}
            note={o && share(o.aired.recent, o.canAir)}
            onOpen={onOpenTab ? () => onOpenTab('history') : undefined}
            opens="the History tab"
            tip={<>
              Different tracks that went on air in the last {o?.aired.windowDays ?? 30} days, from the play history.
              The share is of what can air, and shows how much of the library the station really uses: a low
              one means it keeps circling the same part.
              <br />Click to open the History tab.
            </>}
          />
          <Figure
            tone="rest"
            mark={<Swatch seg="seg-rest" />}
            label="Not aired lately"
            value={num(o ? o.canAir - o.aired.recent : null)}
            note={o && <>{num(o.aired.never)} never{o.aired.since && <> since {dayLabel(o.aired.since)}</>}</>}
            tip={<>
              Tracks that can air but have not in the last {o?.aired.windowDays ?? 30} days. &ldquo;Never&rdquo; counts
              the ones with no play at all{o?.aired.since ? <> since the play history began on {dayLabel(o.aired.since)}</> : ''}.
            </>}
          />
          <Figure
            tone="ready"
            mark={<Swatch seg="seg-ready" />}
            label="DJ-ready"
            value={o ? share(o.djReady, o.canAir) : '…'}
            note={o && <>{num(o.djReady)} of {num(o.canAir)}</>}
            tip={<>
              The thin line under the band. <b>DJ-ready</b> = mood &amp; energy tagged, BPM &amp; key measured,
              loudness measured. A track missing one still airs, but the DJ and the mixer know less about it.
            </>}
          />
          {limits && (
            <Figure
              tone="rest"
              label={`Fits ${limits.show ?? 'now'}`}
              value={num(limits.within)}
              note={limitsLabel(limits)}
              tip={<>
                Length limits are set per show: this is how many of the tracks that can air
                {limits.show ? ` ${limits.show}` : ' the show on air'} can pick from.
              </>}
            />
          )}
        </div>
      </div>

      <StatusList>
        {o && (gap == null ? (
          <StatusRow tone="auto" title="Not compared with the music server yet">
            Recount to compare.
          </StatusRow>
        ) : gap === 0 ? (
          <StatusRow tone="ok" title="In step with the music server" />
        ) : gap > 0 ? (
          <StatusRow tone="auto"
            title={<><span className="mono-num">{num(gap)}</span> new {gap === 1 ? 'track' : 'tracks'} on the music server</>}>
            The next tagging run walks {gap === 1 ? 'it' : 'them'} in.
          </StatusRow>
        ) : (
          <StatusRow tone="auto"
            title={<>The music server has <span className="mono-num">{num(-gap)}</span> fewer {gap === -1 ? 'track' : 'tracks'}</>}>
            Tracks gone from it since they were mirrored, which Reconcile removes
            {countedAt ? `, or tracks mirrored after its last count (${relTime(countedAt)} ago)` : ''}.
          </StatusRow>
        ))}

        {a && byHand > 0 && (
          <StatusRow tone="todo"
            title={<><span className="mono-num">{plural(byHand, 'track')}</span> to look at by hand</>}
            action={csvButton}>
            {[
              a.unmeasurable ? `${num(a.unmeasurable)} unreadable` : null,
              a.yearFailed ? `${num(a.yearFailed)} year lookup failed` : null,
              a.analysisFailed ? `${num(a.analysisFailed)} analysis gave up` : null,
              a.damaged ? `${num(a.damaged)} damaged (corrupt frames)` : null,
            ].filter(Boolean).join(' · ')}. The CSV lists each one, what went wrong and where its file lives.
          </StatusRow>
        )}
        {a && (a.remeasureManual ?? 0) > 0 && (
          <StatusRow tone="todo"
            title={<><span className="mono-num">{plural(a.remeasureManual ?? 0, 'track')}</span> to re-measure that no run takes by itself</>}
            action={byHand > 0 ? undefined : csvButton}>
            The CSV names each track&rsquo;s measure, and <code>npm run analyze -- --facets &lt;measure&gt;</code> takes
            it. A tail first needs its edges measured (<code>--facets edges</code>); after that, the runs take it.
          </StatusRow>
        )}
        {a && a.remeasure > 0 && (
          <StatusRow tone="auto"
            title={<><span className="mono-num">{plural(a.remeasure, 'track')}</span> will be re-measured automatically</>}
            action={byHand > 0 || (a.remeasureManual ?? 0) > 0 ? undefined : csvButton}>
            Analysis runs take them, a batch each run. Nothing for you to do.
          </StatusRow>
        )}
        {children}
      </StatusList>
    </TooltipProvider>
  );
}
