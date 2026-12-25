'use client';

// DJ Hot Mix for one show: the switch, the tempo step, the overlap, the phrase
// mix and its pick preference, the BPM curve over the show's running time
// (HotMixCurveEditor.tsx), and the requests toggle. What they do on air is the controller's
// music/hot-mix-policy.ts (the picks, the requests), music/hot-mix-seam.ts and
// music/phrase-mix-policy.ts (the transitions); this only edits the saved block
// (lib.ts hotMixPayload decides what is sent).

import { useId, type ChangeEvent, type ReactNode } from 'react';
import { useController, useWatch, type Control } from 'react-hook-form';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { FieldDescription, FieldError } from '../../ui/field';
import { ShowFieldHelp } from './ShowEditorLayout';
import { HotMixCurveEditor } from './HotMixCurveEditor';
import { HotMixNotice } from './HotMixNotice';
import type { CurvePoint } from './hot-mix-curve';
import type { AdminFetch } from '@/lib/admin-query';
import { cn } from '@/lib/cn';
import { fieldAria } from '@/lib/form';
import { SwitchField, ToggleGroupField } from '@/lib/form-fields';
import {
  HOT_MIX_PHRASE_BARS,
  HOT_MIX_STEP_PCT_DEFAULT,
  HOT_MIX_STEP_PCT_MAX,
  HOT_MIX_STEP_PCT_MIN,
} from '@/lib/schemas.generated';
import type { ShowsFormValues } from './types';

const PHRASE_BAR_OPTIONS = HOT_MIX_PHRASE_BARS.map(n => ({ value: String(n), label: `${n} bars` }));

// The number an input holds, or the raw text while it is being typed: the
// schema reads numeric strings, and refusing a half-typed value would fight
// the operator.
const numberOrText = (raw: string): number | string => {
  const t = raw.trim();
  if (t === '') return '';
  const n = Number(t);
  return Number.isFinite(n) ? n : t;
};

