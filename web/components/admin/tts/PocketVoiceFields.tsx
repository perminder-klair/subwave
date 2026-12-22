'use client';
import { Label } from '../../ui/label';
import {
  Select, SelectTrigger, SelectValue, SelectContent, SelectItem, SelectGroup,
} from '../../ui/select';
import type { EngineAvailability } from './engineMeta';
import { VoicePicker, type VoicePickerPreviewParams } from './VoicePicker';
import {
  firstPocketVoice, pocketVoiceChoices, POCKET_DEFAULT_VOICE, type PocketVoiceSource,
} from './pocketVoices';

interface PocketVoiceFieldsProps {
  // The stored voice; '' means the engine's default.
  value: string;
  onChange: (voice: string) => void;
  tts: (PocketVoiceSource & { available?: EngineAvailability }) | null | undefined;
  preview: Omit<VoicePickerPreviewParams, 'engine'>;
}

// The PocketTTS language-group and voice controls, shared by the station
// settings and every voice slot.
export function PocketVoiceFields({ value, onChange, tts, preview }: PocketVoiceFieldsProps) {
  const selected = value || POCKET_DEFAULT_VOICE;
  // null/undefined = not yet known (sidecar still booting). Only false means
  // the engine confirmed it can't clone (issue #238).
  const cloningUnavailable = tts?.available?.pocketTtsCloning === false;
  const { language, languages, groups, isClone } = pocketVoiceChoices(tts, selected, { cloningUnavailable });
  return (
    <>
      {tts?.available?.['pocket-tts'] !== false && cloningUnavailable && isClone && (
        <div className="mb-2.5 border border-[var(--danger)] px-3 py-2.5 text-[11px] leading-[1.6] text-[var(--danger)]">
          Voice <strong>cloning is unavailable</strong> in this build, so this
          cloned voice won’t play; PocketTTS reverts to a built-in voice. The
          cloning model (<code>kyutai/pocket-tts</code>) is gated on Hugging Face:
          accept its terms, then set <code>HF_TOKEN</code> in your <code>.env</code>{' '}
          and restart <code>tts-heavy</code>. Every built-in voice works without a token.
        </div>
      )}
      {languages.length > 0 && (
        <div className="field mb-3">
          <Label>PocketTTS voice language</Label>
          <Select
            value={language}
            onValueChange={lang => {
              const first = firstPocketVoice(tts, lang);
              if (first) onChange(first);
            }}
          >
            <SelectTrigger aria-label="PocketTTS voice language">
              <SelectValue placeholder="Custom voice" />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {languages.map(l => <SelectItem key={l.id} value={l.id}>{l.label}</SelectItem>)}
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>
      )}
      <Label>PocketTTS voice</Label>
      <VoicePicker
        value={selected}
        onChange={onChange}
        groups={groups}
        title="PocketTTS voice"
        preview={{ ...preview, engine: 'pocket-tts' }}
      />
    </>
  );
}
