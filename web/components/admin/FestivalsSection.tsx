'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  useController, useFieldArray, useWatch, type Control,
} from 'react-hook-form';
import { z } from 'zod';
import { useAdminAuth } from '../../lib/adminAuth';
import { AdminResponseError } from '../../lib/admin-query';
import { notify, errorMessage } from '../../lib/notify';
import { useZodForm, applyServerFieldErrors, fieldAria } from '@/lib/form';
import { TextField, SelectField } from '@/lib/form-fields';
import { Card, Btn } from './ui';
import { Field, FieldLabel, FieldError } from '@/components/ui/field';
import { Input } from '../ui/input';
import {
  Select, SelectTrigger, SelectValue, SelectContent, SelectItem,
} from '../ui/select';
import { Modal } from '../ui/modal';
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group';
import {
  festivalListDate, festivalNextLabel, festivalSpanLabel, festivalTiming,
} from '@/lib/festivalTiming';
import { V3AlertDialog } from '../ui/alert-dialog';
import { SkeletonRows } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorState } from '@/components/ui/error-state';
import {
  useSettingsMutation,
  useSettingsQuery,
} from './settings/queries';
import {
  festivalsSchema,
  SETTINGS_FESTIVAL_DESCRIPTION_MAX,
  SETTINGS_FESTIVAL_EASTER_OFFSET_MAX,
  SETTINGS_FESTIVAL_NAME_MAX,
  SETTINGS_FESTIVAL_RANGE_DAYS_MAX,
  SETTINGS_FESTIVAL_WINDOW_DAYS_MAX,
} from '@/lib/schemas.generated';

// festivalsSchema is a factory over `z.unknown().superRefine().transform()`,
// so `z.input<>` collapses to `unknown` and no nested path type-checks as a
// FieldPath. These aliases recover the real shape at the type level only.
type FestivalsArray = z.output<ReturnType<typeof festivalsSchema>>;
type FestivalsFormValues = { festivals: FestivalsArray };
type Festival = FestivalsArray[number];
type FestivalSettingsData = {
  values?: { festivals?: unknown };
  tts?: { moods?: unknown };
};

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const WEEKDAY_NAMES = [
  'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday',
];
const WEEK_NAMES: Array<{ value: number; label: string }> = [
  { value: 1, label: 'First' },
  { value: 2, label: 'Second' },
  { value: 3, label: 'Third' },
  { value: 4, label: 'Fourth' },
  { value: -1, label: 'Last' },
];

const DAYS_IN_MONTH = (m: number) => {
  if (m === 2) return 29;
  if ([4, 6, 9, 11].includes(m)) return 30;
  return 31;
};

const EMPTY_FESTIVAL: Festival = {
  month: 1,
  day: 1,
  name: '',
  mood: 'festival',
  description: '',
  windowDays: 0,
};

// The bound ToggleGroupField's item look, for the unbound Dates switch.
const MODE_ITEM = 'min-h-9 rounded-none border-ink px-2 text-[12px] hover:bg-[var(--ink-soft)] data-[state=on]:bg-ink data-[state=on]:text-bg';

type DateMode = 'day' | 'range' | 'weekday' | 'easter';

// Where the calendar lists a festival: its own date, or this time round's for
// one that moves every year.
const listDate = (f: Festival, now: Date) => festivalListDate(f, now) ?? f;

const sortFestivals = (list: Festival[], now = new Date()) =>
  [...list].sort((a, b) => {
    const x = listDate(a, now);
    const y = listDate(b, now);
    return x.month - y.month || x.day - y.day;
  });

