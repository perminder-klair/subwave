'use client';

// The recipe rail: what the set should be, said once at the top (a vibe, a
// starting point, seeds, a length and a shape) with the filters folded under
// it. A folded section says what it holds in chips, so the whole recipe reads
// without opening anything and a filter set an hour ago is never a surprise.
//
// The form itself belongs to the panel (it is also the `recipe` a synced save
// stores); this file only renders it. The three search boxes are local: an
// uncommitted query is not part of the recipe.

import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useDebounceValue } from 'usehooks-ts';
import { ChevronDown, ChevronRight, Plus, RotateCcw } from 'lucide-react';
import { Controller } from 'react-hook-form';
import type { Control } from 'react-hook-form';
import type { AdminFetch } from '@/lib/admin-query';
import { Button } from '../../ui/button';
import { Switch } from '../../ui/switch';
import { ScrollArea } from '../../ui/scroll-area';
import { cn } from '../../../lib/cn';
import { TextField, TextareaField, SwitchField, ToggleGroupField } from '../../../lib/form-fields';
import { Eyebrow } from '../ui';
import FoldChips from '../FoldChips';
import { Chip, DualRange, Eyeb, Tog } from './bits';
import { usePlaylistGenresQuery, usePlaylistMatchQuery, usePlaylistSearchQuery } from './queries';
import type { RecipeFormValues, RecipePreset } from './recipe';
import {
  MINUTES_MAX, MINUTES_MIN, PRESETS, catalogueSummary, hasCountableFilter, rulesSummary, soundSummary,
} from './recipe';
import type { GenMode } from './types';
import {
  ARCS, BPM_MAX, BPM_MIN, BPM_STEP, ENERGIES, LEN_MAX, LEN_STEP, YEAR_MAX, YEAR_MIN, fmtDur,
} from './types';

const searchInputClass =
  'w-full border border-separator-strong bg-field px-[11px] py-[9px] text-sm text-ink outline-none placeholder:text-muted/60 focus:border-ink';
const dropdownClass = 'absolute z-20 max-h-64 w-full overflow-auto border border-t-0 border-ink bg-bg';
const optionClass =
  'flex w-full items-center justify-between gap-2 border-b border-separator-soft px-[11px] py-2 text-left last:border-b-0 hover:bg-ink-soft';

// A folded group of filters. Shut, it lists what is set; open, it is the
// controls. The body stays mounted only while open, so a shut section costs
// nothing and its summary is the one account of what it holds.
function Section({ title, summary, open, onToggle, children }: {
  title: string;
  summary: string[];
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <div className="border-t border-separator-strong">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-start justify-between gap-3 py-3 text-left"
      >
        <span className="min-w-0">
          <span className="flex items-center gap-2">
            <Eyeb>{title}</Eyeb>
            {summary.length > 0 && (
              <span className="grid min-w-[16px] place-items-center bg-[var(--accent)] px-1 font-mono text-[9px] font-bold text-white">
                {summary.length}
              </span>
            )}
          </span>
          {!open && (
            <span className="mt-1.5 flex flex-wrap gap-1">
              {summary.length === 0
                ? <span className="font-mono text-[10px] text-muted">nothing set</span>
                : summary.map(s => (
                  <span key={s} className="border border-separator-strong px-[5px] py-px font-mono text-[9px] tracking-[0.04em] text-ink uppercase">{s}</span>
                ))}
            </span>
          )}
        </span>
        {open ? <ChevronDown className="mt-0.5 size-4 flex-none text-muted" /> : <ChevronRight className="mt-0.5 size-4 flex-none text-muted" />}
      </button>
      {open && <div className="pb-4">{children}</div>}
    </div>
  );
}

