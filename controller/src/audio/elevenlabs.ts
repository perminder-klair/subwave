// Shared ElevenLabs key resolution for the sfx and bed generator clients, so
// neither depends on the other and the two can't drift on how the key is found.

import * as settings from '../settings.js';
import { fetchWithTimeout } from '../util/fetch-timeout.js';

// Same resolution as llm/speech.js: a key in Settings counts only when the
// cloud TTS provider is ElevenLabs, else the ELEVENLABS_API_KEY env var.
export function elevenLabsKey(): string {
  const c = settings.get().tts?.cloud || {};
  const settingsKey = c.provider === 'elevenlabs' ? c.apiKey : '';
  return settingsKey || process.env.ELEVENLABS_API_KEY || '';
}

export function isConfigured(): boolean {
  return !!elevenLabsKey();
}

// One generation request to the ElevenLabs REST API, answered with the audio
// bytes. The deadline covers the download too, so a stalled reply fails the
// operator's Generate with a reason instead of leaving it spinning.
export async function postForAudio(
  url: string,
  { key, body, timeoutMs, label }: { key: string; body: unknown; timeoutMs: number; label: string },
): Promise<Buffer> {
  try {
    const res = await fetchWithTimeout(url, {
      method: 'POST',
      headers: { 'xi-api-key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      timeoutMs,
      bodyDeadline: true,
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`${label} failed (${res.status}): ${detail.slice(0, 200)}`);
    }
    return Buffer.from(await res.arrayBuffer());
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`${label} did not finish within ${Math.round(timeoutMs / 1000)}s`);
    }
    throw err;
  }
}
