'use client';
// Bind the whole TTS slot because changing engines resets the voice and server errors name the slot.
import { useId, type ReactNode } from 'react';
import { useController, type Control } from 'react-hook-form';
import type { Persona, PersonaFallbackVoice, PersonasFormValues, SettingsResponse } from './types';
import type { AdminAuth } from '../../../lib/adminAuth';
import { fieldAria } from '@/lib/form';
import { TextareaField } from '@/lib/form-fields';
import { Field, FieldLabel, FieldError } from '@/components/ui/field';
import { Card, Toggle } from '../ui';
import { EngineVoiceFields, ENGINE_UNAVAILABLE } from '../tts/EngineVoiceFields';
import { effectiveTts } from './helpers';
import { Label } from '../../ui/label';
import { VoiceMeter } from './VoiceMeter';
import { cn } from '../../../lib/cn';
import { PERSONA_VOICE_STYLE_MAX, composeTtsControlSpeeds } from '../../../lib/schemas.generated';

// What turning a rescue voice On starts from: the always-available local floor.
const RESCUE_SEED: PersonaFallbackVoice = { engine: 'piper', cloudProvider: 'openai', voice: '' };

interface PersonaVoiceCardProps {
  persona: Persona; // read-only: language (preview) + on-screen labels only
  index: number;
  control: Control<PersonasFormValues>;
  data: SettingsResponse | null;
  defaultEngine: string;
  cloudIssueText: string | null;
  adminFetch: AdminAuth['adminFetch'];
}

