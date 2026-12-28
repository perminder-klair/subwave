'use client';

import { ShowPreparationField } from './ShowPreparationField';

// Inline show editor. Fields bind to react-hook-form via `control`+`index`
// (`shows.${index}.<field>`); ShowsPanel.saveShow persists the single row.
// Keyed by show id at the call site, so switching shows remounts and clears
// the AiFill box and genreDraft buffer (neither is form data).

import type { ChangeEvent, ComponentProps, ReactNode, RefObject } from 'react';
import { useId, useMemo, useState } from 'react';
import { useController, type Control, type FieldErrors, type UseFormTrigger } from 'react-hook-form';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { Field, FieldTitle, FieldDescription, FieldError } from '../../ui/field';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem, SelectGroup } from '../../ui/select';
import { Btn, Eyebrow } from '../ui';
import { ShowEditorLayout, ShowEditorSection, ShowFieldHelp } from './ShowEditorLayout';
import { TagField } from '../TagField';
import { EditorDialog, EditorFooter } from '../../ui/editor-dialog';
import { AiFill } from '../AiFill';
import GenreSuggest from '../GenreSuggest';
import {
  AllowlistSkipNotice,
  GuestPersonaPicker,
  IMAGING_PICKER_COPY,
  ThemePicker,
  PlaylistPicker,
} from './ShowPickers';
import { cn } from '../../../lib/cn';
import { fieldAria } from '@/lib/form';
import { SelectField, SwitchField, TextField, TextareaField, ToggleGroupField } from '@/lib/form-fields';
import {
  ALBUM_KIND_OPTIONS,
  ANY_SENTINEL,
  INHERIT_SENTINEL,
  DECADES,
  ENERGY_OPTIONS,
  FILTER_VALUES_MAX,
  GUESTS_MAX,
  NAME_MAX,
  EXCLUDED_PLAYLISTS_MAX,
  PLAYLISTS_MAX,
  TAGS_MAX,
  TAG_MAX,
  TAG_RE,
  DESCRIPTION_MAX,
  TOPIC_MAX,
  VOCAL_OPTIONS,
  YEAR_MAX,
  YEAR_MIN,
  eraLabelOf,
  resolveEraDraft,
  sameEra,
} from './types';
import type { EraWindow, Persona, PlaylistIndexStatus, Show, ShowsFormValues, SkillOption, ThemeOption } from './types';
import { hasAnyMusicFilter, showPayload } from './lib';
import { SHOW_IMAGING_ALLOWLIST_MAX } from '@/lib/schemas.generated';
import { ChipRow } from './ChipRow';
import { PlaylistPosition } from './PlaylistPosition';
import { displayedMatchingTracks, type CandidateDiagnostic } from './candidate-diagnostic';
import { fetchShowCandidates, useShowBlocklistQuery } from './queries';

// Operator-facing labels for the developer-facing schema keys.
const FIELD_LABELS: Record<string, string> = {
  name: 'name',
  personaId: 'host',
  guestPersonaIds: 'guests',
  maxTrackSeconds: 'track length cap',
  minTrackLengthSeconds: 'minimum track length',
  fadeAtShowEnd: 'fade at show end',
  flowAllowAboveMax: 'Flow track length override',
  segmentSkill: 'feature skill',
  preparationSkill: 'episode preparation skill',
  playlistIds: 'playlists',
  excludedPlaylistIds: 'excluded playlists',
  excludedAlbumKinds: 'album kinds left out',
  allowedJingles: 'jingles',
  allowedBeds: 'beds',
  description: 'listener description',
};

// Some rules root on an ARRAY field (`eras.0.fromYear`), so walk down to the
// first real message rather than assuming every key is a leaf `{message}`.
function firstFieldError(errs: FieldErrors<Show> | undefined): { key: string; message: string } | null {
  if (!errs) return null;
  for (const key of Object.keys(errs)) {
    const v = errs[key as keyof Show] as { message?: string } | Record<string, unknown> | undefined;
    if (!v) continue;
    if (typeof v.message === 'string') return { key, message: v.message };
    const nested = firstFieldError(v as FieldErrors<Show>);
    if (nested) return { key, message: nested.message };
  }
  return null;
}

interface ShowEditorProps {
  show: Show;
  index: number;
  control: Control<ShowsFormValues>;
  // Forces the OTHER side of the host/guest cross-field `.check()` to
  // re-surface; see personaIdCtl below.
  trigger: UseFormTrigger<ShowsFormValues>;
  // This row's slice of formState.errors.shows, sourced from ShowsPanel.
  errors: FieldErrors<Show> | undefined;
  editorRef: RefObject<HTMLDivElement | null>;
  personas: Persona[];
  moods: string[];
  themes: ThemeOption[];
  skills: SkillOption[];
  activeThemeId: string;
  genres: string[];
  // Tags used by the OTHER shows, offered as one-click adds.
  tagSuggestions: string[];
  playlists: { id: string; name: string; songCount: number | null }[];
  // Only 'ready' means /dj/playlists answered, so an id absent from
  // `playlists` can't be called missing while the index is merely unknown.
  playlistsStatus: PlaylistIndexStatus;
  // The station's jingle and bed library, for the Imaging allowlists. Same
  // status rule as playlists: only 'ready' may call a listed entry deleted.
  jingles: { id: string; name: string; songCount: null }[];
  jinglesStatus: PlaylistIndexStatus;
  beds: { id: string; name: string; songCount: null }[];
  bedsStatus: PlaylistIndexStatus;
  apiBase: string;
  adminFetch: (path: string, init?: RequestInit) => Promise<Response>;
  minTrackSeconds?: number;
  // Station-wide minimum a blank field inherits, so the hint can say what
  // "inherit" means today.
  stationMinTrackLengthSeconds?: number;
  busy: boolean;
  isNew: boolean; // show the AI-draft field only while creating
  valid: boolean;
  // Used only by the AI-draft apply, which sets several fields at once.
  onApplyDraft: (patch: Partial<Show>) => void;
  onSave: () => void; // Save show — persists just this show (POST /shows)
  onClose: () => void;
  onRemove: () => void;
}