// The modal's fields, bound into the `festivals` field array at `idx`. Its own
// component so its hooks are unconditional; the parent mounts it only while a
// row is open. Month, day and windowDays stay on useController + fieldAria
// because their onChange clamps, which the bound components can't express.
function FestivalModalFields({
  idx,
  control,
  moods,
  fieldId,
}: {
  idx: number;
  control: Control<FestivalsFormValues>;
  moods: string[];
  fieldId: string;
}) {
  const monthField = useController({ control, name: `festivals.${idx}.month` });
  const dayField = useController({ control, name: `festivals.${idx}.day` });
  const windowField = useController({ control, name: `festivals.${idx}.windowDays` });
  const endMonthField = useController({ control, name: `festivals.${idx}.endMonth` });
  const endDayField = useController({ control, name: `festivals.${idx}.endDay` });
  const weekField = useController({ control, name: `festivals.${idx}.week` });
  const weekdayField = useController({ control, name: `festivals.${idx}.weekday` });
  const easterField = useController({ control, name: `festivals.${idx}.easterOffset` });
  const draft = useWatch({ control, name: `festivals.${idx}` });

  const monthAria = fieldAria(`${fieldId}-month`, monthField.fieldState.error);
  const dayAria = fieldAria(`${fieldId}-day`, dayField.fieldState.error);
  const windowAria = fieldAria(`${fieldId}-window`, windowField.fieldState.error);
  const endMonthAria = fieldAria(`${fieldId}-end-month`, endMonthField.fieldState.error);
  const endDayAria = fieldAria(`${fieldId}-end-day`, endDayField.fieldState.error);
  const weekAria = fieldAria(`${fieldId}-week`, weekField.fieldState.error);
  const weekdayAria = fieldAria(`${fieldId}-weekday`, weekdayField.fieldState.error);
  const easterAria = fieldAria(`${fieldId}-easter`, easterField.fieldState.error);

  const month = monthField.field.value;
  // One model at a time (#2112, #2443): a festival is a day ± a window, a
  // from/to range, or a rule for a date that moves every year. The mode is
  // which of the optional keys are set; a single-day festival saves none.
  const mode: DateMode =
    endMonthField.field.value != null ? 'range'
      : easterField.field.value != null ? 'easter'
        : weekField.field.value != null ? 'weekday'
          : 'day';
  const ranged = mode === 'range';
  const moves = mode === 'weekday' || mode === 'easter';
  const endMonth = endMonthField.field.value ?? month;
  const setMode = (next: DateMode) => {
    if (next === mode) return;
    // Back to a fixed date from a rule: the date it was next on, not the
    // nominal one it was saved with.
    const was = draft ? festivalListDate(draft, new Date()) : null;
    if (was) {
      monthField.field.onChange(was.month);
      dayField.field.onChange(was.day);
    }
    // A fresh range starts as the one day already chosen.
    endMonthField.field.onChange(next === 'range' ? was?.month ?? month : undefined);
    endDayField.field.onChange(next === 'range' ? was?.day ?? dayField.field.value : undefined);
    weekField.field.onChange(next === 'weekday' ? 1 : undefined);
    weekdayField.field.onChange(next === 'weekday' ? 1 : undefined);
    easterField.field.onChange(next === 'easter' ? 0 : undefined);
  };
  const nextOn = moves && draft ? festivalNextLabel(draft, new Date()) : null;
  const moodOptions = moods.map(m => ({ value: m, label: m }));

  return (
    <div className="grid gap-4">
      <TextField
        control={control}
        name={`festivals.${idx}.name`}
        label="Name"
        placeholder="e.g. New Year's Day"
        maxLength={SETTINGS_FESTIVAL_NAME_MAX}
      />

      <Field>
        <FieldLabel id={`${fieldId}-mode`}>Dates</FieldLabel>
        <ToggleGroup
          type="single"
          variant="outline"
          aria-labelledby={`${fieldId}-mode`}
          className="w-fit flex-wrap justify-start"
          value={mode}
          onValueChange={v => { if (v) setMode(v as DateMode); }}
        >
          <ToggleGroupItem value="day" className={MODE_ITEM}>A day (± window)</ToggleGroupItem>
          <ToggleGroupItem value="range" className={MODE_ITEM}>From / to dates</ToggleGroupItem>
          <ToggleGroupItem value="weekday" className={MODE_ITEM}>A weekday of a month</ToggleGroupItem>
          <ToggleGroupItem value="easter" className={MODE_ITEM}>Days from Easter</ToggleGroupItem>
        </ToggleGroup>
      </Field>

      {mode === 'weekday' && (
        <div className="grid grid-cols-2 gap-3">
          <Field data-invalid={weekAria.invalid || undefined}>
            <FieldLabel {...weekAria.labelProps}>Which</FieldLabel>
            <Select
              value={String(weekField.field.value ?? 1)}
              onValueChange={v => weekField.field.onChange(Number(v))}
            >
              <SelectTrigger {...weekAria.controlProps} onBlur={weekField.field.onBlur} ref={weekField.field.ref}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {WEEK_NAMES.map(w => (
                  <SelectItem key={w.value} value={String(w.value)}>{w.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldError {...weekAria.errorProps} errors={weekField.fieldState.error ? [weekField.fieldState.error] : undefined} />
          </Field>

          <Field data-invalid={weekdayAria.invalid || undefined}>
            <FieldLabel {...weekdayAria.labelProps}>Weekday</FieldLabel>
            <Select
              value={String(weekdayField.field.value ?? 1)}
              onValueChange={v => weekdayField.field.onChange(Number(v))}
            >
              <SelectTrigger {...weekdayAria.controlProps} onBlur={weekdayField.field.onBlur} ref={weekdayField.field.ref}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {WEEKDAY_NAMES.map((name, i) => (
                  <SelectItem key={name} value={String(i)}>{name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldError {...weekdayAria.errorProps} errors={weekdayField.fieldState.error ? [weekdayField.fieldState.error] : undefined} />
          </Field>
        </div>
      )}

      {mode === 'easter' && (
        <Field data-invalid={easterAria.invalid || undefined}>
          <FieldLabel {...easterAria.labelProps}>
            Days from Easter Sunday <span className="text-muted">(minus is before)</span>
          </FieldLabel>
          <Input
            {...easterAria.controlProps}
            type="number"
            min={-SETTINGS_FESTIVAL_EASTER_OFFSET_MAX}
            max={SETTINGS_FESTIVAL_EASTER_OFFSET_MAX}
            value={Number.isNaN(easterField.field.value) ? '' : String(easterField.field.value ?? 0)}
            // NaN while the box is empty or holds a lone minus: the rule refuses
            // it, so a half-typed offset can't be saved as Easter Sunday.
            onChange={e => easterField.field.onChange(e.target.value === '' ? NaN : Number(e.target.value))}
            onBlur={easterField.field.onBlur}
            ref={easterField.field.ref}
          />
          <FieldError {...easterAria.errorProps} errors={easterField.fieldState.error ? [easterField.fieldState.error] : undefined} />
          <div className="field-hint">
            Good Friday is &minus;2, Easter Monday 1, Ascension Day 39, Pentecost 49. This is the
            Western Easter; the Orthodox one usually falls on another date.
          </div>
        </Field>
      )}

      {mode !== 'easter' && <div className="grid grid-cols-2 gap-3">
        <Field data-invalid={monthAria.invalid || undefined}>
          <FieldLabel {...monthAria.labelProps}>{ranged ? 'From month' : mode === 'weekday' ? 'Of' : 'Month'}</FieldLabel>
          <Select
            value={String(month)}
            onValueChange={v => {
              // Display-only clamp so Oct 31 → February can't leave an
              // impossible date; the schema owns the real validity rule.
              const nextMonth = Number(v);
              monthField.field.onChange(nextMonth);
              const maxDay = DAYS_IN_MONTH(nextMonth);
              if (dayField.field.value > maxDay) dayField.field.onChange(maxDay);
            }}
          >
            <SelectTrigger {...monthAria.controlProps} onBlur={monthField.field.onBlur} ref={monthField.field.ref}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {MONTH_NAMES.map((name, i) => (
                <SelectItem key={i + 1} value={String(i + 1)}>{name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldError {...monthAria.errorProps} errors={monthField.fieldState.error ? [monthField.fieldState.error] : undefined} />
        </Field>

        {mode !== 'weekday' && <Field data-invalid={dayAria.invalid || undefined}>
          <FieldLabel {...dayAria.labelProps}>{ranged ? 'From day' : 'Day'}</FieldLabel>
          <Select
            value={String(dayField.field.value)}
            onValueChange={v => dayField.field.onChange(Number(v))}
          >
            <SelectTrigger {...dayAria.controlProps} onBlur={dayField.field.onBlur} ref={dayField.field.ref}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Array.from({ length: DAYS_IN_MONTH(month) }, (_, i) => (
                <SelectItem key={i + 1} value={String(i + 1)}>{i + 1}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldError {...dayAria.errorProps} errors={dayField.fieldState.error ? [dayField.fieldState.error] : undefined} />
        </Field>}
      </div>}

      {nextOn && <div className="field-hint -mt-2">Next on <strong>{nextOn}</strong>.</div>}

      {ranged && (
        <div className="grid grid-cols-2 gap-3">
          <Field data-invalid={endMonthAria.invalid || undefined}>
            <FieldLabel {...endMonthAria.labelProps}>To month</FieldLabel>
            <Select
              value={String(endMonth)}
              onValueChange={v => {
                const nextMonth = Number(v);
                endMonthField.field.onChange(nextMonth);
                const maxDay = DAYS_IN_MONTH(nextMonth);
                if ((endDayField.field.value ?? 1) > maxDay) endDayField.field.onChange(maxDay);
                // Both or neither: a range always carries its end day.
                if (endDayField.field.value == null) endDayField.field.onChange(1);
              }}
            >
              <SelectTrigger {...endMonthAria.controlProps} onBlur={endMonthField.field.onBlur} ref={endMonthField.field.ref}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {MONTH_NAMES.map((name, i) => (
                  <SelectItem key={i + 1} value={String(i + 1)}>{name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldError {...endMonthAria.errorProps} errors={endMonthField.fieldState.error ? [endMonthField.fieldState.error] : undefined} />
          </Field>

          <Field data-invalid={endDayAria.invalid || undefined}>
            <FieldLabel {...endDayAria.labelProps}>To day</FieldLabel>
            <Select
              value={String(endDayField.field.value ?? 1)}
              onValueChange={v => endDayField.field.onChange(Number(v))}
            >
              <SelectTrigger {...endDayAria.controlProps} onBlur={endDayField.field.onBlur} ref={endDayField.field.ref}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Array.from({ length: DAYS_IN_MONTH(endMonth) }, (_, i) => (
                  <SelectItem key={i + 1} value={String(i + 1)}>{i + 1}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldError {...endDayAria.errorProps} errors={endDayField.fieldState.error ? [endDayField.fieldState.error] : undefined} />
          </Field>
        </div>
      )}

      <TextField
        control={control}
        name={`festivals.${idx}.description`}
        label="Description (optional)"
        placeholder="Short note about the festival"
        description="A short note your DJ can weave into its chat while the festival is on."
        maxLength={SETTINGS_FESTIVAL_DESCRIPTION_MAX}
      />

      <div className="grid grid-cols-2 gap-3">
        <SelectField
          control={control}
          name={`festivals.${idx}.mood`}
          label="Mood"
          options={moodOptions}
        />

        {!ranged && <Field data-invalid={windowAria.invalid || undefined}>
          <FieldLabel {...windowAria.labelProps}>
            Window <span className="text-muted">(days)</span>
          </FieldLabel>
          <Input
            {...windowAria.controlProps}
            type="number"
            min={0}
            max={SETTINGS_FESTIVAL_WINDOW_DAYS_MAX}
            value={String(windowField.field.value)}
            onChange={e => {
              const n = Math.max(
                0,
                Math.min(SETTINGS_FESTIVAL_WINDOW_DAYS_MAX, Number(e.target.value) || 0),
              );
              windowField.field.onChange(n);
            }}
            onBlur={windowField.field.onBlur}
            ref={windowField.field.ref}
          />
          <FieldError {...windowAria.errorProps} errors={windowField.fieldState.error ? [windowField.fieldState.error] : undefined} />
        </Field>}
      </div>
      <div className="field-hint -mt-2">
        {ranged
          ? `Music and spoken tone shift into the mood from the first date through the last, both included, for up to ${SETTINGS_FESTIVAL_RANGE_DAYS_MAX} days. A range can run past New Year.`
          : 'Music and spoken tone shift into the mood for the days around the date — a 3-day window covers a full week.'}
      </div>
    </div>
  );
}

export default function FestivalsSection() {
  const { adminFetch, needsAuth, hydrated } = useAdminAuth();
  const settingsQuery = useSettingsQuery<FestivalSettingsData>({
    adminFetch,
    enabled: hydrated && !needsAuth,
  });
  const [loaded, setLoaded] = useState(false);
  const [moods, setMoods] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Which-row-is-open UI state, kept out of the form. `editIdx` is the
  // festivals[] index open for both add and edit (add appends a blank row so
  // it binds through the same field array); `editing` tells Cancel whether to
  // remove the fresh append or revert to the snapshot taken on open.
  const [editing, setEditing] = useState(false);
  const [editIdx, setEditIdx] = useState<number | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);
  const editSnapshot = useRef<Festival | null>(null);
  const appliedRevisionRef = useRef(0);
  const pendingSettingsRef = useRef<{ revision: number; data: FestivalSettingsData } | null>(null);
  const fieldId = useId();

  // null moodNames means "this caller cannot check that rule"; the browser has
  // the live list, so pass it and the editor refuses a dead mood exactly when
  // the controller would. Memoised: a factory schema rebuilds the resolver.
  const schema = useMemo(
    () => z.object({ festivals: festivalsSchema({ moodNames: moods }) }),
    [moods],
  );
  const form = useZodForm(schema, { festivals: [] });
  // Widens the control's declared `{ festivals: unknown }` to the schema's
  // output type. Type-level only; same object at runtime.
  const arrayControl = form.control as unknown as Control<FestivalsFormValues>;
  const { fields, append, update, remove: removeField } = useFieldArray({
    control: arrayControl,
    name: 'festivals',
    keyName: '_rhfKey',
  });
  const watchedFestivals = useWatch({ control: arrayControl, name: 'festivals' }) ?? [];

  const saveMutation = useSettingsMutation<FestivalSettingsData>({ adminFetch });

  useEffect(() => {
    if (settingsQuery.error) {
      setErr(errorMessage(settingsQuery.error));
      return;
    }
    const revision = settingsQuery.dataUpdatedAt;
    if (settingsQuery.data && revision && appliedRevisionRef.current !== revision) {
      pendingSettingsRef.current = { revision, data: settingsQuery.data };
    }
    const pending = pendingSettingsRef.current;
    if (!pending || (loaded && form.formState.isDirty)) return;
    const j = pending.data;
    // The settings schema normalises festivals on every save.
    const vals = j?.values?.festivals;
    const loadedList = Array.isArray(vals) ? (vals as Festival[]) : [];
    form.reset({ festivals: sortFestivals(loadedList) });
    setLoaded(true);
    // Vocabulary comes from the server so the dropdown can't drift from what
    // the controller will accept.
    const moodVals = j?.tts?.moods;
    setMoods(Array.isArray(moodVals) ? (moodVals as string[]) : []);
    setErr(null);
    appliedRevisionRef.current = pending.revision;
    pendingSettingsRef.current = null;
  }, [
    settingsQuery.data, settingsQuery.dataUpdatedAt, settingsQuery.error,
    loaded, form, form.formState.isDirty,
  ]);

  const load = useCallback(async () => { await settingsQuery.refetch(); }, [settingsQuery]);

  // `moods` arrives asynchronously; re-validate rather than remounting the
  // form, which would drop an edit in progress.
  useEffect(() => {
    void form.trigger();
  }, [moods, form]);

  const persist = useCallback(async (list: Festival[]) => {
    setBusy(true);
    try {
      const receipt = await saveMutation.mutateAsync({ festivals: list });
      form.reset({ festivals: sortFestivals(list) });
      setEditIdx(null);
      setEditing(false);
      const saved = `${list.length} festival${list.length === 1 ? '' : 's'} saved`;
      if (receipt.refreshError) notify.err(`${saved}, but refresh failed: ${receipt.refreshError}`);
      else notify.ok(saved);
    } catch (e) {
      if (e instanceof AdminResponseError) {
        applyServerFieldErrors(form, (e.body as { fieldErrors?: Record<string, string> }).fieldErrors);
      }
      notify.err(`Save failed: ${errorMessage(e)}`);
    } finally {
      setBusy(false);
    }
  }, [form, saveMutation]);

  const commit = form.handleSubmit(values => persist(values.festivals));

  const startAdd = () => {
    append({ ...EMPTY_FESTIVAL });
    // `fields.length` here is this render's (pre-append) count, i.e. exactly
    // the index the new row lands at.
    setEditIdx(fields.length);
    setEditing(true);
    // Errors populate lazily; without this the modal opens on a disabled Save
    // with no message under the blank Name field.
    void form.trigger('festivals');
  };

  const startEdit = (idx: number) => {
    editSnapshot.current = watchedFestivals[idx] ?? null;
    setEditIdx(idx);
    setEditing(false);
  };

  const cancelEdit = () => {
    if (editIdx === null) return;
    if (editing) {
      removeField(editIdx);
    } else if (editSnapshot.current) {
      update(editIdx, editSnapshot.current);
    }
    setEditIdx(null);
    setEditing(false);
    editSnapshot.current = null;
  };

  const confirmRemove = () => {
    if (confirmDelete == null) return;
    const updated = watchedFestivals.filter((_, i) => i !== confirmDelete);
    setConfirmDelete(null);
    setEditIdx(null);
    setEditing(false);
    void persist(updated);
  };

  if (!hydrated || needsAuth) return null;

  // Grouped into month sections, carrying the original index so a row click
  // edits the right entry.
  const now = new Date();
  const timings = watchedFestivals.map(f => festivalTiming(f, now));
  const nextIdx = timings.length
    ? timings.reduce((best, t, i) => (t.until < (timings[best]?.until ?? Infinity) ? i : best), 0)
    : -1;
  const months: Array<{ month: number; rows: Array<{ f: Festival; idx: number; day: number }> }> = [];
  watchedFestivals.forEach((f, idx) => {
    const { month, day } = listDate(f, now);
    const last = months[months.length - 1];
    if (last && last.month === month) last.rows.push({ f, idx, day });
    else months.push({ month, rows: [{ f, idx, day }] });
  });

  return (
    <section className="grid gap-6">
      {err && <ErrorState error={err} onRetry={load} />}

      {!loaded && !err && <SkeletonRows rows={4} />}

      {loaded && (
        // Opens straight on its card, like the other Moods tabs: the page
        // header above already says where this is.
        <Card
          title="Festival calendar"
          sub={`${watchedFestivals.length} date${watchedFestivals.length === 1 ? '' : 's'} · click one to edit`}
          right={
            <Btn sm tone="accent" className="min-h-9 sm:min-h-0" onClick={startAdd}>
              Add festival
            </Btn>
          }
        >
          <p className="field-hint mb-4 max-w-[80ch] leading-snug">
            Dates that set a mood: the station leans into the nearest one as it comes around.
            They don&apos;t choose the music. For songs that air only between two dates, such as
            a Christmas playlist, add a Seasonal rule on{' '}
            <a href="/admin/library?tab=blocked" className="underline">Library → Tidy up → Blocked</a>.
          </p>
          {watchedFestivals.length === 0 ? (
            <EmptyState
              art="calendar"
              title="Nothing on the calendar yet"
              description="Add your first date to get started."
            />
          ) : (
            <div className="grid">
              {months.map(({ month, rows }) => (
                // By first row, not month: an entry still being added can repeat one.
                <div key={rows[0]!.idx}>
                  <div className="mt-4 mb-1 flex items-center gap-3 first:mt-0">
                    <span className="caption">{MONTH_NAMES[month - 1]}</span>
                    <span className="flex-1 border-t border-dashed border-separator-strong" />
                  </div>
                  {rows.map(({ f, idx, day }) => (
                    <button
                      key={idx}
                      type="button"
                      disabled={busy}
                      onClick={() => startEdit(idx)}
                      /* Mood/window drop to a second row on mobile: three
                         columns leave the name only ~170px at 390px. */
                      className="grid w-full cursor-pointer grid-cols-[30px_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1 px-1.5 py-2 text-left hover:bg-[var(--ink-soft)] sm:grid-cols-[30px_1fr_auto] sm:gap-y-0"
                    >
                      <span className="mono-num col-start-1 row-start-1 text-[12px] text-muted">
                        {String(day).padStart(2, '0')}
                      </span>
                      <span className="col-start-2 row-start-1 min-w-0">
                        <span className="flex items-baseline gap-2.5">
                          <span className="truncate text-[13px] font-bold">{f.name}</span>
                          {timings[idx]?.active ? (
                            <span className="flex-none text-[9px] font-bold tracking-[0.2em] text-vermilion uppercase">
                              ● now
                            </span>
                          ) : idx === nextIdx ? (
                            <span className="flex-none text-[9px] font-bold tracking-[0.2em] text-muted uppercase">
                              up next · {timings[idx]?.until}d
                            </span>
                          ) : null}
                        </span>
                        {f.description ? (
                          <span className="block truncate text-[11px] leading-[1.5] text-muted">
                            {f.description}
                          </span>
                        ) : null}
                      </span>
                      <span className="col-start-2 row-start-2 flex items-baseline gap-2.5 text-[10px] tracking-[0.08em] text-muted sm:col-start-3 sm:row-start-1">
                        <span>{f.mood}</span>
                        {festivalSpanLabel(f) ? <span className="mono-num">{festivalSpanLabel(f)}</span> : null}
                      </span>
                    </button>
                  ))}
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      <Modal
        open={editIdx !== null}
        onOpenChange={o => { if (!o) cancelEdit(); }}
        title={editing ? 'new festival' : 'edit festival'}
        sub={!editing && editIdx !== null ? watchedFestivals[editIdx]?.name : undefined}
        width={520}
        footer={
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            {!editing && editIdx !== null ? (
              <Btn sm tone="danger" className="min-h-9 sm:min-h-0" onClick={() => setConfirmDelete(editIdx)} disabled={busy}>
                Remove
              </Btn>
            ) : (
              <span />
            )}
            <div className="flex items-center gap-2">
              <Btn sm className="min-h-9 sm:min-h-0" onClick={cancelEdit} disabled={busy}>Cancel</Btn>
              <Btn
                sm
                tone="accent"
                className="min-h-9 sm:min-h-0"
                onClick={commit}
                disabled={busy || !form.formState.isValid}
              >
                {busy ? 'Saving…' : editing ? 'Add festival' : 'Save changes'}
              </Btn>
            </div>
          </div>
        }
      >
        {editIdx !== null && (
          <FestivalModalFields idx={editIdx} control={arrayControl} moods={moods} fieldId={fieldId} />
        )}
      </Modal>

      <V3AlertDialog
        open={confirmDelete != null}
        onOpenChange={(o) => { if (!o) setConfirmDelete(null); }}
        title="Remove festival"
        description={
          confirmDelete != null
            ? `Remove "${watchedFestivals[confirmDelete]?.name}" from the festival calendar?`
            : ''
        }
        confirmLabel="Remove"
        danger
        onConfirm={confirmRemove}
      />
    </section>
  );
}
