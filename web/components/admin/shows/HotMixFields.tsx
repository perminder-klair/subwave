'use client';

// DJ Hot Mix for one show: the switch and the tempo step. What they do on air
// is the controller's music/hot-mix-policy.ts and music/hot-mix-seam.ts; this
// only edits the saved block (lib.ts hotMixPayload decides what is sent).

import type { ChangeEvent } from 'react';
import { useId } from 'react';
import { useController, useWatch, type Control } from 'react-hook-form';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { FieldDescription, FieldError } from '../../ui/field';
import { ShowFieldHelp } from './ShowEditorLayout';
import { fieldAria } from '@/lib/form';
import { SwitchField } from '@/lib/form-fields';
import {
  HOT_MIX_STEP_PCT_DEFAULT,
  HOT_MIX_STEP_PCT_MAX,
  HOT_MIX_STEP_PCT_MIN,
} from '@/lib/schemas.generated';
import type { ShowsFormValues } from './types';

// The number an input holds, or the raw text while it is being typed: the
// schema reads numeric strings, and refusing a half-typed value would fight
// the operator.
const numberOrText = (raw: string): number | string => {
  const t = raw.trim();
  if (t === '') return '';
  const n = Number(t);
  return Number.isFinite(n) ? n : t;
};

export function HotMixFields({ control, index }: { control: Control<ShowsFormValues>; index: number }) {
  const uid = useId();
  const base = `shows.${index}.hotMix` as const;
  const enabled = useWatch({ control, name: `${base}.enabled` }) === true;
  const stepCtl = useController({ control, name: `${base}.maxStepPct` });
  const stepAria = fieldAria(`${uid}-step`, stepCtl.fieldState.error, { hasDescription: true });

  return (
    <div className="grid gap-5">
      <SwitchField
        control={control}
        name={`${base}.enabled`}
        label="DJ Hot Mix"
        description="Beat-matches this show's transitions like a DJ: the incoming track starts on a downbeat, synced to the outgoing one's tempo, and the two play together for eight bars. Meant for electronic shows. The tracks the DJ picks are not changed."
      />
      <ShowFieldHelp title="What it needs, and what airs otherwise">
        Each transition needs both tracks&apos; whole-track beat grids (Settings → Library → Beat grids), with a tempo
        and a bar line the grid can vouch for. A transition it cannot beat-match (no trusted grid, a tempo gap past twice
        the step) takes the safe transition: the outgoing bass drops out on a bar line and the incoming track enters on
        its first downbeat, so two unsynced kicks never overlap. The booth log says which and why. The first show to
        turn Hot Mix on (or the last to turn it off) needs a mixer restart, which builds the tempo stretch; until then
        this show&apos;s transitions stay plain crossfades.
      </ShowFieldHelp>

      <div className="field max-w-xs">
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
          Up to this tempo gap only the incoming track is synced, the outgoing one plays untouched; up to twice it the two
          meet halfway. Between {HOT_MIX_STEP_PCT_MIN} and {HOT_MIX_STEP_PCT_MAX} %, {HOT_MIX_STEP_PCT_DEFAULT} by
          default; the stretch itself never passes 6 %. Half and double time count as the same tempo.
        </FieldDescription>
        <FieldError {...stepAria.errorProps} errors={stepCtl.fieldState.error ? [stepCtl.fieldState.error] : undefined} />
      </div>
    </div>
  );
}
