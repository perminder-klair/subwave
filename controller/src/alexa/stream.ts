import {
  ALEXA_STREAM_MOUNTS,
  type AlexaStreamMount,
} from '../schemas/settings.js';
import { advertisedMounts } from '../setup/hosted.js';

type StreamSettings = {
  opusEnabled?: boolean;
  aacEnabled?: boolean;
};

export interface AlexaStreamOption {
  mount: AlexaStreamMount;
  label: string;
  description: string;
  enabled: boolean;
}

const STREAM_DETAILS: Record<AlexaStreamMount, Omit<AlexaStreamOption, 'mount' | 'enabled'>> = {
  '/stream.mp3': {
    label: 'MP3',
    description: 'MP3 stream; the most compatible option for Alexa and other players.',
  },
  '/stream.opus': {
    label: 'Opus',
    description: 'Ogg-Opus stream; enable the Opus mount before selecting it.',
  },
  '/stream.aac': {
    label: 'AAC',
    description: 'AAC-LC ADTS stream; enable the AAC mount before selecting it.',
  },
};

function normalizeAlexaStreamMount(value: unknown): AlexaStreamMount {
  return ALEXA_STREAM_MOUNTS.includes(value as AlexaStreamMount)
    ? value as AlexaStreamMount
    : '/stream.mp3';
}

// Whether the mixer runs this mount: the saved flags through a hosted station's
// bitrate ceiling (setup/hosted.ts advertisedMounts), which switches a mount off
// when none of its bitrates fits under it, as /now-playing and the tune-in
// files say. Self-hosted, the saved flags. Every Alexa check reads this one,
// settings.load() and the save-time check included, so a saved mount the
// ceiling switched off reads as MP3 and an unrelated save still passes.
export function isAlexaStreamMountEnabled(
  mount: AlexaStreamMount,
  stream: StreamSettings | undefined,
): boolean {
  if (mount === '/stream.mp3') return true;
  const running = advertisedMounts(stream);
  if (mount === '/stream.opus') return running.opusEnabled;
  return running.aacEnabled;
}

// A mount the saved flags turn on that a hosted station's ceiling switches off.
// The one case a backup restore lets Alexa fall back to MP3 rather than refuse
// the backup (settings.ts prepareUpdate, `alexaCeilingFallback`); a mount the
// flags themselves leave off is not it. Always false self-hosted.
export function alexaMountCutByCeiling(
  mount: AlexaStreamMount,
  stream: StreamSettings | undefined,
): boolean {
  if (mount === '/stream.mp3') return false;
  const saved = mount === '/stream.opus' ? stream?.opusEnabled === true : stream?.aacEnabled === true;
  return saved && !isAlexaStreamMountEnabled(mount, stream);
}

export function effectiveAlexaStreamMount(
  value: unknown,
  stream: StreamSettings | undefined,
): AlexaStreamMount {
  const mount = normalizeAlexaStreamMount(value);
  return isAlexaStreamMountEnabled(mount, stream) ? mount : '/stream.mp3';
}

export function alexaStreamUrl(siteUrl: string, mount: unknown): string {
  const origin = siteUrl.trim().replace(/\/+$/, '');
  return origin ? `${origin}${normalizeAlexaStreamMount(mount)}` : '';
}

export function alexaStreamOptions(
  stream: StreamSettings | undefined,
): AlexaStreamOption[] {
  return ALEXA_STREAM_MOUNTS.map(mount => ({
    mount,
    ...STREAM_DETAILS[mount],
    enabled: isAlexaStreamMountEnabled(mount, stream),
  }));
}
