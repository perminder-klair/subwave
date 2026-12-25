'use client';

// DJ Hot Mix for one show: the switch, the tempo step, the overlap, the phrase
// mix and its pick preference, the BPM curve over the show's running time, and
// the requests toggle. What they do on air is the controller's
// music/hot-mix-policy.ts (the picks, the requests), music/hot-mix-seam.ts and
// music/phrase-mix-policy.ts (the transitions); this only edits the saved block
// (lib.ts hotMixPayload decides what is sent).

import type { ChangeEvent } from 'react';
import { useId } from 'react';
import { useController, useWatch, type Control } from 'react-hook-form';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { FieldDescription, FieldError } from '../../ui/field';
import { Btn } from '../ui';
import { ShowFieldHelp } from './ShowEditorLayout';
import { HotMixNotice } from './HotMixNotice';
import type { AdminFetch } from '@/lib/admin-query';
import { fieldAria } from '@/lib/form';
import { SelectField, SwitchField } from '@/lib/form-fields';
import {
  HOT_MIX_BPM_MAX,
  HOT_MIX_BPM_MIN,
  HOT_MIX_CURVE_POINTS_MAX,
  HOT_MIX_PHRASE_BARS,
  HOT_MIX_STEP_PCT_DEFAULT,
  HOT_MIX_STEP_PCT_MAX,
  HOT_MIX_STEP_PCT_MIN,
} from '@/lib/schemas.generated';
import type { ShowsFormValues } from './types';

const PHRASE_BAR_OPTIONS = HOT_MIX_PHRASE_BARS.map(n => ({ value: String(n), label: `${n} bars` }));

type CurvePoint = { at: number | string; bpm: number | string };

// A new point lands after the last one, halfway to the end, at its tempo.
export function nextCurvePoint(curve: readonly CurvePoint[]): { at: number; bpm: number } {
  const points = curve
    .map(p => ({ at: Number(p.at), bpm: Number(p.bpm) }))
    .filter(p => Number.isFinite(p.at) && Number.isFinite(p.bpm))
    .sort((a, b) => a.at - b.at);
  const last = points.at(-1);
  if (!last) return { at: 0, bpm: 124 };
  return { at: Math.min(100, Math.round(last.at + (100 - last.at) / 2)), bpm: last.bpm };
}

// The number an input holds, or the raw text while it is being typed: the
// schema reads numeric strings, and refusing a half-typed value would fight
// the operator.
const numberOrText = (raw: string): number | string => {
  const t = raw.trim();
  if (t === '') return '';
  const n = Number(t);
  return Number.isFinite(n) ? n : t;
};