export function RecipeRail({
  adminFetch, queryEnabled, control, values, seedArtist, onSeedArtist, moodOptions,
  generating, hasIntent, hasTracks, restoredFrom, onPreset, onReset, onGenerate,
}: {
  adminFetch: AdminFetch;
  queryEnabled: boolean;
  control: Control<RecipeFormValues>;
  values: RecipeFormValues;
  seedArtist: string;
  onSeedArtist: (artist: string) => void;
  moodOptions: string[];
  generating: boolean;
  hasIntent: boolean;
  hasTracks: boolean;
  // The synced playlist this rail was restored from, when it was.
  restoredFrom: string | null;
  onPreset: (preset: RecipePreset) => void;
  onReset: () => void;
  onGenerate: (mode: GenMode) => void;
}) {
  const [openSections, setOpenSections] = useState({ sound: true, catalogue: false, rules: false });
  const toggle = (k: keyof typeof openSections) => setOpenSections(s => ({ ...s, [k]: !s[k] }));

  const [genreInput, setGenreInput] = useState('');
  const [seedQuery, setSeedQuery] = useState('');
  const [artistQuery, setArtistQuery] = useState('');
  const [genreRequested, setGenreRequested] = useState(false);

  // The suggestion boxes search /dj/search on a 250ms debounce and ignore
  // queries under two characters. Blanking the term clears the dropdown off the
  // RAW query, so backspacing feels instant.
  const [debouncedSeedQuery] = useDebounceValue(seedQuery, 250);
  const [debouncedArtistQuery] = useDebounceValue(artistQuery, 250);
  const seedTerm = seedQuery.trim().length < 2 ? '' : debouncedSeedQuery.trim();
  const artistTerm = artistQuery.trim().length < 2 ? '' : debouncedArtistQuery.trim();
  const seedQueryResult = usePlaylistSearchQuery(adminFetch, 'seed', seedTerm);
  const artistQueryResult = usePlaylistSearchQuery(adminFetch, 'artist', artistTerm);
  const genresQuery = usePlaylistGenresQuery(adminFetch, queryEnabled && genreRequested);

  const seedResults = useMemo(() => (seedTerm
    ? (seedQueryResult.data ?? (seedQueryResult.isError ? [] : null))
    : null), [seedTerm, seedQueryResult.data, seedQueryResult.isError]);
  const genreList = useMemo(() => (genreRequested
    ? (genresQuery.data ?? (genresQuery.isError ? [] : null))
    : null), [genreRequested, genresQuery.data, genresQuery.isError]);

  const genreSuggestions = useMemo(() => {
    if (!genreList) return null;
    const q = genreInput.trim().toLowerCase();
    if (!q) return null;
    const chosen = new Set(values.genres.map(g => g.toLowerCase()));
    return genreList
      .filter(g => g.value.toLowerCase().includes(q) && !chosen.has(g.value.toLowerCase()))
      .slice(0, 8);
  }, [genreList, genreInput, values.genres]);

  // Artist-filter search uses the raw cached rows; selected artists stay local
  // and filter the observer result without becoming part of the server key.
  const artistResults = useMemo(() => {
    if (!artistTerm) return null;
    if (!artistQueryResult.data) return artistQueryResult.isError ? [] : null;
    const seen = new Set(values.artists.map(a => a.toLowerCase()));
    const names: string[] = [];
    for (const row of artistQueryResult.data) {
      const artist = (row.artist || '').trim();
      if (artist && !seen.has(artist.toLowerCase())) {
        seen.add(artist.toLowerCase());
        names.push(artist);
      }
      if (names.length >= 6) break;
    }
    return names;
  }, [artistTerm, artistQueryResult.data, artistQueryResult.isError, values.artists]);

  // Distinct artists in the seed results — the "seed the artist" rows.
  const seedArtists = useMemo(() => {
    if (!seedResults) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const r of seedResults) {
      const a = (r.artist || '').trim();
      if (a && !seen.has(a.toLowerCase())) { seen.add(a.toLowerCase()); out.push(a); }
      if (out.length >= 2) break;
    }
    return out;
  }, [seedResults]);

  // The estimate counts only what library.db can filter (POST /playlists/match),
  // so it is asked for, and worded, only when one of those filters is set.
  const countable = hasCountableFilter(values);
  const matchKnobs = useMemo(() => JSON.stringify({
    moods: values.moods,
    energies: values.energies,
    instrumentalOnly: values.instrumentalOnly,
    eras: values.yearFrom > YEAR_MIN || values.yearTo < YEAR_MAX
      ? [{ fromYear: values.yearFrom > YEAR_MIN ? values.yearFrom : null, toYear: values.yearTo < YEAR_MAX ? values.yearTo : null }]
      : [],
  }), [values.moods, values.energies, values.instrumentalOnly, values.yearFrom, values.yearTo]);
  const [debouncedKnobs] = useDebounceValue(matchKnobs, 450);
  const matchQuery = usePlaylistMatchQuery(adminFetch, debouncedKnobs, queryEnabled && countable);
  const match = countable ? matchQuery.data : undefined;

  const sound = soundSummary(values);
  const catalogue = catalogueSummary(values);
  const rules = rulesSummary(values);
  const byMinutes = values.lengthUnit === 'minutes';

  return (
    <aside className="flex min-h-0 flex-none flex-col border-b border-ink lg:w-[380px] lg:border-r lg:border-b-0">
      <ScrollArea className="min-h-0 flex-1">
        <div className="px-5 pt-4 pb-[26px]">

          <div className="mb-1.5 flex items-center justify-between">
            <Eyebrow className="text-vermilion">recipe</Eyebrow>
            <button
              type="button"
              onClick={onReset}
              className="flex items-center gap-1 font-mono text-[10px] text-muted hover:text-ink"
              title="clear the recipe back to a blank rail"
            >
              <RotateCcw className="size-3" /> reset
            </button>
          </div>
          <h1 className="mb-3 text-[20px] font-extrabold tracking-[-0.02em]">
            Describe the set
          </h1>

          {restoredFrom && (
            <p className="mb-3.5 border border-[var(--accent)] px-2.5 py-2 font-mono text-[10px] leading-[1.5] text-ink">
              This is the recipe “{restoredFrom}” syncs from. Change it and Update to change what future syncs add.
            </p>
          )}

          <TextareaField
            control={control}
            name="prompt"
            label="Vibe"
            rows={3}
            placeholder={'“rainy sunday jazz that warms up halfway through”'}
            className="mb-2.5"
          />

          <div className="mb-[22px]">
            <div className="mb-1.5 font-mono text-[10px] text-muted">or start from</div>
            <div className="flex flex-wrap gap-1.5">
              {PRESETS.map(p => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => onPreset(p)}
                  title={p.hint}
                  className="border border-separator-strong bg-bg px-2 py-1 font-mono text-[10px] font-semibold tracking-[0.03em] text-ink transition hover:border-ink"
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <Controller
            control={control}
            name="seeds"
            render={({ field: seedsField }) => (
              <div className="mb-[22px]">
                <div className="mb-[7px] flex items-center justify-between">
                  <Eyeb>Seeds</Eyeb>
                  <span className="font-mono text-[10px] text-muted">optional</span>
                </div>
                <div className="relative">
                  <input
                    value={seedQuery}
                    onChange={e => setSeedQuery(e.target.value)}
                    placeholder="Search a track or artist to anchor on…"
                    aria-label="Search seeds"
                    className={searchInputClass}
                  />
                  {seedResults && (seedResults.length > 0 || seedArtists.length > 0) && (
                    <div className={dropdownClass}>
                      {seedResults.map(s => (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => {
                            if (!seedsField.value.some(x => x.id === s.id)) {
                              seedsField.onChange([...seedsField.value, { id: s.id, title: s.title || '', artist: s.artist || '' }]);
                            }
                            setSeedQuery('');
                          }}
                          className={optionClass}
                        >
                          <span className="min-w-0">
                            <span className="block truncate text-[13px]">{s.title}</span>
                            <span className="block truncate font-mono text-[10px] text-muted">{s.artist}</span>
                          </span>
                          <Plus className="size-3.5 flex-none text-muted" />
                        </button>
                      ))}
                      {seedArtists.map(a => (
                        <button
                          key={a}
                          type="button"
                          onClick={() => { onSeedArtist(a); setSeedQuery(''); }}
                          className={optionClass}
                        >
                          <span className="min-w-0">
                            <span className="block truncate text-[13px] text-vermilion">Artist · {a}</span>
                            <span className="block font-mono text-[10px] text-muted">seed everything similar to this artist</span>
                          </span>
                          <Plus className="size-3.5 flex-none text-vermilion" />
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                {(seedsField.value.length > 0 || seedArtist) && (
                  <div className="mt-2.5 flex flex-wrap gap-[7px]">
                    {seedsField.value.map(s => (
                      <Chip key={s.id} onRemove={() => seedsField.onChange(seedsField.value.filter(x => x.id !== s.id))}>
                        {s.title}{s.artist ? ` · ${s.artist}` : ''}
                      </Chip>
                    ))}
                    {seedArtist && (
                      <Chip accent onRemove={() => onSeedArtist('')}>Artist · {seedArtist}</Chip>
                    )}
                  </div>
                )}
              </div>
            )}
          />

          <div className="mb-5 grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
            {byMinutes ? (
              <TextField
                control={control}
                name="minutes"
                label="Target length"
                numeric
                min={MINUTES_MIN}
                max={MINUTES_MAX}
                description={`${MINUTES_MIN}–${MINUTES_MAX} minutes · at most 60 tracks`}
              />
            ) : (
              <TextField
                control={control}
                name="count"
                label="Target length"
                numeric
                description="5–60 tracks"
              />
            )}
            <ToggleGroupField
              control={control}
              name="lengthUnit"
              label="In"
              options={[{ value: 'tracks', label: 'Tracks' }, { value: 'minutes', label: 'Minutes' }]}
            />
          </div>

          <ToggleGroupField
            control={control}
            name="arc"
            label="Energy arc"
            className="mb-5"
            options={ARCS.map(a => ({ value: a.id, label: a.label }))}
          />

          <Section title="Sound" summary={sound} open={openSections.sound} onToggle={() => toggle('sound')}>
            <Controller
              control={control}
              name="moods"
              render={({ field: moodsField }) => (
                <div className="mb-5">
                  <div className="mb-[9px]"><Eyeb muted>Moods</Eyeb></div>
                  <FoldChips limit={8} noun="moods" className="gap-1.5" keep={i => moodsField.value.includes(moodOptions[i] ?? '')}>
                    {moodOptions.map(m => (
                      <Tog
                        key={m}
                        on={moodsField.value.includes(m)}
                        onClick={() => moodsField.onChange(
                          moodsField.value.includes(m) ? moodsField.value.filter(x => x !== m) : [...moodsField.value, m],
                        )}
                      >
                        {m}
                      </Tog>
                    ))}
                  </FoldChips>
                </div>
              )}
            />

            <Controller
              control={control}
              name="energies"
              render={({ field: energiesField }) => (
                <div className="mb-5">
                  <div className="mb-[9px]"><Eyeb muted>Energy levels</Eyeb></div>
                  <div className="flex flex-wrap gap-1.5">
                    {ENERGIES.map(e => (
                      <Tog
                        key={e}
                        on={energiesField.value.includes(e)}
                        onClick={() => energiesField.onChange(
                          energiesField.value.includes(e) ? energiesField.value.filter(x => x !== e) : [...energiesField.value, e],
                        )}
                      >
                        {e.charAt(0).toUpperCase() + e.slice(1)}
                      </Tog>
                    ))}
                  </div>
                </div>
              )}
            />

            <div className="mb-5">
              <div className="mb-[9px] flex items-center justify-between">
                <Eyeb muted>Tempo</Eyeb>
                <div className="flex items-center gap-2.5">
                  {values.bpmOn && (
                    <span className="font-mono text-[11px] font-bold text-vermilion">
                      {values.minBpm > BPM_MIN && values.maxBpm < BPM_MAX ? `${values.minBpm} – ${values.maxBpm} bpm`
                        : values.minBpm > BPM_MIN ? `≥ ${values.minBpm} bpm`
                          : values.maxBpm < BPM_MAX ? `≤ ${values.maxBpm} bpm`
                            : 'any bpm'}
                    </span>
                  )}
                  <Controller
                    control={control}
                    name="bpmOn"
                    render={({ field }) => (
                      <Switch checked={field.value} onCheckedChange={field.onChange} aria-label="Limit tempo" />
                    )}
                  />
                </div>
              </div>
              <Controller control={control} name="minBpm" render={({ field: lo }) => (
                <Controller control={control} name="maxBpm" render={({ field: hi }) => (
                  <DualRange
                    min={BPM_MIN} max={BPM_MAX} step={BPM_STEP}
                    lo={lo.value} hi={hi.value} disabled={!values.bpmOn}
                    onLo={lo.onChange} onHi={hi.onChange}
                    loLabel="minimum tempo in bpm"
                    hiLabel="maximum tempo in bpm"
                  />
                )} />
              )} />
              <div className="mt-[5px] flex justify-between font-mono text-[9px] text-muted">
                <span>{BPM_MIN}</span>
                <span>{BPM_MAX} bpm</span>
              </div>
            </div>

            <SwitchField control={control} name="instrumentalOnly" label="Instrumental only" description="skip vocal-forward tracks · best-effort" />
          </Section>

          <Section title="Catalogue" summary={catalogue} open={openSections.catalogue} onToggle={() => toggle('catalogue')}>
            <div className="mb-5">
              <div className="mb-[9px] flex items-center justify-between">
                <Eyeb muted>Release year</Eyeb>
                <span className={cn(
                  'font-mono text-[11px]',
                  values.yearFrom > YEAR_MIN || values.yearTo < YEAR_MAX ? 'font-bold text-vermilion' : 'text-muted',
                )}>
                  {values.yearFrom > YEAR_MIN && values.yearTo < YEAR_MAX ? `${values.yearFrom} – ${values.yearTo}`
                    : values.yearFrom > YEAR_MIN ? `since ${values.yearFrom}`
                      : values.yearTo < YEAR_MAX ? `until ${values.yearTo}`
                        : 'any year'}
                </span>
              </div>
              <Controller control={control} name="yearFrom" render={({ field: lo }) => (
                <Controller control={control} name="yearTo" render={({ field: hi }) => (
                  <DualRange
                    min={YEAR_MIN} max={YEAR_MAX} step={1}
                    lo={lo.value} hi={hi.value}
                    onLo={lo.onChange} onHi={hi.onChange}
                    loLabel="earliest release year"
                    hiLabel="latest release year"
                  />
                )} />
              )} />
              <div className="mt-[5px] flex justify-between font-mono text-[9px] text-muted">
                <span>{YEAR_MIN}</span>
                <span>{YEAR_MAX}</span>
              </div>
            </div>

            <Controller
              control={control}
              name="genres"
              render={({ field: genresField }) => {
                const addGenre = () => {
                  const g = genreInput.trim().replace(/,+$/, '');
                  if (g && !genresField.value.some(x => x.toLowerCase() === g.toLowerCase())) genresField.onChange([...genresField.value, g]);
                  setGenreInput('');
                };
                return (
                  <div className="mb-5">
                    <div className="mb-[9px]"><Eyeb muted>Genres</Eyeb></div>
                    <div className="relative">
                      <input
                        value={genreInput}
                        onChange={e => setGenreInput(e.target.value)}
                        // The vocabulary is fetched once, on first focus;
                        // suggestions filter locally.
                        onFocus={() => setGenreRequested(true)}
                        onKeyDown={e => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addGenre(); } }}
                        onBlur={() => { if (genreInput.trim()) addGenre(); }}
                        placeholder="Add a genre…"
                        aria-label="Add a genre"
                        className={searchInputClass}
                      />
                      {genreSuggestions && genreSuggestions.length > 0 && (
                        <div className={dropdownClass}>
                          {genreSuggestions.map(g => (
                            <button
                              key={g.value}
                              type="button"
                              // preventDefault on mousedown so the input's onBlur
                              // doesn't commit raw text before this click lands.
                              onMouseDown={e => e.preventDefault()}
                              onClick={() => {
                                genresField.onChange(
                                  genresField.value.some(x => x.toLowerCase() === g.value.toLowerCase()) ? genresField.value : [...genresField.value, g.value],
                                );
                                setGenreInput('');
                              }}
                              className={optionClass}
                            >
                              <span className="truncate text-[13px]">{g.value}</span>
                              <span className="flex flex-none items-center gap-2 font-mono text-[10px] text-muted">
                                {g.songCount} tracks <Plus className="size-3.5" />
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    {genresField.value.length > 0 && (
                      <div className="mt-2.5 flex flex-wrap gap-[7px]">
                        {genresField.value.map(g => (
                          <Chip key={g} onRemove={() => genresField.onChange(genresField.value.filter(x => x !== g))}>{g}</Chip>
                        ))}
                      </div>
                    )}
                  </div>
                );
              }}
            />

            <Controller
              control={control}
              name="artists"
              render={({ field: artistsField }) => (
                <div className="mb-5">
                  <div className="mb-[9px] flex items-center justify-between">
                    <Eyeb muted>Artists</Eyeb>
                    <span className="font-mono text-[10px] text-muted">only these artists</span>
                  </div>
                  <div className="relative">
                    <input
                      value={artistQuery}
                      onChange={e => setArtistQuery(e.target.value)}
                      placeholder="Add an artist…"
                      aria-label="Add an artist"
                      className={searchInputClass}
                    />
                    {artistResults && artistResults.length > 0 && (
                      <div className={dropdownClass}>
                        {artistResults.map(a => (
                          <button
                            key={a}
                            type="button"
                            onClick={() => {
                              if (!artistsField.value.some(x => x.toLowerCase() === a.toLowerCase())) artistsField.onChange([...artistsField.value, a]);
                              setArtistQuery('');
                            }}
                            className={optionClass}
                          >
                            <span className="truncate text-[13px]">{a}</span>
                            <Plus className="size-3.5 flex-none text-muted" />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  {artistsField.value.length > 0 && (
                    <div className="mt-2.5 flex flex-wrap gap-[7px]">
                      {artistsField.value.map(a => (
                        <Chip key={a} onRemove={() => artistsField.onChange(artistsField.value.filter(x => x !== a))}>{a}</Chip>
                      ))}
                    </div>
                  )}
                </div>
              )}
            />

            <div className="mb-5">
              <div className="mb-[9px] flex items-center justify-between">
                <Eyeb muted>Track length</Eyeb>
                <div className="flex items-center gap-2.5">
                  {values.capOn && (
                    <span className="font-mono text-[11px] font-bold text-vermilion">
                      {values.minSec > 0 && values.maxSec < LEN_MAX ? `${fmtDur(values.minSec)} – ${fmtDur(values.maxSec)}`
                        : values.minSec > 0 ? `≥ ${fmtDur(values.minSec)}`
                          : values.maxSec < LEN_MAX ? `≤ ${fmtDur(values.maxSec)}`
                            : 'any'}
                    </span>
                  )}
                  <Controller
                    control={control}
                    name="capOn"
                    render={({ field }) => (
                      <Switch checked={field.value} onCheckedChange={field.onChange} aria-label="Limit track length" />
                    )}
                  />
                </div>
              </div>
              <Controller control={control} name="minSec" render={({ field: lo }) => (
                <Controller control={control} name="maxSec" render={({ field: hi }) => (
                  <DualRange
                    min={0} max={LEN_MAX} step={LEN_STEP}
                    lo={lo.value} hi={hi.value} disabled={!values.capOn}
                    onLo={lo.onChange} onHi={hi.onChange}
                    loLabel="minimum track length in seconds"
                    hiLabel="maximum track length in seconds"
                  />
                )} />
              )} />
              <div className="mt-[5px] flex justify-between font-mono text-[9px] text-muted">
                <span>{values.capOn && values.minSec > 0 ? `min ${fmtDur(values.minSec)}` : 'no min'}</span>
                <span>{values.capOn && values.maxSec < LEN_MAX ? `max ${fmtDur(values.maxSec)}` : 'no max'}</span>
              </div>
            </div>

            <SwitchField control={control} name="recentlyAdded" label="Recently added" description="source from new library arrivals" />
          </Section>

          <Section title="Rules" summary={rules} open={openSections.rules} onToggle={() => toggle('rules')}>
            <TextField
              control={control}
              name="artistSpacing"
              label="Artist spacing"
              numeric
              description="0–5 · minimum tracks between repeats of the same artist, 0 = off"
              className="mb-5"
            />
            <SwitchField control={control} name="excludeRecent" label="Skip recent plays" description="leave out anything that aired in the last 24 hours" />
          </Section>
        </div>
      </ScrollArea>

      <div className="flex-none border-t border-ink bg-bar px-5 py-3.5">
        {match && (
          <div className="mb-2 font-mono text-[10px] leading-[1.5] text-muted" role="status">
            About <b className="text-ink">{match.total.toLocaleString()}</b> of {match.library.toLocaleString()} library tracks fit the mood, energy, year and vocal filters.
            {match.total === 0 && <span className="text-vermilion"> Loosen one before generating.</span>}
          </div>
        )}
        <div className="mb-[9px] flex gap-2">
          <Button
            variant="accent"
            className="h-10 flex-1"
            disabled={generating || !hasIntent}
            onClick={() => onGenerate('fresh')}
          >
            {generating ? 'Assembling…' : 'Generate'}
          </Button>
          <Button
            variant="secondary"
            className="h-10"
            disabled={generating || !hasTracks}
            onClick={() => onGenerate('regenerate')}
            title="new set, same recipe — excludes current tracks"
          >
            Regenerate
          </Button>
          <Button
            variant="ghost"
            className="h-10"
            disabled={generating || !hasTracks}
            onClick={() => onGenerate('more')}
            title="append new matches"
          >
            More
          </Button>
        </div>
        <div className="font-mono text-[10px] leading-[1.5] text-muted">
          Regenerate excludes current tracks · More appends new matches. Needs a vibe, seed, or any filter.
        </div>
      </div>
    </aside>
  );
}
