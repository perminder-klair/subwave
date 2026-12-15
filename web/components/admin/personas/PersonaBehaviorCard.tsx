'use client';
import { useId } from 'react';
import { useController, type Control } from 'react-hook-form';
import type { PersonasFormValues } from './types';
import { FREQUENCIES, LINK_STYLES, SCRIPT_LENGTHS, TONE_DIALS, toneBandIndex } from './constants';
import { Card, Toggle } from '../ui';
import { SteppedFader } from './SteppedFader';
import { ToneKnob } from './ToneKnob';
import { SelectField } from '../../../lib/form-fields';
import { fieldAria } from '../../../lib/form';
import { PERSONA_IDENT_LINES_LIMIT, PERSONA_IDENT_LINE_MAX } from '../../../lib/schemas.generated';
import { Field, FieldLabel, FieldDescription, FieldError } from '../../ui/field';
import { Textarea } from '../../ui/textarea';
import { identLinesFromText } from './ident-lines';

interface PersonaBehaviorCardProps {
  index: number;
  control: Control<PersonasFormValues>;
}

export function PersonaBehaviorCard({ index, control }: PersonaBehaviorCardProps) {
  const frequency = useController({ control, name: `personas.${index}.frequency` });
  const scriptLength = useController({ control, name: `personas.${index}.scriptLength` });
  const identMode = useController({ control, name: `personas.${index}.identMode` });
  const identLines = useController({ control, name: `personas.${index}.identLines` });
  const identLinesId = useId();
  const identAria = fieldAria(identLinesId, identLines.fieldState.error, { hasDescription: true });
  const djMode = useController({ control, name: `personas.${index}.djMode` });
  const linkStyle = useController({ control, name: `personas.${index}.linkStyle` });
  const humour = useController({ control, name: `personas.${index}.humour` });
  const localColour = useController({ control, name: `personas.${index}.localColour` });
  const warmth = useController({ control, name: `personas.${index}.warmth` });
  const dials = { humour, localColour, warmth } as const;

  return (
    <Card flat title="Behaviour" sub="how this persona talks">
      <div className="lg:grid lg:grid-cols-2 lg:items-start lg:gap-x-8">
        {/* Left: the three ladders. How often, how long, and what a link is. */}
        <div>
          <div className="rule-label">talk frequency</div>
          <SteppedFader
            ariaLabel="Talk frequency"
            stops={FREQUENCIES}
            value={frequency.field.value || 'moderate'}
            onChange={frequency.field.onChange}
          />

          <div className="rule-label">script length</div>
          <SteppedFader
            ariaLabel="Script length"
            stops={SCRIPT_LENGTHS}
            value={scriptLength.field.value || 'concise'}
            onChange={scriptLength.field.onChange}
          />

          <div className="rule-label">link style</div>
          <SteppedFader
            ariaLabel="Link style"
            stops={LINK_STYLES}
            value={linkStyle.field.value || 'natural'}
            onChange={linkStyle.field.onChange}
          />
        </div>

        {/* Right: the character. Tone, the DJ-mode switch, and station IDs. */}
        <div className="mt-4 lg:mt-0">
          <div className="rule-label">tone</div>
          <div className="grid grid-cols-3 gap-2 sm:gap-4">
            {TONE_DIALS.map(d => {
              const dial = dials[d.id];
              const val = dial.field.value;
              return (
                <ToneKnob
                  key={d.id}
                  label={d.label}
                  value={val}
                  band={d.words[toneBandIndex(val)]}
                  low={d.low}
                  high={d.high}
                  onChange={dial.field.onChange}
                />
              );
            })}
          </div>
          <div className="field-hint mt-3 leading-snug">
            Added on top of the soul. 4–6 adds nothing to the prompt; lower or higher shifts the voice.
          </div>

          <div className="rule-label">DJ mode</div>
          <div className="grid grid-cols-[1fr_auto] items-center gap-4">
            <div>
              <div className="text-[13px] font-bold">Work the desk like a real DJ</div>
              <div className="mt-0.5 text-[11px] leading-snug text-muted">
                Back-announces, teases what&apos;s next, runs callbacks across the hour and
                talks more often. Off, this persona only narrates between tracks.
              </div>
            </div>
            <Toggle
              on={djMode.field.value}
              onClick={() => djMode.field.onChange(!djMode.field.value)}
              ariaLabel="Work the desk like a real DJ"
            />
          </div>

          <div className="rule-label">station IDs</div>
          <SelectField
            control={control}
            name={`personas.${index}.identMode`}
            label="Station ID mode"
            options={[
              { value: 'improvise', label: 'Improvise' },
              { value: 'verbatim', label: 'Read my lines verbatim' },
            ]}
          />
          {(identMode.field.value === 'verbatim' || !!identLines.field.value?.length || identAria.invalid) && (
            <Field data-invalid={identAria.invalid || undefined} className="mt-3">
              <FieldLabel {...identAria.labelProps}>Station ID lines</FieldLabel>
              <Textarea
                {...identAria.controlProps}
                rows={5}
                value={(identLines.field.value || []).join('\n')}
                onChange={event => identLines.field.onChange(identLinesFromText(event.target.value))}
                onBlur={identLines.field.onBlur}
                ref={identLines.field.ref}
              />
              <FieldDescription {...identAria.descriptionProps}>
                One ID per line. Up to {PERSONA_IDENT_LINES_LIMIT} lines,{' '}
                {PERSONA_IDENT_LINE_MAX} characters each; blank lines are dropped.{' '}
                {identMode.field.value === 'verbatim'
                  ? 'With no lines, IDs stay improvised.'
                  : 'Not read while the mode is Improvise.'}
              </FieldDescription>
              <FieldError {...identAria.errorProps} errors={identLines.fieldState.error ? [identLines.fieldState.error] : undefined} />
            </Field>
          )}
        </div>
      </div>
    </Card>
  );
}
