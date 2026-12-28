// Curated default voices per cloud TTS provider. A free-text "Custom voice id…"
// override sits next to every dropdown, so this only needs the common picks.
import type { CloudProvider, CloudVoice } from './types';

export const CLOUD_VOICES: Record<CloudProvider, CloudVoice[]> = {
  openai: [
    { id: 'alloy',   label: 'Alloy' },
    { id: 'ash',     label: 'Ash' },
    { id: 'ballad',  label: 'Ballad' },
    { id: 'coral',   label: 'Coral' },
    { id: 'echo',    label: 'Echo' },
    { id: 'fable',   label: 'Fable' },
    { id: 'nova',    label: 'Nova' },
    { id: 'onyx',    label: 'Onyx' },
    { id: 'sage',    label: 'Sage' },
    { id: 'shimmer', label: 'Shimmer' },
  ],
  // From ElevenLabs' replacements for its Default voices, which expire on
  // December 31, 2026, with its own descriptions. Voice Library voices need a
  // paid plan over the API (ELEVENLABS_PRESET_NOTE).
  elevenlabs: [
    { id: 'OZ0L6eISlOejga3XjDFt', label: 'Talia — Warm Soft Guide' },
    { id: '6WwXjDDEMyNmFG95zycZ', label: 'Eldrin — Crisp British Baritone' },
    { id: '8dEUmyPMdDdK91vboYih', label: 'Sawyer — Midnight Storyteller' },
    { id: 'g7LVvkPWALzPxOQbF6OE', label: 'Jade — Upbeat and Natural' },
    { id: 'gOupLcAkjEnguROwi4oS', label: 'Darian — Warm Grounded Storyteller' },
    { id: 'QtY3JBOUKEB5xzrRfOKc', label: 'Maisie — Friendly Casual Neighbor' },
    { id: 'fnYMz3F5gMEDGMWcH1ex', label: 'Finley — Articulate Anchor' },
    { id: 'dvbL7qkNGZY1IqPGZAjM', label: 'Elowen — Upbeat Modern Narrator' },
    { id: '22N9cF8z0o7y23njdyaY', label: 'Florence — Atmospheric Storyteller' },
  ],
  // Discovered from GET /model?self=true. Keep the static catalogue empty so
  // manual public/custom reference IDs remain valid.
  'fish-audio': [],
  // Server-specific ids (Chatterbox cloning refs, Qwen3 speaker names), so no
  // curated list. The UI falls back to free text when this array is empty.
  'openai-compatible': [],
};

/** Shown under the voice picker: on a free key every preset is refused, and the
 *  station falls back to a local voice. */
export const ELEVENLABS_PRESET_NOTE = 'ElevenLabs’ preset voices need a paid ElevenLabs plan.';

// The Model field is free text, but this drives the default when an operator
// switches provider: a model id is provider-specific, so an OpenAI id like
// "gpt-4o-mini-tts" is invalid against ElevenLabs. First entry is the default.
export const CLOUD_MODELS: Record<CloudProvider, string[]> = {
  openai: ['gpt-4o-mini-tts', 'tts-1', 'tts-1-hd'],
  elevenlabs: ['eleven_flash_v2_5', 'eleven_v4_turbo', 'eleven_v4', 'eleven_v3_conversational', 'eleven_v3', 'eleven_multilingual_v2'],
  'fish-audio': ['s2.1-pro', 's2.1-pro-free'],
  // Server-specific model ids. Free text only.
  'openai-compatible': [],
};
