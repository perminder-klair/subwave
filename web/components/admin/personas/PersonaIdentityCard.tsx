'use client';
import type { ReactNode } from 'react';
import type { Control } from 'react-hook-form';
import { useController } from 'react-hook-form';
import type { Persona, PersonasFormValues } from './types';
import type { AdminAuth } from '../../../lib/adminAuth';
import { NAME_MAX, TAGLINE_MAX, SOUL_MAX, MUSIC_LEAN_MAX, LANGUAGE_MAX, TAGS_MAX, TAG_MAX, TAG_RE, type WinkfoldPack } from './constants';
import { Card } from '../ui';
import { cn } from '../../../lib/cn';
import { TagField } from '../TagField';
import { Label } from '../../ui/label';
import { TextField, TextareaField } from '@/lib/form-fields';
import { AiFill } from '../AiFill';
import { PersonaAvatarPicker } from './PersonaAvatarPicker';
import { CorrectionLanguageNotice } from './CorrectionLanguageNotice';

interface PersonaIdentityCardProps {
  persona: Persona;
  index: number;
  control: Control<PersonasFormValues>;
  isNew: boolean;       // show the AI-draft field only while creating
  adminFetch: AdminAuth['adminFetch'];
  avatarTick: number;
  uploading: boolean;
  // The AI-draft "apply" is the one remaining multi-field bulk patch — every
  // keystroke field below is bound straight to `control` instead.
  onUpdate: (patch: Partial<Persona>) => void;
  // Tags already used by the OTHER personas, offered as one-click adds so the
  // roster converges on one vocabulary instead of near-duplicates.
  tagSuggestions: string[];
  onTagDraftBlockedChange: (blocked: boolean) => void;
  onPickAvatar: (file: File) => void;
  onGenerateAvatar: (pack: WinkfoldPack, seed: string) => void;
  onClearAvatar: () => void;
}

/** The line under a field: what it does, and how full it is. */
function Hint({ children, count, max, className }: { children: ReactNode; count?: number; max?: number; className?: string }) {
  return (
    <div className={cn('field-hint flex items-start justify-between gap-3 leading-snug', className)}>
      <span className="max-w-[62ch] min-w-0">{children}</span>
      {count != null && max != null ? (
        <span className={cn('mono-num shrink-0 whitespace-nowrap', count > max && 'text-[var(--danger)]')}>{count} / {max}</span>
      ) : null}
    </div>
  );
}

export function PersonaIdentityCard({
  persona, index, control, isNew, adminFetch, avatarTick, uploading, tagSuggestions,
  onTagDraftBlockedChange,
  onUpdate, onPickAvatar, onGenerateAvatar, onClearAvatar,
}: PersonaIdentityCardProps) {
  const soulLen = persona.soul.trim().length;
  const musicLeanLen = persona.musicLean.trim().length;
  const tagsCtl = useController({ control, name: `personas.${index}.tags` });
  return (
    <Card flat title="Identity">
      {isNew && (
        <div className="mb-4">
          <AiFill<Partial<Persona>>
            endpoint="/generate/persona"
            resultKey="persona"
            adminFetch={adminFetch}
            placeholder="e.g. a late-night jazz host with a dry wit"
            onApply={(p) => onUpdate(p)}
          />
        </div>
      )}

      <div className="lg:grid lg:grid-cols-2 lg:items-start lg:gap-x-8">
        <div className="grid gap-4">
          <div className="stack-mobile grid grid-cols-[96px_1fr] items-start gap-4">
            <PersonaAvatarPicker
              persona={persona}
              tick={avatarTick}
              uploading={uploading}
              onPick={onPickAvatar}
              onGenerate={onGenerateAvatar}
              onClear={onClearAvatar}
            />
            <div className="grid gap-4">
              <div>
                <TextField
                  control={control}
                  name={`personas.${index}.name`}
                  label="On-air name"
                  maxLength={NAME_MAX}
                />
                <Hint count={persona.name.trim().length} max={NAME_MAX}>
                  Shown in the player. <code>{'{name}'}</code> in prompts.
                </Hint>
              </div>
              <div>
                <TextField
                  control={control}
                  name={`personas.${index}.tagline`}
                  label="Tagline"
                  placeholder="e.g. late-night drift"
                  maxLength={TAGLINE_MAX}
                />
                <Hint count={persona.tagline.trim().length} max={TAGLINE_MAX}>
                  Optional. Shown beside the name.
                </Hint>
              </div>
            </div>
          </div>

          <div>
            <TextField
              control={control}
              name={`personas.${index}.language`}
              label="Language"
              placeholder="English (default)"
              maxLength={LANGUAGE_MAX}
            />
            <Hint count={persona.language.trim().length} max={LANGUAGE_MAX}>
              Every on-air line is written in this language; empty means English. The accent
              comes from the voice, so set one that speaks it under Voice: a Piper{' '}
              <code>it_IT-*.onnx</code> in <code>state/voices/</code>, or a cloud voice.
            </Hint>
            {!isNew && (
              <CorrectionLanguageNotice
                control={control}
                personaId={persona.id}
                language={persona.language}
                adminFetch={adminFetch}
              />
            )}
          </div>

          <div>
            <TextField
              control={control}
              name={`personas.${index}.alsoSpeaks`}
              label="Also speaks"
              placeholder="e.g. Japanese"
              maxLength={LANGUAGE_MAX}
            />
            <Hint count={persona.alsoSpeaks.trim().length} max={LANGUAGE_MAX}>
              Languages mixed into the one above, comma-separated, each written in its own
              script. The voice has to read them all. A custom DJ prompt that says
              &ldquo;exclusively in {'{language}'}&rdquo; contradicts the mix.
            </Hint>
          </div>

          <div>
            <Label>Tags</Label>
            <TagField
              className="mt-1.5"
              value={tagsCtl.field.value || []}
              onChange={tagsCtl.field.onChange}
              pattern={TAG_RE}
              max={TAGS_MAX}
              charMax={TAG_MAX}
              suggestions={tagSuggestions}
              noun="DJ"
              onDraftBlockedChange={onTagDraftBlockedChange}
            />
            <Hint>
              For filing the roster by station, shift or however you group. Enter or a comma
              adds one. Nothing on air reads them.
            </Hint>
          </div>
        </div>

        <div className="mt-4 lg:mt-0">
          <TextareaField
            control={control}
            name={`personas.${index}.soul`}
            label="Soul"
            rows={14}
            placeholder="e.g. warm and dry, never corny, observant, favours one good image over a list"
          />
          <Hint count={soulLen} max={SOUL_MAX}>
            A short personality sketch. <code>{'{soul}'}</code> in prompts.
          </Hint>
          <div className="mt-4">
            <TextareaField
              control={control}
              name={`personas.${index}.musicLean`}
              label="Musical leanings"
              rows={4}
              placeholder="e.g. favour melodic post-punk, deep soul cuts and surprising cover versions"
              maxLength={MUSIC_LEAN_MAX}
            />
            <Hint count={musicLeanLen} max={MUSIC_LEAN_MAX}>
              A private, soft tie-breaker for every picker. It never changes the voice,
              overrides show rules or goes on air. Write only what this presenter favours:
              anything it says to avoid is ignored, so keep exclusions in a show&apos;s filters
              or a Library → Tidy up → Blocked rule.
            </Hint>
            <Hint className="mt-1.5">
              With Agentic Tools, this adds a second LLM review to each pick: about 4 seconds
              on a local 8B model in testing.
            </Hint>
          </div>
        </div>
      </div>
    </Card>
  );
}