export function PersonaVoiceCard({
  persona, index, control, data, defaultEngine, cloudIssueText, adminFetch,
}: PersonaVoiceCardProps) {
  const { field, fieldState } = useController({ control, name: `personas.${index}.tts` });
  const tts = field.value;
  const uid = useId();
  const aria = fieldAria(`${uid}-tts`, fieldState.error);

  // The persona's own rescue voice (#2029), tried before the station Fallback
  // voice when this persona's engine fails. null = none.
  const { field: rescueField, fieldState: rescueState } = useController({
    control, name: `personas.${index}.fallbackVoice`,
  });
  const rescue = rescueField.value;
  const rescueAria = fieldAria(`${uid}-rescue`, rescueState.error);
  // Checked per provider, as on the station Fallback card: a cloud rescue whose
  // provider has no key is skipped at rescue time.
  const rescueCloudUnconfigured = rescue?.engine === 'cloud'
    && rescue.cloudProvider !== 'openai-compatible'
    && data?.tts?.available?.cloudByProvider?.[rescue.cloudProvider] === false;

  const gain = tts.gainDb ?? 0;
  const gainLabel = !gain
    ? '0 dB'
    : `${gain > 0 ? '+' : '−'}${Math.abs(gain).toFixed(1)} dB`;

  const speed = tts.speed ?? 1;
  // Chatterbox/PocketTTS do not honour speed, so the control is shown but
  // disabled there. Asked of the RESOLVED engine: a persona on the station
  // default has no engine of its own.
  const resolved = effectiveTts({ tts }, data);
  const resolvedEngine = resolved?.engine;
  const speedSupported =
    resolvedEngine !== 'chatterbox' && resolvedEngine !== 'pocket-tts';
  // Previews are deterministic auditions of the two saved controls. The live
  // dispatcher adds the current daypart/show factor later, at air time.
  const previewSpeed = composeTtsControlSpeeds(
    resolvedEngine ? data?.values?.tts?.speed?.[resolvedEngine] : undefined,
    speed,
  );

  // The last link of the chain: the station's own fallback voice, as saved.
  const stationFallback = data?.values?.tts?.fallback ?? null;

  return (
    <>
    <Card flat title="Voice" sub="text-to-speech engine">
      <div className="lg:grid lg:grid-cols-2 lg:items-start lg:gap-x-8">
        <Field data-invalid={aria.invalid || undefined} {...aria.groupProps} className="min-w-0">
          {/* Use a labelled group because engine and voice are separate controls. */}
          <FieldLabel asChild className="caption" {...aria.labelledByProps}>
            <span>Engine &amp; voice</span>
          </FieldLabel>
          <EngineVoiceFields
            value={tts}
            onChange={patch => field.onChange({ ...tts, ...patch })}
            data={data}
            adminFetch={adminFetch}
            previewSpeed={previewSpeed}
            previewLanguage={persona.language}
            previewVoiceStyle={persona.voiceStyle}
            cloudIssue={cloudIssueText && (
              <>
                <strong>This cloud voice won’t play.</strong> {cloudIssueText}{' '}
                Until that’s fixed, this persona falls back to <strong>{defaultEngine}</strong>.
              </>
            )}
            allowInherit
            inheritResolvesTo={resolved ?? null}
            engineHint={<>
              Follow the station, or give this persona its own engine and voice.
              The badge shows whether an engine is ready in this build.
            </>}
            inheritNote={<>
              Follows <strong>Settings → TTS voice</strong>, now <strong>{defaultEngine}</strong>.{' '}
              {resolvedEngine === 'piper' || resolvedEngine === 'kokoro'
                ? <>Piper and Kokoro share voice ids, so the voice below is the one
                    that speaks, and it carries over if the station switches
                    between the two.</>
                : <>{defaultEngine} takes its voice from the station, so there is
                    none to set here. For a voice of its own, pin an engine above
                    or switch the station to Piper or Kokoro.</>}
            </>}
            unavailableNote={engine => (
              <>{ENGINE_UNAVAILABLE[engine]} This persona falls back to{' '}
                <strong>{defaultEngine}</strong> until it&apos;s up.</>
            )}
            previewHint={<>
              A short sample in this persona&apos;s voice and language, at the saved
              station and persona speeds. Programme pacing and the dB trim are
              applied on air.
            </>}
          />
          <FieldError
            {...aria.errorProps}
            errors={fieldState.error ? [fieldState.error] : undefined}
          />
        </Field>

        <div className="field mt-3.5 max-w-[360px] lg:mt-0 lg:max-w-[460px]">
          {resolvedEngine === 'gemini' && (
            <TextareaField
              control={control}
              name={`personas.${index}.voiceStyle`}
              label="Delivery style"
              description="How Gemini should sound, e.g. warm and unhurried, or dry and understated. The sample uses it."
              maxLength={PERSONA_VOICE_STYLE_MAX}
              rows={3}
              placeholder="Warm and unhurried"
            />
          )}
          <div className="flex items-baseline justify-between gap-3">
            <Label>Voice level (dB)</Label>
            <span className="font-mono text-[15px] font-extrabold text-[var(--accent)] tabular-nums">{gainLabel}</span>
          </div>
          <VoiceMeter
            value={gain}
            onChange={v => field.onChange({ ...tts, gainDb: v })}
          />
          <div className="mt-1.5 flex justify-between text-[8px] font-bold tracking-[0.1em] text-muted tabular-nums">
            <span>−12 dB</span>
            <span className="-translate-x-1/2">0</span>
            <span>+12 dB</span>
          </div>
          <div className="field-hint leading-snug">
            Loudness on top of the engine level. Drag, or use the arrow keys.
          </div>

          <div className="field mt-4">
            <div className="flex items-baseline justify-between gap-3">
              <Label>Speech speed</Label>
              <span className="font-mono text-[15px] font-extrabold text-[var(--accent)] tabular-nums">{speed.toFixed(2)}×</span>
            </div>
            <input
              type="range"
              min={0.5}
              max={2}
              step={0.05}
              value={speed}
              disabled={!speedSupported}
              onChange={e => field.onChange({ ...tts, speed: Number(e.target.value) })}
              aria-label="Speech speed multiplier"
              className={cn(
                'mt-1.5 w-full accent-[var(--accent)]',
                !speedSupported && 'opacity-40',
              )}
            />
            <div className="mt-1.5 flex justify-between text-[8px] font-bold tracking-[0.1em] text-muted tabular-nums">
              <span>0.5× slower</span>
              <span className="-translate-x-1/2">1.0×</span>
              <span>2.0× faster</span>
            </div>
            <div className="field-hint leading-snug">
              {speedSupported
                ? resolvedEngine === 'remote'
                  ? <>Pace on top of the engine&apos;s own. Remote applies it locally with ffmpeg; without ffmpeg the audio keeps its original speed. The programme may shape it further on air.</>
                  : <>Pace on top of the engine&apos;s own.</>
                : <>This engine ignores speed. Piper, Kokoro, cloud and Remote honour it.</>}
            </div>
          </div>
        </div>
      </div>

    </Card>

    {/* Its own section, drawn as the chain a line falls down when a voice
        fails: this persona's voice, then its rescue voice, then the station's
        fallback. The rescue link is a switch; off, the chain skips it. */}
    <Card flat title="Rescue voice" sub="who speaks when this voice fails">
      <Field data-invalid={rescueAria.invalid || undefined} {...rescueAria.groupProps} className="@container min-w-0">
        <FieldLabel asChild className="sr-only" {...rescueAria.labelledByProps}>
          <span>Rescue voice</span>
        </FieldLabel>
        <ol className="grid items-stretch gap-y-1 @min-[720px]:grid-cols-[1fr_auto_1.15fr_auto_1fr]">
          <ChainLink step="1" title="This persona" state="ink">
            <VoiceName slot={resolved} />
            <span className="text-muted">speaks every line</span>
          </ChainLink>
          <ChainArrow label="if it fails" />
          <ChainLink
            step="2"
            title="Rescue voice"
            state={rescue ? 'lit' : 'skipped'}
            right={(
              <Toggle
                on={!!rescue}
                onClick={() => rescueField.onChange(rescue ? null : RESCUE_SEED)}
                ariaLabel="Rescue voice"
              />
            )}
          >
            {rescue ? (
              <>
                <VoiceName slot={rescue} />
                <span className="text-muted">this persona&apos;s own stand-in</span>
              </>
            ) : (
              <>
                <span className="font-bold text-muted">Off</span>
                <span className="text-muted">skipped, straight to the station</span>
              </>
            )}
          </ChainLink>
          <ChainArrow label={rescue ? 'if that fails too' : 'so'} dashed={!rescue} />
          {/* Off, the station rescues on its default engine; on, with the
              voice picked in Settings. Either way it is one voice for all. */}
          <ChainLink step="3" title="Station fallback" state="plain">
            {stationFallback?.enabled
              ? <VoiceName slot={stationFallback} />
              : <span className="min-w-0 truncate font-bold text-ink">{defaultEngine}<span className="font-medium"> · station default</span></span>}
            <span className="text-muted">the same voice for every persona</span>
          </ChainLink>
        </ol>
        <p className="mt-2.5 max-w-[70ch] text-[12px] leading-snug text-muted">
          On a co-hosted show, give each host a rescue voice so one never airs sounding like
          the other. Keys and servers come from <strong>Settings → TTS voice</strong>.
        </p>
        {rescue && (
          <div className="mt-4 max-w-[620px] border-l-2 border-vermilion pl-4">
            <EngineVoiceFields
              value={rescue}
              onChange={patch => rescueField.onChange({ ...rescue, ...patch })}
              data={data}
              adminFetch={adminFetch}
              previewLanguage={persona.language}
              engineHint={<>
                Pick an engine that can&apos;t fail the same way as the main one.
                A local engine is the safest.
              </>}
              unavailableNote={engine => (
                <>{ENGINE_UNAVAILABLE[engine]} A rescue voice that can&apos;t speak
                  is skipped, and the station&apos;s <strong>Fallback voice</strong>{' '}
                  takes the line.</>
              )}
              cloudIssue={rescueCloudUnconfigured && (
                <>
                  <strong>This rescue voice won’t play.</strong> That cloud provider
                  has no API key, so it is skipped and the station&apos;s{' '}
                  <strong>Fallback voice</strong> takes the line.
                </>
              )}
              previewHint={<>A short sample in the rescue voice.</>}
            />
          </div>
        )}
        <FieldError
          {...rescueAria.errorProps}
          errors={rescueState.error ? [rescueState.error] : undefined}
        />
      </Field>
    </Card>
    </>
  );
}

