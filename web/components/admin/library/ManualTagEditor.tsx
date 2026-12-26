'use client';

import type { ChangeEvent } from 'react';
import { useState } from 'react';
import { Btn, Eyebrow, Pill, Seg } from '../ui';
import FoldChips from '../FoldChips';
import { cn } from '../../../lib/cn';
 
import { SkeletonText } from '@/components/ui/skeleton';
import type { Track } from './types';
import { AdminResponseError } from '../../../lib/admin-query';
import { libraryKeys } from './queries';
import { useAdminQuery } from './useAdminQuery';
import { languageLabel } from './language-labels';

const ENERGY_SEG: { id: string; label: string }[] = [
  { id: 'none', label: 'none' },
  { id: 'low', label: 'low' },
  { id: 'medium', label: 'med' },
  { id: 'high', label: 'high' },
];

// Browser half of era-suspect.storedYearUntrusted: the walk's verdict wins once
// known (an operator's Trust override stores it as false on a flagged
// compilation), and Navidrome's raw flag decides only for an unwalked row.
function yearSuspect(track: Track): boolean {
  return track.eraUntrusted != null ? !!track.eraUntrusted : !!track.isCompilation;
}

// Browser half of show-filter.resolveEraYear, mirrored (the resolver is not a
// schema, so not in the generated mirror). Keep the precedence in step.
function eraYearOf(track: Track): number | null {
  const oy = Number(track.originalYear);
  if (Number.isFinite(oy) && oy > 0) return oy;
  // isCompilation is unset on the reissue anthologies eraUntrusted exists to
  // catch (#1418), so the composed verdict decides.
  if (yearSuspect(track)) return null;
  const y = Number(track.year);
  return Number.isFinite(y) && y > 0 ? y : null;
}

// Where the era year came from. 'album-tag' is flagged as weak: on a reissue the
// album's originalReleaseDate is the reissue's date (#1418).
function eraSourceNote(track: Track): string {
  const era = eraYearOf(track);
  if (era == null) {
    return yearSuspect(track)
      ? 'no era year — the album’s date is the release’s, and the real one is unresolved, so era-bounded shows skip this track'
      : 'no era year — this track is invisible to era-bounded shows';
  }
  switch (track.originalYearSource) {
    case 'manual':      return `${era} · set by hand`;
    case 'musicbrainz': return `${era} · from MusicBrainz`;
    case 'discogs':     return `${era} · from Discogs`;
    case 'album-tag':   return `${era} · from the album tag — on a reissue this is the reissue’s date`;
    default:            return `${era} · the file’s own year`;
  }
}

interface TrackFileInfo {
  filePath: string | null;
  fileSuffix: string | null;
  fileSize: number | null;
  bitRate: number | null;
}

function fileMeta(f: TrackFileInfo): string {
  const parts: string[] = [];
  if (f.fileSuffix) parts.push(f.fileSuffix.toUpperCase());
  if (f.bitRate) parts.push(`${f.bitRate} kbps`);
  if (f.fileSize) parts.push(`${(f.fileSize / 1048576).toFixed(1)} MB`);
  return parts.join(' · ');
}

// The file behind the row, read when the editor opens: two copies of one song
// look identical in every list, and only the path tells them apart.
function TrackFileLine({ id }: { id: string }) {
  const q = useAdminQuery<TrackFileInfo>({
    key: libraryKeys.trackFile(id),
    path: `/library/track/${encodeURIComponent(id)}/file`,
    staleTime: 5 * 60_000,
  });
  const f = q.data;
  return (
    <div className="grid gap-1.5">
      <Eyebrow>file</Eyebrow>
      {q.isError ? (
        <span className="text-[11px] text-muted">
          {q.error instanceof AdminResponseError && q.error.status === 404
            ? 'not in the library index'
            : 'could not read the file'}
        </span>
      ) : !f ? (
        <SkeletonText lines={1} />
      ) : (
        <div className="grid min-w-0 gap-0.5">
          <span className="font-mono text-[11px] break-all text-ink" title={f.filePath ?? undefined}>
            {f.filePath || 'no path recorded'}
          </span>
          {fileMeta(f) && <span className="text-[11px] text-muted">{fileMeta(f)}</span>}
        </div>
      )}
    </div>
  );
}