function HotMixGroup({ title, children }: { title: string; children: ReactNode }) {
  const uid = useId();
  return (
    <div role="group" aria-labelledby={uid} className="grid grid-cols-1 gap-5 border-t border-separator-strong pt-5">
      <h3 id={uid} className="text-xs font-semibold tracking-wide uppercase">{title}</h3>
      {children}
    </div>
  );
}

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
  // What the slider and the graph's band draw while the box is empty or out of range.
  const typedStep = Number(stepCtl.field.value);
  const stepPct = typedStep >= HOT_MIX_STEP_PCT_MIN && typedStep <= HOT_MIX_STEP_PCT_MAX ? typedStep : HOT_MIX_STEP_PCT_DEFAULT;

  // A bad point is marked in its own boxes and reaches the editor's error
  // summary; this shows the list-level ones (too many points).
  const curveErrors = curveCtl.fieldState.error?.message ? [curveCtl.fieldState.error] : undefined;

  return (
    <div className="grid grid-cols-1 gap-5 [&_[data-slot=field-description]]:text-pretty!">
      <SwitchField
        control={control}
        name={`${base}.enabled`}
        label="DJ Hot Mix"
        description="Mixes this show like a DJ set: every pick stays near the tempo below, and transitions are beat-matched. Meant for electronic shows."
      />
      <HotMixNotice adminFetch={adminFetch} enabled={enabled} />
      <ShowFieldHelp title="What it needs, and what airs otherwise">
        Each transition needs both tracks&apos; whole-track beat grids (Settings → Library → Beat grids), with a tempo
        and a bar line the grid can vouch for. While a saved show has Hot Mix on, library runs measure the tracks added from
        then on; tracks already in the library need the beat grid jobs on the Library page. The first show to turn Hot
        Mix on (or the last to turn it off) needs a mixer restart, which builds the tempo stretch; until then this
        show&apos;s transitions stay plain crossfades.
      </ShowFieldHelp>

      <HotMixGroup title="Tempo through the show">
        <div className="field">
          <Label {...curveAria.labelledByProps}>tempo curve (optional)</Label>
          <FieldDescription {...curveAria.descriptionProps}>
            Drag a point to move it, or click the graph to add one. Right-click a point, or press its ✕ below, to remove it.
          </FieldDescription>
          <div {...curveAria.groupProps}>
            <HotMixCurveEditor
              curve={curve}
              stepPct={stepPct}
              disabled={!enabled}
              numberOrText={numberOrText}
              onChange={curveCtl.field.onChange}
            />
          </div>
          <FieldError {...curveAria.errorProps} errors={curveErrors} />
        </div>

        <div className="field">
          <Label {...stepAria.labelProps}>tempo step (%)</Label>
          <div className="flex items-center gap-3">
            <input
              type="range"
              min={HOT_MIX_STEP_PCT_MIN}
              max={HOT_MIX_STEP_PCT_MAX}
              step={0.5}
              disabled={!enabled}
              value={stepPct}
              onChange={(e: ChangeEvent<HTMLInputElement>) => stepCtl.field.onChange(Number(e.target.value))}
              aria-label="Tempo step slider"
              className={cn('w-full max-w-[360px] accent-[var(--accent)]', !enabled && 'opacity-40')}
            />
            <Input
              {...stepAria.controlProps}
              className="w-20 flex-none"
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
          </div>
          <FieldDescription {...stepAria.descriptionProps}>
            How far a pick may sit from the curve: the shaded band. With no curve, how far from the track before it.
          </FieldDescription>
          <ShowFieldHelp title="How the step works">
            Two tracks in a row may differ by up to twice the step. Up to one step, only the incoming track is synced;
            past it, the two meet halfway. The stretch itself never passes 6 %. Half and double time count as the same
            tempo (64 BPM sits next to 128). If the library has nothing inside the step, the station takes the nearest
            tempo it has, preferring a compatible key, and the booth log says so. Tracks whose beat grid can&apos;t vouch
            for a tempo are left out of a mixed show. Anything you queue yourself, and a playlist you steer to, still
            plays.
          </ShowFieldHelp>
          <FieldError {...stepAria.errorProps} errors={stepCtl.fieldState.error ? [stepCtl.fieldState.error] : undefined} />
        </div>
      </HotMixGroup>

      <HotMixGroup title="Transitions">
        <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-2">
          <ToggleGroupField
            control={control}
            name={`${base}.phraseBars`}
            label="overlap"
            disabled={!enabled}
            options={PHRASE_BAR_OPTIONS}
            description="How long two tracks play together. 16 suits radio; 8 is quicker."
          />
          <SwitchField
            control={control}
            name={`${base}.stemMixes`}
            label="Allow stem mixes"
            disabled={!enabled}
            description="When two tracks can't be beat-matched, a stem mix may join them instead of the safe transition. Needs Stem mixes on (Settings → Stems)."
          />
          <SwitchField
            control={control}
            name={`${base}.phraseMix`}
            label="Phrase mix"
            disabled={!enabled}
            description="Brings the next track's kick and bass in exactly as the last one ends."
          />
          <SwitchField
            control={control}
            name={`${base}.preferPhraseReady`}
            label="Prefer phrase-ready tracks"
            disabled={!enabled || !phraseMix}
            description="Offers the DJ the tracks a phrase mix can place first. Nothing is left out."
          />
        </div>
        <div className="grid grid-cols-1 gap-2">
          <ShowFieldHelp title="When two tracks can't be beat-matched">
            With no grid it can trust, or a tempo gap past twice the step, they take the safe transition: the outgoing bass
            drops out on a bar line and the incoming track enters on its first downbeat, so two unsynced kicks never
            overlap. The booth log says which and why.
          </ShowFieldHelp>
          <ShowFieldHelp title="What a phrase mix needs">
            The bar structure of both tracks (Library → Beat grids, &ldquo;Place bar lines and measure bar
            structure&rdquo;) and at least eight bars before the incoming track&apos;s first hard kick; a shorter intro
            takes a shorter overlap, eight bars at a time. Any other pair is beat-matched near the end of the outgoing
            track instead, and the booth log says why.
          </ShowFieldHelp>
        </div>
      </HotMixGroup>

      <HotMixGroup title="Requests">
        <SwitchField
          control={control}
          name={`${base}.closeRequests`}
          label="No listener requests"
          disabled={!enabled}
          description="A request is usually a tempo jump that breaks the mix. Off, requests stay open unless the show's own Close listener requests is on."
        />
      </HotMixGroup>
    </div>
  );
}