export function ShowEditor({
  show,
  index,
  control,
  trigger,
  errors,
  editorRef,
  personas,
  moods,
  themes,
  skills,
  activeThemeId,
  genres,
  tagSuggestions,
  playlists,
  playlistsStatus,
  jingles,
  jinglesStatus,
  beds,
  bedsStatus,
  apiBase,
  adminFetch,
  minTrackSeconds,
  stationMinTrackLengthSeconds,
  busy,
  isNew,
  valid,
  onApplyDraft,
  onSave,
  onClose,
  onRemove,
}: ShowEditorProps) {
  const uid = useId();
  const [tagDraftBlocked, setTagDraftBlocked] = useState(false);
  const editorValid = valid && !tagDraftBlocked;
  // `index` is a runtime number, so cast to the template-literal type
  // FieldPath<ShowsFormValues> needs.
  const path = <K extends string>(field: K) => `shows.${index}.${field}` as `shows.${number}.${K}`;

  // What the schema actually objected to; the gate fails for many reasons
  // beyond a missing name or persona.
  const gateIssue = (() => {
    if (valid) return null;
    const first = firstFieldError(errors);
    if (!first) return 'this show fails validation';
    const root = first.key.split('.')[0] ?? first.key;
    const label = FIELD_LABELS[root] ?? root;
    return label ? `${label}: ${first.message}` : first.message;
  })();

  // TextField/SwitchField cover plain-value fields; anything with cross-field
  // or array work stays on a raw useController (see lib/form-fields.tsx).
  // personaId is raw because RHF populates errors per PATH: picking a host who
  // is already a guest roots the issue at `guestPersonaIds`, which nothing
  // re-validates until touched. This Controller trigger()s the sibling.
  const personaIdCtl = useController({ control, name: path('personaId') });
  const personaIdAria = fieldAria(`${uid}-${path('personaId')}`, personaIdCtl.fieldState.error, {
    hasDescription: true,
  });
  const guestsCtl = useController({ control, name: path('guestPersonaIds') });
  const themeCtl = useController({ control, name: path('themeId') });
  const moodsCtl = useController({ control, name: path('moods') });
  const erasCtl = useController({ control, name: path('eras') });
  const vocalsCtl = useController({ control, name: path('vocals') });
  const genresCtl = useController({ control, name: path('genres') });
  const maxTrackSecondsCtl = useController({ control, name: path('maxTrackSeconds') });
  const minTrackLengthSecondsCtl = useController({ control, name: path('minTrackLengthSeconds') });
  const flowAllowAboveMaxCtl = useController({ control, name: path('flowAllowAboveMax') });
  const fadeAtShowEndCtl = useController({ control, name: path('fadeAtShowEnd') });
  const tagsCtl = useController({ control, name: path('tags') });

  // The imaging lists and the listener description play no part in which
  // tracks a show can pick.
  const { allowedJingles: _j, allowedBeds: _b, description: _d, ...candidateShape } = showPayload(show);
  const candidateKey = JSON.stringify(candidateShape);
  const [candidateBusy, setCandidateBusy] = useState(false);
  const [candidateError, setCandidateError] = useState<string | null>(null);
  const [candidateReport, setCandidateReport] = useState<{ key: string; value: CandidateDiagnostic } | null>(null);
  const visibleCandidateReport = candidateReport?.key === candidateKey ? candidateReport.value : null;
  const calculateCandidates = async () => {
    setCandidateBusy(true);
    setCandidateError(null);
    try {
      const j = await fetchShowCandidates(adminFetch, show);
      setCandidateReport({ key: candidateKey, value: j });
    } catch (err) {
      setCandidateError(err instanceof Error ? err.message : String(err));
    } finally {
      setCandidateBusy(false);
    }
  };

  // Text buffer, not form data; resets on the per-show remount.
  const [genreDraft, setGenreDraft] = useState('');
  const addGenre = (g: string, { keepDraft = false } = {}) => {
    const v = g.trim().slice(0, 64);
    const current = genresCtl.field.value ?? [];
    if (!v || current.length >= FILTER_VALUES_MAX) return;
    if (current.some((x: string) => x.toLowerCase() === v.toLowerCase())) {
      if (!keepDraft) setGenreDraft('');
      return;
    }
    genresCtl.field.onChange([...current, v]);
    if (!keepDraft) setGenreDraft('');
  };
  // A suggestion chip narrows the list it came from, so keep the draft on
  // click. Committing typed text (Enter/Add) still clears it.
  const addGenreFromSuggestion = (g: string) => addGenre(g, { keepDraft: true });

  // Custom era range text buffers (#1599). Error raised only on Add.
  const [eraFrom, setEraFrom] = useState('');
  const [eraTo, setEraTo] = useState('');
  const [eraDraftError, setEraDraftError] = useState('');
  // EVERY write to `eras` goes through here: any write can falsify the draft
  // error, which is a verdict on one Add press against the array as it stood.
  const setEras = (next: EraWindow[]) => {
    erasCtl.field.onChange(next);
    setEraDraftError('');
  };
  const addEraRange = () => {
    const current: EraWindow[] = erasCtl.field.value ?? [];
    if (current.length >= FILTER_VALUES_MAX) return;
    const r = resolveEraDraft(eraFrom, eraTo, current);
    if ('error' in r) {
      setEraDraftError(r.error);
      return;
    }
    // A range spelling out a decade lights that chip rather than appearing twice.
    setEras([...current, r.window]);
    setEraFrom('');
    setEraTo('');
  };
  // Genres no track carries. The controller resolves free text onto the nearest
  // library tag, silently broadening or dropping the filter. Mirrors
  // show-filter.normGenre. An empty library list means not fetched or failed --
  // never warn on a fetch failure.
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const knownGenres = useMemo(() => new Set(genres.map(norm)), [genres]);
  const showGenres: string[] = genresCtl.field.value ?? [];
  const unknownGenres = genres.length ? showGenres.filter(g => !knownGenres.has(norm(g))) : [];
  // Hint only: show-scoped blocklist rules are edited on Library -> Blocked.
  // Best-effort, 0 hides the line.
  const blocklistQuery = useShowBlocklistQuery(adminFetch, true);
  const scopedRuleCount = (blocklistQuery.data || []).filter(rule => rule.showIds?.includes(show.id)).length;

  const guestIds: string[] = guestsCtl.field.value ?? [];
  const eras: EraWindow[] = erasCtl.field.value ?? [];
  // Windows matching no decade preset. The decade row caps on what IT has
  // selected, so hand it the REMAINING budget or the schema refuses a save the
  // UI still offered.
  const customEras = eras.filter(e => !DECADES.some(d => sameEra(e, d)));

  // A chip multi-select has no single labelable element, so it names itself
  // via aria-labelledby/groupProps.
  const guestsAria = fieldAria(`${uid}-${path('guestPersonaIds')}`, guestsCtl.fieldState.error, {
    hasDescription: true,
  });
  const themeAria = fieldAria(`${uid}-${path('themeId')}`, themeCtl.fieldState.error, { hasDescription: true });
  const moodsAria = fieldAria(`${uid}-${path('moods')}`, moodsCtl.fieldState.error, { hasDescription: true });
  const erasAria = fieldAria(`${uid}-${path('eras')}`, erasCtl.fieldState.error, { hasDescription: true });
  const vocalsAria = fieldAria(`${uid}-${path('vocals')}`, vocalsCtl.fieldState.error, { hasDescription: true });
  const genresAria = fieldAria(`${uid}-${path('genres')}`, genresCtl.fieldState.error, { hasDescription: true });
  const maxTrackSecondsAria = fieldAria(`${uid}-${path('maxTrackSeconds')}`, maxTrackSecondsCtl.fieldState.error, {
    hasDescription: true,
  });
  const minTrackLengthSecondsAria = fieldAria(
    `${uid}-${path('minTrackLengthSeconds')}`,
    minTrackLengthSecondsCtl.fieldState.error,
    { hasDescription: true },
  );
  const flowAllowAboveMaxAria = fieldAria(`${uid}-${path('flowAllowAboveMax')}`, flowAllowAboveMaxCtl.fieldState.error, { hasDescription: true });
  const fadeAtShowEndAria = fieldAria(`${uid}-${path('fadeAtShowEnd')}`, fadeAtShowEndCtl.fieldState.error, {
    hasDescription: true,
  });
  const tagsAria = fieldAria(`${uid}-${path('tags')}`, tagsCtl.fieldState.error, { hasDescription: true });

  return (
    <EditorDialog
      open
      busy={busy}
      onOpenChange={o => {
        if (!o) onClose();
      }}
      title={<Eyebrow className="text-vermilion">{isNew ? 'New show' : 'Edit show'}</Eyebrow>}
      sub={
        <span className="caption block max-w-[42vw] truncate sm:max-w-[50vw]">
          {show.name.trim() || 'define a show'}
        </span>
      }
      footer={
        <EditorFooter
          status={
            <>
              <span
                className={cn(
                  'size-1.5 flex-none rounded-full',
                  editorValid ? 'bg-[var(--accent)]' : 'bg-[var(--danger)]',
                )}
              />
              <span className="min-w-0">
                {tagDraftBlocked ? (
                  <span className="text-[var(--danger)]">tags: finish or correct the pending tag</span>
                ) : gateIssue ? (
                  <span className="text-[var(--danger)]">{gateIssue}</span>
                ) : (
                  'saves this show · schedule it on the grid, then Save schedule'
                )}
              </span>
            </>
          }
          actions={[{ id: 'remove', label: 'Remove', tone: 'danger', onClick: onRemove }]}
          primary={[
            { id: 'close', label: 'Close', onClick: onClose },
            {
              id: 'save',
              label: busy ? 'Saving…' : 'Save show',
              tone: 'accent',
              onClick: () => {
                if (!tagDraftBlocked) onSave();
              },
              disabled: busy || !editorValid,
            },
          ]}
        />
      }
    >
      <ShowEditorLayout editorRef={editorRef}>
        <ShowEditorSection
          section="identity"
          title="Show & hosts"
          description="Give the show a name and choose the voices behind it."
        >
          {isNew && (
            <AiFill<
              Partial<Omit<Show, 'personaId' | 'themeId'>> & { personaId?: string | null; themeId?: string | null }
            >
              endpoint="/generate/show"
              resultKey="show"
              adminFetch={adminFetch}
              placeholder="e.g. a Sunday-morning gospel hour, warm and uplifting"
              onApply={s =>
                onApplyDraft({
                  ...s,
                  personaId: s.personaId ?? show.personaId ?? '',
                  themeId: s.themeId ?? '',
                })
              }
            />
          )}
          <div className="grid gap-6 xl:grid-cols-2">
            <div className="grid content-start gap-5">
              <TextField
                control={control}
                name={path('name')}
                label="show name"
                placeholder="e.g. The Late Shift"
                maxLength={NAME_MAX}
              />
              <span className="field-hint -mt-2">
                {show.name.trim().length}/{NAME_MAX}
              </span>

              <Field data-invalid={tagsAria.invalid || undefined}>
                <FieldTitle {...tagsAria.labelledByProps}>tags</FieldTitle>
                <div {...tagsAria.groupProps}>
                  <TagField
                    value={tagsCtl.field.value || []}
                    onChange={tagsCtl.field.onChange}
                    pattern={TAG_RE}
                    max={TAGS_MAX}
                    charMax={TAG_MAX}
                    suggestions={tagSuggestions}
                    noun="show"
                    onDraftBlockedChange={setTagDraftBlocked}
                    disabled={busy}
                  />
                </div>
                <FieldDescription {...tagsAria.descriptionProps}>
                  Group shows by daypart, season or anything else. Up to {TAGS_MAX}{' '}
                  tags, used only to organise the show list.
                </FieldDescription>
                <FieldError
                  {...tagsAria.errorProps}
                  errors={tagsCtl.fieldState.error ? [tagsCtl.fieldState.error] : undefined}
                />
              </Field>
            </div>
            <div className="grid content-start gap-5">
              {/* Changing the host must revalidate guestPersonaIds. */}
              <div className="field">
                <Label {...personaIdAria.labelProps}>host</Label>
                <Select
                  value={personaIdCtl.field.value || ''}
                  onValueChange={val => {
                    personaIdCtl.field.onChange(val);
                    void trigger(path('guestPersonaIds'));
                  }}
                >
                  <SelectTrigger
                    {...personaIdAria.controlProps}
                    onBlur={personaIdCtl.field.onBlur}
                    ref={personaIdCtl.field.ref}
                    aria-label="Host"
                  >
                    <SelectValue placeholder="Pick a host" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {personas.map(p => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.name?.trim() || 'Unnamed'}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
                <FieldDescription {...personaIdAria.descriptionProps}>
                  The host drives music and track intros. If you pick a guest as host, remove them from the guest list
                  before saving.
                </FieldDescription>
                <FieldError
                  {...personaIdAria.errorProps}
                  errors={personaIdCtl.fieldState.error ? [personaIdCtl.fieldState.error] : undefined}
                />
              </div>

              {personas.length > 1 && (
                <Field data-invalid={guestsAria.invalid || undefined}>
                  <FieldTitle {...guestsAria.labelledByProps}>guest co-hosts</FieldTitle>
                  <div {...guestsAria.groupProps}>
                    <GuestPersonaPicker
                      personas={personas.filter(p => p.id !== show.personaId)}
                      value={guestIds}
                      onChange={guestsCtl.field.onChange}
                      apiBase={apiBase}
                      max={GUESTS_MAX}
                    />
                  </div>
                  <FieldDescription {...guestsAria.descriptionProps}>
                    Up to {GUESTS_MAX} guests handle occasional station IDs, time checks, weather and news in their own
                    voices.
                  </FieldDescription>
                  <FieldError
                    {...guestsAria.errorProps}
                    errors={guestsCtl.fieldState.error ? [guestsCtl.fieldState.error] : undefined}
                  />
                </Field>
              )}
            </div>
          </div>
        </ShowEditorSection>

        <ShowEditorSection
          section="episode"
          title="Episode"
          description="Write the brief, prepare each airing and shape the talk breaks."
        >
          <TextareaField
            control={control}
            name={path('topic')}
            label="Show brief"
            rows={5}
            placeholder="e.g. Slow ambient, modern classical and downtempo for the late shift. Think Nils Frahm, Hammock, Bonobo's quieter side, nothing with a hard beat. Keep the host calm and unhurried, like a friend talking you down at 1am."
            description="For the DJ only: describe the music, the listener and how the host should sound. The DJ uses this brief for song picks and spoken links. Listeners see it only when the listener description below is empty."
            maxLength={TOPIC_MAX}
          />
          <span className="field-hint -mt-2">
            {show.topic.trim().length}/{TOPIC_MAX}
          </span>

          <TextareaField
            control={control}
            name={path('description')}
            label="Listener description"
            rows={2}
            placeholder="e.g. Ambient, modern classical and downtempo to see you through the small hours."
            description="What listeners read on the schedule and the On Now card. Plain text. The DJ never sees it. Leave it empty to show the brief above instead."
            maxLength={DESCRIPTION_MAX}
          />
          <span className="field-hint -mt-2">
            {(show.description ?? '').trim().length}/{DESCRIPTION_MAX}
          </span>

          <div className="grid items-start gap-6 xl:grid-cols-2">
            <ShowPreparationField
              show={show}
              index={index}
              control={control}
              personas={personas}
              skills={skills}
              adminFetch={adminFetch}
            />

            <Field>
              <SwitchField
                control={control}
                name={path('programme')}
                label="Programme (produced episode)"
                description="Plan an intro, a mid-hour feature and a sign-off from this brief, with a fresh angle for each airing."
              />
              {show.programme && (
                <SelectField
                  control={control}
                  name={path('segmentSkill')}
                  label="Feature segment skill"
                  emptyValue={ANY_SENTINEL}
                  options={[
                    { value: ANY_SENTINEL, label: "Producer's choice" },
                    ...skills
                      .filter(skill => skill.name !== show.preparationSkill)
                      .map(skill => ({
                        value: skill.kind,
                        label: skill.label || skill.name || skill.kind,
                      })),
                    ...(show.segmentSkill &&
                    !skills.some(skill => skill.kind === show.segmentSkill && skill.name !== show.preparationSkill)
                      ? [{ value: show.segmentSkill, label: `${show.segmentSkill} (unavailable)` }]
                      : []),
                  ]}
                  description="Choose the mid-hour skill or let the producer decide each episode."
                />
              )}
            </Field>
          </div>
          <div className="grid items-start gap-6 border-t border-separator-strong pt-5 xl:grid-cols-2">
            <Field>
              <SwitchField
                control={control}
                name={path('pauseTalk')}
                label="Pause-and-talk breaks"
                description="Long skill segments pause the music at a track boundary and speak in the clear. Shorter clips still duck normally; choose the length threshold in Station voice settings."
              />
            </Field>

            <div className="mt-1">
              <SwitchField
                control={control}
                name={path('banter')}
                label="Banter breaks"
                disabled={guestIds.length === 0}
                description="Short scripted back-and-forth between the host and guests, each voice rendered separately. Up to twice an hour, depending on the persona's talk frequency. Needs at least one guest."
              />
            </div>
          </div>
        </ShowEditorSection>

        <ShowEditorSection
          section="music"
          title="Music"
          description="Set the sound with broad leans or strict filters."
        >
          <div className="grid items-start gap-6 xl:grid-cols-2">
            <div className="grid gap-5">
              <Field data-invalid={moodsAria.invalid || undefined}>
                <FieldTitle {...moodsAria.labelledByProps}>music moods</FieldTitle>
                <div {...moodsAria.groupProps}>
                  <ChipRow
                    options={moods.map(m => ({ key: m, label: m }))}
                    selected={moodsCtl.field.value ?? []}
                    onToggle={m => {
                      const cur: string[] = moodsCtl.field.value ?? [];
                      moodsCtl.field.onChange(cur.includes(m) ? cur.filter(x => x !== m) : [...cur, m]);
                    }}
                  />
                </div>
                <FieldDescription {...moodsAria.descriptionProps}>
                  Pick any that fit; a track matching any of them qualifies. None selected = Any (auto), following the
                  station&apos;s own mood.
                </FieldDescription>
                <FieldError
                  {...moodsAria.errorProps}
                  errors={moodsCtl.fieldState.error ? [moodsCtl.fieldState.error] : undefined}
                />
              </Field>

              <Field data-invalid={genresAria.invalid || undefined}>
                <FieldTitle {...genresAria.labelledByProps}>genre leans</FieldTitle>
                <div {...genresAria.groupProps}>
                  {showGenres.length > 0 && (
                    <div className="mb-2 flex flex-wrap gap-1">
                      {showGenres.map(g => (
                        <button
                          key={g}
                          type="button"
                          onClick={() => genresCtl.field.onChange(showGenres.filter(x => x !== g))}
                          className="min-h-9 border border-ink bg-ink px-2 py-0.5 text-[12px] text-bg sm:min-h-0"
                          title="Remove this genre"
                        >
                          {g} ×
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="flex min-w-0 gap-2">
                    <Input
                      id={`${uid}-show-genre`}
                      aria-label="Add genre"
                      type="text"
                      value={genreDraft}
                      maxLength={64}
                      list={`${uid}-show-genre-options`}
                      onChange={(e: ChangeEvent<HTMLInputElement>) => setGenreDraft(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          addGenre(genreDraft);
                        }
                      }}
                      placeholder={showGenres.length ? 'add another genre' : 'e.g. Jazz (optional)'}
                      disabled={showGenres.length >= FILTER_VALUES_MAX}
                    />
                    <Btn
                      className="min-h-9 flex-none sm:min-h-0"
                      onClick={() => addGenre(genreDraft)}
                      disabled={!genreDraft.trim() || showGenres.length >= FILTER_VALUES_MAX}
                    >
                      Add
                    </Btn>
                  </div>
                  <datalist id={`${uid}-show-genre-options`}>
                    {[...genres]
                      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
                      .map(g => (
                        <option key={g} value={g} />
                      ))}
                  </datalist>
                </div>
                <FieldDescription {...genresAria.descriptionProps}>
                  Up to {FILTER_VALUES_MAX}; a track matching any of them qualifies.
                </FieldDescription>
                <FieldError
                  {...genresAria.errorProps}
                  errors={genresCtl.fieldState.error ? [genresCtl.fieldState.error] : undefined}
                />
                {unknownGenres.length > 0 && (
                  <span role="alert" className="field-hint text-vermilion">
                    No track in your library is tagged{' '}
                    {unknownGenres.map((g, i) => (
                      <span key={g}>
                        {i > 0 ? ', ' : ''}&ldquo;{g}&rdquo;
                      </span>
                    ))}
                    . The station falls back to the closest tag it can find, so this show will air broader results than
                    you asked for — or, if nothing is close, the genre filter switches off entirely. Pick a genre from
                    the suggestions, or re-tag the tracks in Navidrome.
                  </span>
                )}
              </Field>

              <GenreSuggest
                adminFetch={adminFetch}
                value={genreDraft}
                selected={showGenres}
                onSelect={addGenreFromSuggestion}
                disabled={showGenres.length >= FILTER_VALUES_MAX}
              />
            </div>
            <div className="grid gap-5">
              <Field data-invalid={erasAria.invalid || undefined}>
                <FieldTitle {...erasAria.labelledByProps}>eras</FieldTitle>
                <div {...erasAria.groupProps}>
                  <ChipRow
                    options={DECADES.map(d => ({ key: d.key, label: d.label }))}
                    selected={DECADES.filter(d => eras.some(e => sameEra(e, d))).map(d => d.key)}
                    cap={FILTER_VALUES_MAX - customEras.length}
                    onToggle={key => {
                      const d = DECADES.find(x => x.key === key)!;
                      const existing = eras.find(e => sameEra(e, d));
                      setEras(
                        existing ? eras.filter(e => e !== existing) : [...eras, { fromYear: d.from, toYear: d.to }],
                      );
                    }}
                  />
                  {customEras.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {customEras.map((e, i) => (
                        <button
                          key={`${e.fromYear ?? ''}-${e.toYear ?? ''}-${i}`}
                          type="button"
                          onClick={() => setEras(eras.filter(x => x !== e))}
                          className="min-h-9 border border-ink bg-ink px-2 py-0.5 text-[12px] text-bg sm:min-h-0"
                          title="Remove this custom era window"
                        >
                          {eraLabelOf(e)} ×
                        </button>
                      ))}
                    </div>
                  )}
                  {/* Each range input needs a label separate from the group title. */}
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <Input
                      id={`${uid}-show-era-from`}
                      type="number"
                      inputMode="numeric"
                      min={YEAR_MIN}
                      max={YEAR_MAX}
                      aria-label="custom era start year"
                      className="w-[7.5rem] flex-none"
                      value={eraFrom}
                      onChange={(e: ChangeEvent<HTMLInputElement>) => {
                        setEraFrom(e.target.value);
                        setEraDraftError('');
                      }}
                      onKeyDown={e => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          addEraRange();
                        }
                      }}
                      placeholder="from"
                      disabled={eras.length >= FILTER_VALUES_MAX}
                    />
                    <span aria-hidden="true" className="text-[12px] text-muted">
                      –
                    </span>
                    <Input
                      id={`${uid}-show-era-to`}
                      type="number"
                      inputMode="numeric"
                      min={YEAR_MIN}
                      max={YEAR_MAX}
                      aria-label="custom era end year"
                      className="w-[7.5rem] flex-none"
                      value={eraTo}
                      onChange={(e: ChangeEvent<HTMLInputElement>) => {
                        setEraTo(e.target.value);
                        setEraDraftError('');
                      }}
                      onKeyDown={e => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          addEraRange();
                        }
                      }}
                      placeholder="to"
                      disabled={eras.length >= FILTER_VALUES_MAX}
                    />
                    <Btn
                      className="min-h-9 flex-none sm:min-h-0"
                      onClick={addEraRange}
                      disabled={(!eraFrom.trim() && !eraTo.trim()) || eras.length >= FILTER_VALUES_MAX}
                    >
                      Add range
                    </Btn>
                  </div>
                  {eraDraftError && (
                    <span role="alert" className="field-hint text-vermilion">
                      {eraDraftError}
                    </span>
                  )}
                </div>
                <FieldDescription {...erasAria.descriptionProps}>
                  Pick any decades, even non-adjacent ones ({'"'}90s + 2010s{'"'}). Or add your own range — a single
                  year (2026 to 2026), or one side left blank for an open end. Up to {FILTER_VALUES_MAX} windows; none
                  selected = any era.
                </FieldDescription>
                <FieldError
                  {...erasAria.errorProps}
                  errors={erasCtl.fieldState.error ? [erasCtl.fieldState.error] : undefined}
                />
              </Field>

              <ToggleGroupField
                control={control}
                name={path('energies')}
                label="energy"
                description="Pick any energy levels. None selected allows every level."
                multiple
                options={ENERGY_OPTIONS.map(e => ({ value: e, label: e }))}
              />

              <Field data-invalid={vocalsAria.invalid || undefined}>
                <FieldTitle {...vocalsAria.labelledByProps}>vocals</FieldTitle>
                {/* Clicking the selected chip clears the value, unlike ToggleGroupField. */}
                <div {...vocalsAria.groupProps}>
                  <ChipRow
                    options={VOCAL_OPTIONS}
                    selected={vocalsCtl.field.value ? [vocalsCtl.field.value] : []}
                    onToggle={v => vocalsCtl.field.onChange(vocalsCtl.field.value === v ? '' : v)}
                    cap={VOCAL_OPTIONS.length}
                  />
                </div>
                <FieldDescription {...vocalsAria.descriptionProps}>
                  None selected = any. Backed by vocal-activity analysis, so it only steers tracks that have had a vocal
                  pass — on a library without one it simply doesn&apos;t apply, and the show plays as before.
                </FieldDescription>
                <FieldError
                  {...vocalsAria.errorProps}
                  errors={vocalsCtl.fieldState.error ? [vocalsCtl.fieldState.error] : undefined}
                />
              </Field>
            </div>
          </div>
          <SwitchField
            control={control}
            name={path('filtersStrict')}
            label="Strict filter"
            disabled={!hasAnyMusicFilter(show)}
            description="Hard-enforces every filter set above (mood, era, energy, genre); off-filter tracks play only as a last resort. When off, they're soft leans the DJ can break for flow. Needs at least one filter set."
          />
          <SwitchField
            control={control}
            name={path('excludeExplicit')}
            label="Clean show"
            description="Keeps tracks tagged explicit off air during this show, listener requests included. Only tracks tagged explicit in your files are held back: an untagged track still plays, so this is only as good as your tags, and they are only read when you run Reconcile with Navidrome on the Library page. Anything you queue yourself still plays. If nothing else is left the station keeps playing rather than go silent, and the booth log says so."
          />
          <SwitchField
            control={control}
            name={path('closeRequests')}
            label="Close listener requests"
            description="No listener requests while this show is on air, for a live set or an album played start to finish. Players say requests are closed before anyone types one, and a request sent anyway is turned away with the same line. A request taken before the show starts that would air inside it is dropped, and the booth log says so. They reopen when the show ends. Anything you queue yourself still plays."
          />
        </ShowEditorSection>

        <ShowEditorSection
          section="playlists"
          title="Playlists"
          description="Choose the music sources, exclude tracks and check the selection pool."
        >
          <div className="grid items-start gap-6 xl:grid-cols-2">
            <div className="grid gap-4">
              <Field>
                <PlaylistIdsField
                  control={control}
                  name={path('playlistIds')}
                  playlists={playlists}
                  status={playlistsStatus}
                  max={PLAYLISTS_MAX}
                  label="playlist anchor"
                >
                  <span>
                    Pin one or more playlists and their combined tracks become this show&apos;s pool. The AI
                    DJ still sequences and talks over them. Pick none to let genre/era/mood drive selection (up to 10).
                  </span>
                </PlaylistIdsField>
              </Field>

              {show.playlistIds.length > 0 && (
                <SwitchField
                  control={control}
                  name={path('playlistStrict')}
                  label="Playlist only (strict)"
                  description="On: play only the pinned playlist(s); off-playlist tracks air only as a last resort. Off: the playlist dominates but the DJ can still wander for variety. Listener requests always get through, either way."
                />
              )}

              {show.playlistIds.length > 0 && show.playlistStrict && (
                <SwitchField
                  control={control}
                  name={path('playlistInOrder')}
                  label="Play in order"
                  description="On: the pinned playlist(s) play top to bottom, several playlists back to back in the order you pinned them. The next airing picks up where this one left off, and the list loops at the end. Your order wins over the station's artist and album variety rules; blocked tracks, excluded playlists, a clean show's tagged tracks and this show's length limits still skip a track. Off: tracks are picked from the playlist in shuffled order."
                />
              )}

              {show.playlistIds.length > 1 && show.playlistStrict && show.playlistInOrder && (
                // The picker lists playlists in library order, but a tick APPENDS
                // to playlistIds, which is the order they play in. Say it.
                <span className="field-hint">
                  Plays {show.playlistIds
                    .map(id => playlists.find(p => p.id === id)?.name ?? 'an unavailable playlist')
                    .join(', then ')}. To move a playlist to the end, untick it and tick it again; a new order starts from the top.
                </span>
              )}

              {show.playlistIds.length > 0 && show.playlistStrict && show.playlistInOrder && (
                <PlaylistPosition adminFetch={adminFetch} showId={show.id} enabled={!isNew} />
              )}

              {show.playlistIds.length > 0 && show.playlistStrict && !show.playlistInOrder && (
                <SwitchField
                  control={control}
                  name={path('playlistExhaust')}
                  label="Play the whole playlist before repeating"
                  description="On: every track in the pinned playlist(s) airs once before any of them comes round again, however long the playlist is. Off: repeats are governed by the station-wide no-repeat window. Add tracks to the playlist and the rotation widens on the next pick. A playlist too short to rotate falls back to the station window rather than risking a gap."
                />
              )}
            </div>
            <div className="grid gap-4">
              <Field>
                <PlaylistIdsField
                  control={control}
                  name={path('excludedPlaylistIds')}
                  playlists={playlists}
                  status={playlistsStatus}
                  max={EXCLUDED_PLAYLISTS_MAX}
                  label="excluded playlists"
                >
                  <span>
                    Tracks from these playlists never play during this show, whatever the other filters say. Handy for
                    blocking genres or moods that don&apos;t fit: gather them in a playlist and exclude it
                    here (up to 10).
                  </span>
                </PlaylistIdsField>
              </Field>
              <ToggleGroupField
                control={control}
                name={path('excludedAlbumKinds')}
                label="album kinds left out"
                description="Tracks from albums of these kinds never play during this show, like an excluded playlist. Each album's kind is set in Library → Tidy up → Era (pre-filled from its title). A track cut out of a DJ mix starts and ends mid-blend, so leave out DJ Mix for most shows."
                multiple
                options={ALBUM_KIND_OPTIONS}
              />
            </div>
          </div>
          <Field>
            <FieldTitle>matching tracks</FieldTitle>
            <FieldDescription>
              See how many tracks fit this show's music filters. Excluded playlists are already removed from the count.
              Live picks also account for recent plays and the track already on air.
            </FieldDescription>
            <div className="mt-2 flex items-center gap-2">
              <Btn className="min-h-9 sm:min-h-0" onClick={calculateCandidates} disabled={!valid || candidateBusy}>
                {candidateBusy ? 'Counting…' : 'Count matching tracks'}
              </Btn>
              {!valid && <span className="field-hint">Finish the required show fields first.</span>}
            </div>
            {candidateError && (
              <span role="alert" className="field-hint text-vermilion">
                Could not count matching tracks: {candidateError}
              </span>
            )}
            {visibleCandidateReport && (
              <div role="status" className="mt-2 grid gap-1 border border-ink bg-[var(--ink-softer)] p-3 text-sm">
                {hasAnyMusicFilter(show) ? (
                  <>
                    <span>
                      <strong>{displayedMatchingTracks(visibleCandidateReport).toLocaleString()}</strong> tracks match
                      these music filters after excluded playlists
                      {visibleCandidateReport.strict
                        ? ', and form this show’s selection pool.'
                        : '. With Strict filter off, the DJ prefers them but can go outside them for flow.'}
                    </span>
                  </>
                ) : (
                  <span className="field-hint">
                    No music filters selected. Add a mood, era, energy, vocal type, or genre to count matches.
                  </span>
                )}
                {visibleCandidateReport.playlist && (
                  <span className="field-hint">
                    Playlist anchor: {visibleCandidateReport.playlist.total.toLocaleString()} tracks ·{' '}
                    {visibleCandidateReport.playlist.matchingFilters.toLocaleString()} match these filters ·{' '}
                    {visibleCandidateReport.playlist.afterExclusions.toLocaleString()} after exclusions
                  </span>
                )}
                {visibleCandidateReport.warnings.map(warning => (
                  <span key={warning} className="field-hint text-vermilion">
                    {warning}
                  </span>
                ))}
              </div>
            )}
          </Field>

          {scopedRuleCount > 0 && (
            <span className="field-hint">
              {scopedRuleCount} blocklist rule{scopedRuleCount === 1 ? '' : 's'} also appl
              {scopedRuleCount === 1 ? 'ies' : 'y'} to this show — managed on{' '}
              <a href="/admin/library?tab=blocked" className="underline">
                Library → Tidy up → Blocked
              </a>
              .
            </span>
          )}
        </ShowEditorSection>

        <ShowEditorSection
          section="timing"
          title="Timing"
          description="Set track lengths and decide how this show hands over to the next."
        >
          <div className="grid items-start gap-6 xl:grid-cols-2">
            <div className="field">
              <Label {...maxTrackSecondsAria.labelProps}>max track length (seconds)</Label>
              <Input
                {...maxTrackSecondsAria.controlProps}
                type="number"
                min={0}
                max={36000}
                placeholder="inherit"
                value={maxTrackSecondsCtl.field.value ?? ''}
                onChange={(e: ChangeEvent<HTMLInputElement>) => {
                  const raw = e.target.value.trim();
                  maxTrackSecondsCtl.field.onChange(raw === '' ? null : Math.max(0, parseInt(raw, 10) || 0));
                }}
                onBlur={maxTrackSecondsCtl.field.onBlur}
                ref={maxTrackSecondsCtl.field.ref}
              />
              <FieldDescription {...maxTrackSecondsAria.descriptionProps}>
                Blank inherits the station limit. Use 0 for unlimited, or at least {minTrackSeconds ?? 30}s.
              </FieldDescription>
              <ShowFieldHelp title="How the maximum works">
                Uses the station maximum-length behavior: Cut on air fades longer automatic tracks at the limit; Exclude
                filters known longer tracks before selection and lets unknown durations pass without a maximum cut.
                Requests and studio choices are exempt.
              </ShowFieldHelp>
              <FieldError
                {...maxTrackSecondsAria.errorProps}
                errors={maxTrackSecondsCtl.fieldState.error ? [maxTrackSecondsCtl.fieldState.error] : undefined}
              />
            </div>

            <div className="field">
              <Label {...minTrackLengthSecondsAria.labelProps}>minimum track length (seconds)</Label>
              <Input
                {...minTrackLengthSecondsAria.controlProps}
                type="number"
                min={0}
                max={3600}
                placeholder="inherit"
                value={minTrackLengthSecondsCtl.field.value ?? ''}
                onChange={(e: ChangeEvent<HTMLInputElement>) => {
                  const raw = e.target.value.trim();
                  minTrackLengthSecondsCtl.field.onChange(raw === '' ? null : Math.max(0, parseInt(raw, 10) || 0));
                }}
                onBlur={minTrackLengthSecondsCtl.field.onBlur}
                ref={minTrackLengthSecondsCtl.field.ref}
              />
              <FieldDescription {...minTrackLengthSecondsAria.descriptionProps}>
                Blank uses the station setting
                {stationMinTrackLengthSeconds ? ` (${stationMinTrackLengthSeconds}s)` : ' (currently off)'}, 0 means no
                floor, or set at least {minTrackSeconds ?? 30}s.
              </FieldDescription>
              <ShowFieldHelp title="How the minimum works">
                Shorter tracks are removed from the selection pool, keeping skits, interludes and album intros out.
                Tracks are excluded rather than trimmed. Listener requests are always exempt.
              </ShowFieldHelp>
              <FieldError
                {...minTrackLengthSecondsAria.errorProps}
                errors={
                  minTrackLengthSecondsCtl.fieldState.error ? [minTrackLengthSecondsCtl.fieldState.error] : undefined
                }
              />
            </div>
          </div>
          <div className="field">
            <Label {...flowAllowAboveMaxAria.labelProps}>Flow tracks above the maximum track length</Label>
            <Select
              value={flowAllowAboveMaxCtl.field.value == null ? INHERIT_SENTINEL : String(flowAllowAboveMaxCtl.field.value)}
              onValueChange={val => flowAllowAboveMaxCtl.field.onChange(val === INHERIT_SENTINEL ? null : val === 'true')}
            >
              <SelectTrigger {...flowAllowAboveMaxAria.controlProps} onBlur={flowAllowAboveMaxCtl.field.onBlur} ref={flowAllowAboveMaxCtl.field.ref}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent><SelectGroup>
                <SelectItem value={INHERIT_SENTINEL}>Station default</SelectItem>
                <SelectItem value="true">Allow longer Flow tracks</SelectItem>
                <SelectItem value="false">Apply the track limit</SelectItem>
              </SelectGroup></SelectContent>
            </Select>
            <FieldDescription {...flowAllowAboveMaxAria.descriptionProps}>
              Applies to each track, not the combined length. A Flow always plays whole and must fit before a firm show finish.
            </FieldDescription>
            <FieldError {...flowAllowAboveMaxAria.errorProps} errors={flowAllowAboveMaxCtl.fieldState.error ? [flowAllowAboveMaxCtl.fieldState.error] : undefined} />
          </div>
          <div className="field">
            <Label {...fadeAtShowEndAria.labelProps}>fade out at the show change</Label>
            <Select
              value={fadeAtShowEndCtl.field.value == null ? INHERIT_SENTINEL : String(fadeAtShowEndCtl.field.value)}
              onValueChange={val => fadeAtShowEndCtl.field.onChange(val === INHERIT_SENTINEL ? null : val === 'true')}
            >
              <SelectTrigger
                {...fadeAtShowEndAria.controlProps}
                onBlur={fadeAtShowEndCtl.field.onBlur}
                ref={fadeAtShowEndCtl.field.ref}
                aria-label="Fade out at the show change"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value={INHERIT_SENTINEL}>Station default</SelectItem>
                  <SelectItem value="true">Fade at the boundary</SelectItem>
                  <SelectItem value="false">Let it run over</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
            <FieldDescription {...fadeAtShowEndAria.descriptionProps}>
              Inherit the station setting, fade at the show boundary, or let the last track finish. Short overruns are
              left alone either way.
            </FieldDescription>
            <ShowFieldHelp title="When a boundary fade applies">
              A cut needs both enough music played before the boundary and more than a minute of overrun. A low maximum
              track length can prevent boundary fading, but tracks starting near the end of the show can still run into
              the next one.
            </ShowFieldHelp>
            <FieldError
              {...fadeAtShowEndAria.errorProps}
              errors={fadeAtShowEndCtl.fieldState.error ? [fadeAtShowEndCtl.fieldState.error] : undefined}
            />
          </div>
        </ShowEditorSection>

        <ShowEditorSection
          section="imaging"
          title="Imaging"
          description="Choose which jingles and beds air while this show is on. Pick none to allow every one."
        >
          <div className="grid items-start gap-6 xl:grid-cols-2">
            <Field>
              <PlaylistIdsField
                control={control}
                name={path('allowedJingles')}
                playlists={jingles}
                status={jinglesStatus}
                max={SHOW_IMAGING_ALLOWLIST_MAX}
                label="jingles"
                copy={IMAGING_PICKER_COPY}
              >
                <span>
                  The automatic rotate and the over-music ID draw only from these while this show airs. Pressing play
                  on a jingle ignores the list.
                </span>
              </PlaylistIdsField>
              <AllowlistSkipNotice
                kind="jingle"
                listed={show.allowedJingles}
                libraryIds={jingles.map(j => j.id)}
                status={jinglesStatus}
              />
            </Field>
            <Field>
              <PlaylistIdsField
                control={control}
                name={path('allowedBeds')}
                playlists={beds}
                status={bedsStatus}
                max={SHOW_IMAGING_ALLOWLIST_MAX}
                label="beds"
                copy={IMAGING_PICKER_COPY}
              >
                <span>Links and request intros are bedded only on these while this show airs.</span>
              </PlaylistIdsField>
              <AllowlistSkipNotice
                kind="bed"
                listed={show.allowedBeds}
                libraryIds={beds.map(b => b.id)}
                status={bedsStatus}
              />
            </Field>
          </div>
        </ShowEditorSection>

        <ShowEditorSection
          section="appearance"
          title="Appearance"
          description="Choose the player palette listeners see while this show airs."
        >
          <Field data-invalid={themeAria.invalid || undefined}>
            <FieldTitle {...themeAria.labelledByProps}>player theme</FieldTitle>
            <div {...themeAria.groupProps}>
              <ThemePicker
                themes={themes}
                activeThemeId={activeThemeId}
                value={themeCtl.field.value || ''}
                onChange={id => themeCtl.field.onChange(id)}
              />
            </div>
            <FieldDescription {...themeAria.descriptionProps}>
              Optional. The player switches to this palette while the show airs, then back to the station default.
              Manage themes in Settings → Theme.
            </FieldDescription>
            <FieldError
              {...themeAria.errorProps}
              errors={themeCtl.fieldState.error ? [themeCtl.fieldState.error] : undefined}
            />
          </Field>
        </ShowEditorSection>
      </ShowEditorLayout>
    </EditorDialog>
  );
}