/** An engine and its voice, as one name ("kokoro · bm_george"). */
function VoiceName({ slot }: { slot?: { engine?: string; voice?: string } | null }) {
  if (!slot?.engine) return <span className="font-bold text-ink">—</span>;
  return (
    <span className="min-w-0 truncate font-bold text-ink" title={slot.voice || undefined}>
      {slot.engine}
      {slot.voice ? <span className="font-medium"> · {slot.voice}</span> : null}
    </span>
  );
}

/** One voice in the chain. `lit` is a link the operator switched on, `skipped`
 *  one the chain passes over (construction lines), `ink` and `plain` the two
 *  that are always there. */
function ChainLink({
  step, title, state, right, children,
}: {
  step: string;
  title: string;
  state: 'ink' | 'lit' | 'skipped' | 'plain';
  right?: ReactNode;
  children: ReactNode;
}) {
  return (
    <li
      className={cn(
        'grid content-start gap-1.5 border px-3 py-2.5',
        state === 'ink' && 'border-ink',
        state === 'lit' && 'border-vermilion bg-[var(--accent-soft)]',
        state === 'skipped' && 'border-dashed border-ink/40',
        state === 'plain' && 'border-ink/50',
      )}
    >
      <div className="flex items-center justify-between gap-3">
        <span className="flex items-baseline gap-2 text-[9px] font-bold tracking-[0.2em] uppercase">
          <span className={cn('mono-num', state === 'lit' ? 'text-vermilion' : 'text-muted')}>{step}</span>
          <span className={state === 'skipped' ? 'text-muted' : 'text-ink'}>{title}</span>
        </span>
        {right}
      </div>
      <div className="grid gap-0.5 text-[12px] leading-snug">{children}</div>
    </li>
  );
}

/** The step between two links: across on a wide card, down on a narrow one. */
function ChainArrow({ label, dashed }: { label: string; dashed?: boolean }) {
  return (
    <li aria-hidden="true" className="flex items-center gap-1.5 px-1 py-0.5 text-muted @min-[720px]:flex-col @min-[720px]:justify-center @min-[720px]:px-2">
      <span className="text-[8px] font-bold tracking-[0.16em] whitespace-nowrap uppercase">{label}</span>
      <svg viewBox="0 0 40 10" className="h-2.5 w-10 rotate-90 @min-[720px]:rotate-0" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M1 5 H36" strokeDasharray={dashed ? '3 3' : undefined} />
        <path d="M32 1.5 L37 5 L32 8.5" />
      </svg>
    </li>
  );
}
