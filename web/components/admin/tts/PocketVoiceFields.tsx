'use client';
import { Label } from '../../ui/label';
import {
  Select, SelectTrigger, SelectValue, SelectContent, SelectItem, SelectGroup,
} from '../../ui/select';
import type { EngineAvailability } from './engineMeta';
import { VoicePicker, type VoicePickerPreviewParams } from './VoicePicker';
import {
  firstPocketVoice, pocketPreview, pocketProfile, pocketVoiceChoices, POCKET_COMMUNITY, POCKET_DEFAULT_VOICE,
  type PocketModelChoice, type PocketVoiceSource,
} from './pocketVoices';

interface PocketVoiceFieldsProps {
  // The stored voice; '' means the engine's default.
  value: string;
  onChange: (voice: string) => void;
  tts: (PocketVoiceSource & { available?: EngineAvailability }) | null | undefined;
  preview: Omit<VoicePickerPreviewParams, 'engine' | 'lang' | 'modelProfile'>;
  model: PocketModelChoice;
  // Always both fields (see PocketModelChoice). Omitted where the place has no
  // model of its own, and then no model controls are shown.
  onModelChange?: (choice: Required<PocketModelChoice>) => void;
  // For a slot: the station's choice, which it may follow. `null` for the
  // station's own settings, which have nothing to follow.
  station: PocketModelChoice | null;
  // The page holds unsaved station edits, so samples must send them.
  stationUnsaved?: boolean;
}

const AUTO = '__auto__';
const STATION = '__station__';

// The PocketTTS model, language and voice controls, shared by the station
// settings and every voice slot.
export function PocketVoiceFields({
  value, onChange, tts, preview, model, onModelChange, station, stationUnsaved = false,
}: PocketVoiceFieldsProps) {
  const profile = pocketProfile(model, station);
  const community = profile === POCKET_COMMUNITY;
  const follows = !!station && !model.pocketTtsProfile;
  const communityOff = tts?.pocketTtsMultilingualEnabled !== true;
  const modelLanguages = (community ? tts?.pocketTtsCommunityLanguages : tts?.pocketTtsLanguages) || [];
  const selected = value || POCKET_DEFAULT_VOICE;
  // null/undefined = not yet known (sidecar still booting). Only false means
  // the engine confirmed it can't clone (issue #238).
  const cloningUnavailable = tts?.available?.pocketTtsCloning === false;
  const { language, languages, groups, isClone, needsToken } = pocketVoiceChoices(tts, selected, { cloningUnavailable, community });
  return (
    <>
      {onModelChange && (
        <div className="field mb-3">
          <Label>PocketTTS model</Label>
          <Select
            value={follows ? STATION : profile}
            onValueChange={v => onModelChange({ pocketTtsProfile: v === STATION ? '' : v, pocketTtsLang: '' })}
          >
            <SelectTrigger aria-label="PocketTTS model"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {station && <SelectItem value={STATION}>Station default</SelectItem>}
                <SelectItem value="official">Kyutai PocketTTS (official)</SelectItem>
                <SelectItem value={POCKET_COMMUNITY} disabled={communityOff}>
                  Community multilingual (English and six Indian languages)
                </SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
          {communityOff && (community || !station) && (
            <div className={community ? 'field-hint text-[var(--danger)]' : 'field-hint'}>
              {community ? 'The community model is switched off, so these lines air in the rescue voice. ' : 'The community model is off. '}
              To use it, set <code>POCKET_TTS_MULTILINGUAL=1</code> in <code>.env</code> and recreate
              the <code>controller</code> and <code>tts-heavy</code> containers.
            </div>
          )}
          {community && !communityOff && (
            <div className="field-hint">
              The first line or sample starts a download of about 418 MB. Until it finishes, lines
              air in the rescue voice and samples say so.
            </div>
          )}
        </div>
      )}
      {onModelChange && !follows && (
        <div className="field mb-3">
          <Label>{community ? 'Sample language' : 'Model language override'}</Label>
          <Select
            value={model.pocketTtsLang || AUTO}
            onValueChange={v => onModelChange({ pocketTtsProfile: profile, pocketTtsLang: v === AUTO ? '' : v })}
          >
            <SelectTrigger aria-label={community ? 'PocketTTS sample language' : 'PocketTTS model language override'}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value={AUTO}>Automatic, {station ? 'the DJ’s language' : 'each DJ’s language'}</SelectItem>
                {modelLanguages.map(l => <SelectItem key={l.id} value={l.id}>{l.label}</SelectItem>)}
              </SelectGroup>
            </SelectContent>
          </Select>
          <div className="field-hint">
            {community
              ? <>Only the sample sentence uses this. On air the model follows the script, whichever of
                  its languages that is in.</>
              : <>One model per language. Automatic uses the DJ’s language, and English when that is
                  blank or not one of these; the voice never changes it. A forced language garbles a
                  script in another one. The first line in a language downloads its model (about 220 MB).</>}
          </div>
        </div>
      )}
      {needsToken && (
        <div className="mb-2.5 border border-[var(--danger)] px-3 py-2.5 text-[11px] leading-[1.6] text-[var(--danger)]">
          This voice <strong>won’t play on the community model</strong>, so its lines air in the
          rescue voice. Its recording is in the gated <code>kyutai/pocket-tts</code> repo on Hugging
          Face: accept the terms there, set <code>HF_TOKEN</code> in <code>.env</code> and recreate{' '}
          <code>tts-heavy</code>, or pick a voice without the <em>needs HF_TOKEN</em> note.
        </div>
      )}
      {tts?.available?.['pocket-tts'] !== false && cloningUnavailable && !community && isClone && (
        <div className="mb-2.5 border border-[var(--danger)] px-3 py-2.5 text-[11px] leading-[1.6] text-[var(--danger)]">
          Voice <strong>cloning is unavailable</strong> in this build, so this
          cloned voice won’t play; PocketTTS reverts to a built-in voice. The
          cloning model (<code>kyutai/pocket-tts</code>) is gated on Hugging Face:
          accept its terms, then set <code>HF_TOKEN</code> in your <code>.env</code>{' '}
          and recreate <code>tts-heavy</code>. Every built-in voice works without a token.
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
        preview={{ ...preview, ...pocketPreview(model, !station || stationUnsaved ? station ?? model : null), engine: 'pocket-tts' }}
      />
    </>
  );
}
