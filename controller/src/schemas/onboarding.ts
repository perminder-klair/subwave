// Shared onboarding schemas — the two PROBE bodies and the rules the save
// handler hand-rolls because settings.update() does not own them. Run at the
// route boundary, inside /onboarding/save, and by web/components/onboarding.
//
// Deliberately NOT here: the settings pass-through. Most of /onboarding/save
// forwards partial patches to settings.update(), and z.object would strip
// whatever the wizard learns to send next.
import { z } from 'zod';

// Persisted connection reads drop malformed fields so setup stays recoverable.
export const savedNavidromeCredentialsSchema = z.object({
  url: z.string().catch(''),
  user: z.string().catch(''),
  pass: z.string().catch(''),
}).catch({ url: '', user: '', pass: '' });

/**
 * One normalisation for Navidrome credentials: trim, and strip trailing slashes
 * off the url (`${url}/rest/ping` against a stored `…:4533/` double-slashes and
 * some proxies 404 it). The PROBE requires all three fields; save must not —
 * skipping Navidrome is a supported way through the wizard.
 */
export function normalizeNavidromeCredentials(raw: unknown): {
  url: string;
  user: string;
  pass: string;
} {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    url: String(r.url ?? '').trim().replace(/\/+$/, ''),
    user: String(r.user ?? '').trim(),
    pass: String(r.pass ?? ''),
  };
}

// POST /onboarding/test-navidrome — the probe needs something to probe.
export const navidromeProbeSchema = z
  .unknown()
  .transform(normalizeNavidromeCredentials)
  .refine(
    (c) => Boolean(c.url && c.user && c.pass),
    'url, user, and pass are required',
  );

// The station name the wizard's LLM test may carry, as it goes into the test
// prompt: one line, no quotes, bounded.
export const LLM_PROBE_STATION_MAX = 80;
export function probeStationName(raw: unknown): string {
  return String(raw ?? '').replace(/["\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, LLM_PROBE_STATION_MAX);
}

// POST /onboarding/test-llm. The openai-compatible rule lives here rather than
// in the probe so it also holds the wizard's button shut. `station` is
// optional: with it the test asks for the DJ's first line on that station
// instead of the single word OK, so the wizard can show (and speak) it.
export const llmProbeSchema = z
  .unknown()
  .transform((raw) => {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    return {
      provider: String(r.provider ?? '').trim(),
      model: String(r.model ?? '').trim(),
      apiKey: String(r.apiKey ?? '').trim(),
      baseUrl: String(r.baseUrl ?? '').trim(),
      ollamaUrl: String(r.ollamaUrl ?? '').trim(),
      station: probeStationName(r.station),
    };
  })
  .refine((c) => Boolean(c.provider && c.model), 'provider and model are required')
  .refine(
    (c) => c.provider !== 'openai-compatible' || Boolean(c.baseUrl),
    'baseUrl is required for openai-compatible',
  );
export type LlmProbeInput = z.output<typeof llmProbeSchema>;

/** The longest model id and voice reference Fish Audio's client sends: shorter
 *  than MODEL_ID_MAX, so every save path and the client read this one. */
export const FISH_AUDIO_ID_MAX = 100;

/**
 * Fish Audio's provider-specific save rule: a message, or null when fine. Not a
 * schema, because the tts patch belongs to settings.update() — this inspects one
 * nested block without owning the object around it. Keep it the ONE copy.
 */
export function fishAudioIssue(cloud: unknown): string | null {
  const c = (cloud && typeof cloud === 'object' ? cloud : {}) as Record<string, unknown>;
  if (c.enabled !== true || c.provider !== 'fish-audio') return null;
  const bad = (v: unknown) => {
    const s = String(v ?? '').trim();
    return !s || s.length > FISH_AUDIO_ID_MAX || /[\r\n]/.test(s);
  };
  if (bad(c.model)) return `Fish Audio model id must be 1-${FISH_AUDIO_ID_MAX} characters with no line breaks`;
  if (bad(c.voice)) return `Fish Audio voice reference id must be 1-${FISH_AUDIO_ID_MAX} characters with no line breaks`;
  return null;
}

// The wizard's SUB/WAVE account relay (setup/cloud-account.ts). The session is
// the control plane's own token, passed through: bounded and one line, since
// it goes into an Authorization header.
const cloudSessionSchema = z.string().trim().min(8).max(256).regex(/^[\x21-\x7e]+$/, 'session is malformed');
const cloudEmailSchema = z.string().trim().toLowerCase().min(3).max(254).regex(/^\S+@\S+\.\S+$/, 'a valid email is required');

export const cloudCodeRequestSchema = z.object({ email: cloudEmailSchema });
export const cloudCodeVerifySchema = z.object({
  email: cloudEmailSchema,
  code: z.string().trim().regex(/^\d{6}$/, 'the code is 6 digits'),
});
export const cloudBrainSchema = z.object({ session: cloudSessionSchema });
export const cloudCheckoutSchema = z.object({
  session: cloudSessionSchema,
  tier: z.enum(['brain', 'brain-voice']),
  interval: z.enum(['month', 'year']),
});