// Shared shape for the two playlist checkbox groups (anchor + exclusions):
// same picker, different field path, cap and group ARIA.
function PlaylistIdsField({
  control,
  name,
  playlists,
  status,
  max,
  label,
  copy,
  children,
}: {
  control: Control<ShowsFormValues>;
  name:
    | `shows.${number}.playlistIds`
    | `shows.${number}.excludedPlaylistIds`
    | `shows.${number}.allowedJingles`
    | `shows.${number}.allowedBeds`;
  playlists: { id: string; name: string; songCount: number | null }[];
  status: PlaylistIndexStatus;
  max: number;
  label: string;
  copy?: ComponentProps<typeof PlaylistPicker>['copy'];
  children?: ReactNode;
}) {
  const uid = useId();
  const { field, fieldState } = useController({ control, name });
  const hasDescription = children != null;
  const aria = fieldAria(`${uid}-${name}`, fieldState.error, { hasDescription });
  return (
    <>
      <FieldTitle {...aria.labelledByProps}>{label}</FieldTitle>
      {hasDescription && <FieldDescription {...aria.descriptionProps}>{children}</FieldDescription>}
      <div {...aria.groupProps}>
        <PlaylistPicker
          playlists={playlists}
          status={status}
          searchLabel={`Search ${label}`}
          selected={field.value ?? []}
          max={max}
          onChange={field.onChange}
          copy={copy}
        />
        <FieldError {...aria.errorProps} errors={fieldState.error ? [fieldState.error] : undefined} />
      </div>
    </>
  );
}