export function HotMixFields({ control, index, adminFetch }: { control: Control<ShowsFormValues>; index: number; adminFetch: AdminFetch }) {
  const uid = useId();
  const base = `shows.${index}.hotMix` as const;
  const enabled = useWatch({ control, name: `${base}.enabled` }) === true;
  const phraseMix = useWatch({ control, name: `${base}.phraseMix` }) !== false;
  const stepCtl = useController({ control, name: `${base}.maxStepPct` });
  const curveCtl = useController({ control, name: `${base}.curve` });
  const stepAria = fieldAria(`${uid}-step`, stepCtl.fieldState.error, { hasDescription: true });
  const curveAria = fieldAria(`${uid}-curve`, curveCtl.fieldState.error, { hasDescription: true });
  const curve: CurvePoint[] = Array.isArray(curveCtl.field.value) ? curveCtl.field.value : [];

  const setPoint = (i: number, key: keyof CurvePoint, raw: string) => {
    curveCtl.field.onChange(curve.map((p, j) => (j === i ? { ...p, [key]: numberOrText(raw) } : p)));
  };
  // A bad point's own error sits on its path (curve.0.bpm) and reaches the
  // editor's error summary; this shows the list-level ones (too many points).
  const curveErrors = curveCtl.fieldState.error?.message ? [curveCtl.fieldState.error] : undefined;

  return (
    <div className="grid gap-5">
      <SwitchField
        control={control}
        name={`${base}.enabled`}
        label="DJ Hot Mix"
        description="Mixes this show like a DJ set: each track the DJ picks stays close to the tempo curve below (or, with no curve, to the track before it), and each transition is beat-matched: the incoming track starts on a downbeat, synced to the outgoing one's tempo, and the two play together over the overlap below. Meant for electronic shows."
      />
      <HotMixNotice adminFetch={adminFetch} enabled={enabled} />
      <ShowFieldHelp title="What it needs, and what airs otherwise">
        Each transition needs both tracks&apos; whole-track beat grids (Settings → Library → Beat grids), with a tempo
        and a bar line the grid can vouch for. While a saved show has Hot Mix on, library runs measure the tracks added from
        then on; tracks already in the library need the beat grid jobs on the Library page. A transition it cannot beat-match (no trusted grid, a tempo gap past twice
        the step) takes the safe transition: the outgoing bass drops out on a bar line and the incoming track enters on
        its first downbeat, so two unsynced kicks never overlap. The booth log says which and why. The first show to
        turn Hot Mix on (or the last to turn it off) needs a mixer restart, which builds the tempo stretch; until then
        this show&apos;s transitions stay plain crossfades.
      </ShowFieldHelp>

      <div className="grid items-start gap-6 xl:grid-cols-2">
        <div className="field">
          <Label {...stepAria.labelProps}>max tempo step (%)</Label>
          <Input
            {...stepAria.controlProps}
            type="number"
            min={HOT_MIX_STEP_PCT_MIN}
            max={HOT_MIX_STEP_PCT_MAX}
            step={0.5}
            placeholder={String(HOT_MIX_STEP_PCT_DEFAULT)}
            disabled={!enabled}
            value={stepCtl.field.value ?? ''}
            onChange={(e: ChangeEvent<HTMLInputElement>) => stepCtl.field.onChange(numberOrText(e.target.value))}
            onBlur={stepCtl.field.onBlur}
            ref={stepCtl.field.ref}
          />
          <FieldDescription {...stepAria.descriptionProps}>
            How far each pick&apos;s tempo may sit from the curve&apos;s tempo where it airs (from the track before it,
            with no curve). At a transition, up to this gap only the incoming track is synced and the outgoing one plays
            untouched; up to twice it the two meet halfway. Between {HOT_MIX_STEP_PCT_MIN} and {HOT_MIX_STEP_PCT_MAX} %,
            {' '}{HOT_MIX_STEP_PCT_DEFAULT} by default; the stretch itself never passes 6 %. Half and double time count as
            the same tempo (64 BPM sits next to 128).
          </FieldDescription>
          <ShowFieldHelp title="When nothing fits">
            The DJ only sees tracks inside the step. If the library has nothing there, the station takes the nearest
            tempo it has, preferring a compatible key, and the booth log says so. A tempo counts only when the track&apos;s
            whole-track beat grid vouches for it: tracks without one are left out of a mixed show. Anything you queue
            yourself, and a playlist you steer to, still plays.
          </ShowFieldHelp>
          <FieldError {...stepAria.errorProps} errors={stepCtl.fieldState.error ? [stepCtl.fieldState.error] : undefined} />
        </div>

        <SelectField
          control={control}
          name={`${base}.phraseBars`}
          label="overlap (bars)"
          disabled={!enabled}
          options={PHRASE_BAR_OPTIONS}
          description="How long the two tracks play together at a beat-matched transition. 16 suits radio; 8 is quicker."
        />

        <div className="grid gap-5">
          <SwitchField
            control={control}
            name={`${base}.phraseMix`}
            label="Phrase mix"
            disabled={!enabled}
            description="Places each transition on the music: the outgoing track leaves after its last hard kick, and the incoming one enters one overlap before its first, so its kick and bass land exactly as the outgoing track ends."
          />
          <SwitchField
            control={control}
            name={`${base}.preferPhraseReady`}
            label="Prefer phrase-ready tracks"
            disabled={!enabled || !phraseMix}
            description="Offers the DJ the tracks a phrase mix can place first; nothing is left out."
          />
          <SwitchField
            control={control}
            name={`${base}.stemMixes`}
            label="Allow stem mixes"
            disabled={!enabled}
            description="When two tracks can't be beat-matched, lets a stem mix join them instead of the safe transition. Needs Stem mixes on (Settings → Stems)."
          />
          <ShowFieldHelp title="Which transitions it changes">
            It needs the bar structure of both tracks (Library → Beat grids, &ldquo;Place bar lines and
            measure bar structure&rdquo;) and at least eight bars before the incoming track&apos;s first hard kick; a
            shorter intro takes a shorter overlap, eight bars at a time. Any other pair is beat-matched near the end of
            the outgoing track instead, and the booth log says why.
          </ShowFieldHelp>
        </div>

        <SwitchField
          control={control}
          name={`${base}.closeRequests`}
          label="No listener requests"
          disabled={!enabled}
          description="Closes listener requests while this show is on air: a request is usually a tempo jump that breaks the mix. Turn off to keep them open (the show's own Close listener requests, when on, still closes them); the DJ's own picks still follow the step."
        />
      </div>

      <div className="field">
        <Label {...curveAria.labelledByProps}>tempo curve (optional)</Label>
        <div {...curveAria.groupProps} className="grid gap-2">
          {curve.length === 0 && (
            <p className="text-sm text-muted-foreground">No curve: the tempo wanders freely within the step.</p>
          )}
          {curve.map((p, i) => (
            <div key={i} className="flex items-center gap-2">
              <Input
                aria-label={`point ${i + 1} position (% of the show)`}
                className="w-20"
                type="number"
                min={0}
                max={100}
                disabled={!enabled}
                value={p.at ?? ''}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setPoint(i, 'at', e.target.value)}
              />
              <span className="text-sm text-muted-foreground">% at</span>
              <Input
                aria-label={`point ${i + 1} tempo (BPM)`}
                className="w-20"
                type="number"
                min={HOT_MIX_BPM_MIN}
                max={HOT_MIX_BPM_MAX}
                disabled={!enabled}
                value={p.bpm ?? ''}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setPoint(i, 'bpm', e.target.value)}
              />
              <span className="text-sm text-muted-foreground">BPM</span>
              <Btn
                sm
                aria-label={`remove point ${i + 1}`}
                disabled={!enabled}
                onClick={() => curveCtl.field.onChange(curve.filter((_, j) => j !== i))}
              >
                Remove
              </Btn>
            </div>
          ))}
          <div>
            <Btn
              sm
              disabled={!enabled || curve.length >= HOT_MIX_CURVE_POINTS_MAX}
              onClick={() => curveCtl.field.onChange([...curve, nextCurvePoint(curve)])}
            >
              Add point
            </Btn>
          </div>
        </div>
        <FieldDescription {...curveAria.descriptionProps}>
          A few points over the show&apos;s running time, each a position in % of the show and a tempo, e.g. 0 % at 118,
          50 % at 128, 100 % at 122 (up to {HOT_MIX_CURVE_POINTS_MAX}). Each pick sits within the step of the curve&apos;s
          tempo where it airs, whatever the track before it played, so the set stays on the curve; two tracks in a row may
          differ by up to twice the step, and the transition meets them halfway.
        </FieldDescription>
        <FieldError {...curveAria.errorProps} errors={curveErrors} />
      </div>
    </div>
  );
}