export function ManualTagEditor(props: {
  track: Track;
  vocab: string[];
  busy: boolean;
  languageBusy: boolean;
  eraBusy: boolean;
  onSave: (moods: string[], energy: string | null, applyToAlbum: boolean) => void;
  onSaveLanguage: (language: string | null, applyToAlbum: boolean) => void;
  onSaveEraYear: (originalYear: number | null, applyToAlbum: boolean) => void;
  onCancel: () => void;
  // Likes on the track, operator's and listeners' alike: the one place to clear
  // them (the heart only ever removes the operator's own). Omitted, or 0: no button.
  likeCount?: number;
  // likesBusy: any like write on the track (heart or clear) is in flight, so the
  // button is disabled. clearingLikes: that write is this clear, so it says so.
  likesBusy?: boolean;
  clearingLikes?: boolean;
  onClearLikes?: () => void;
}) {
  const { track, vocab, busy, languageBusy, eraBusy } = props;
  const [sel, setSel] = useState<string[]>((track.moods || []).slice(0, 3));
  const [energy, setEnergy] = useState<string>(track.energy || 'none');
  const [applyToAlbum, setApplyToAlbum] = useState(false);
  // Seeded from the manual override only, never the resolved era year: a
  // prefilled guess gets "confirmed" into an override that outranks every later fix.
  const [eraInput, setEraInput] = useState<string>(
    track.originalYearSource === 'manual' && track.originalYear != null ? String(track.originalYear) : '',
  );
  const [languageInput, setLanguageInput] = useState<string>(
    track.language?.source === 'manual' ? track.language.primaryLanguage ?? '' : '',
  );

  const toggle = (m: string) =>
    setSel(cur => cur.includes(m) ? cur.filter(x => x !== m) : (cur.length >= 3 ? cur : [...cur, m]));
  const energyVal = energy === 'none' ? null : energy;

  const eraTyped = eraInput.trim();
  const eraParsed = /^\d{4}$/.test(eraTyped) ? Number(eraTyped) : null;
  const eraValid = eraParsed != null && eraParsed >= 1900 && eraParsed <= new Date().getFullYear() + 1;
  const hasOverride = track.originalYearSource === 'manual';
  const hasLanguageOverride = track.language?.source === 'manual';
  const languageTyped = languageInput.trim();

  return (
    // Renders as a sibling of .lib-row, so the testid is the only way to scope to it.
    <div data-testid="manual-tag-editor" className="grid gap-3 border-b border-ink bg-[var(--ink-softer)] px-4 py-3">
      <TrackFileLine id={track.id} />
      <div className="grid gap-1.5">
        <Eyebrow>moods · up to 3</Eyebrow>
        <FoldChips limit={9} noun="moods" className="gap-1.5" keep={i => sel.includes(vocab[i] ?? '')}>
          {vocab.length === 0 && <SkeletonText lines={1} />}
          {vocab.map(m => {
            const on = sel.includes(m);
            // Pass `disabled` rather than dropping onClick: without a handler the
            // Pill falls back to a Badge <span>, unfocusable and unannounced.
            const unavailable = busy || (!on && sel.length >= 3);
            return (
              <Pill
                key={m}
                tone={on ? 'accent' : 'default'}
                pressed={on}
                disabled={unavailable}
                onClick={() => toggle(m)}
                className={cn(unavailable && !on && 'opacity-40')}
              >
                {m}
              </Pill>
            );
          })}
        </FoldChips>
      </div>
      <div className="grid gap-1.5">
        <Eyebrow>energy</Eyebrow>
        <div><Seg value={energy} options={ENERGY_SEG} onChange={setEnergy} /></div>
      </div>
      <div className="grid gap-1.5">
        <Eyebrow>language · ISO 639-3 or name</Eyebrow>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            aria-label="manual language"
            placeholder={track.language?.primaryLanguage ? `automatic: ${languageLabel(track.language.primaryLanguage)}` : 'e.g. eng, hin, Scots'}
            value={languageInput}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setLanguageInput(e.target.value)}
            disabled={languageBusy}
            className="w-[15rem] rounded border border-ink bg-transparent px-2 py-1 text-[12px] text-ink"
          />
          <Btn
            sm
            tone="accent"
            onClick={() => props.onSaveLanguage(languageTyped || null, applyToAlbum)}
            disabled={languageBusy || busy || eraBusy || (!languageTyped && !hasLanguageOverride)}
          >
            {languageBusy ? 'Saving…' : languageTyped ? 'Set language' : 'Clear override'}
          </Btn>
        </div>
        <p className="mt-1 max-w-[68ch] text-[11px] leading-[1.6] text-muted">
          Manual language wins over automatic detection. Use a standard name or
          code; it is stored as ISO 639-3 and can be cleared later.
        </p>
      </div>
      <div className="grid gap-1.5">
        <Eyebrow>original year · era</Eyebrow>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            inputMode="numeric"
            aria-label="original recording year"
            placeholder={track.year ? `file says ${track.year}` : 'yyyy'}
            value={eraInput}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setEraInput(e.target.value)}
            disabled={eraBusy}
            className="w-[9.5rem] rounded border border-ink bg-transparent px-2 py-1 text-[12px] text-ink"
          />
          <Btn
            sm
            tone="accent"
            onClick={() => props.onSaveEraYear(eraParsed, applyToAlbum)}
            disabled={eraBusy || !eraValid}
          >
            {eraBusy ? 'Saving…' : 'Set year'}
          </Btn>
          {hasOverride && (
            <Btn sm tone="danger" onClick={() => props.onSaveEraYear(null, applyToAlbum)} disabled={eraBusy}>
              Clear override
            </Btn>
          )}
        </div>
        <p className="mt-1 max-w-[68ch] text-[11px] leading-[1.6] text-muted">
          {eraSourceNote(track)}. Set the real recording year here — it
          outranks the album tag and MusicBrainz, and drives era shows, the
          DJ&rsquo;s intro and the player&rsquo;s year.
        </p>
      </div>
      <label className="flex items-center gap-2 text-[12px] text-ink">
        <input
          type="checkbox"
          checked={applyToAlbum}
          onChange={(e: ChangeEvent<HTMLInputElement>) => setApplyToAlbum(e.target.checked)}
          disabled={busy || languageBusy || eraBusy}
        />
        apply to whole album{track.album ? ` “${track.album}”` : ''}
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Btn sm tone="accent" onClick={() => props.onSave(sel, energyVal, applyToAlbum)} disabled={busy || languageBusy || eraBusy || sel.length === 0}>
          {busy ? 'Saving…' : 'Save tags'}
        </Btn>
        <Btn sm tone="danger" onClick={() => props.onSave([], null, applyToAlbum)} disabled={busy || languageBusy || eraBusy}>
          Clear tags
        </Btn>
        {props.onClearLikes && (props.likeCount ?? 0) > 0 && (
          <Btn
            sm
            tone="danger"
            onClick={props.onClearLikes}
            disabled={busy || eraBusy || !!props.likesBusy || !!props.clearingLikes}
            title="drops listener likes too: un-hearting only removes yours"
          >
            {props.clearingLikes ? 'Clearing…' : `Clear all likes (${props.likeCount})`}
          </Btn>
        )}
        <Btn sm onClick={props.onCancel} disabled={busy || languageBusy || eraBusy}>Cancel</Btn>
      </div>
    </div>
  );
}
