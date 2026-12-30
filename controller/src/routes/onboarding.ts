// First-run wizard endpoints. The test endpoints are non-mutating one-off
// probes; /onboarding/save is the only mutation path.

import express from 'express';
import { generateText, createGateway } from 'ai';
import { createOllama } from 'ai-sdk-ollama';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createOpenAI } from '@ai-sdk/openai';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createDeepSeek } from '@ai-sdk/deepseek';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';

import { requireAdmin } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import {
  cloudBrainSchema,
  cloudCheckoutSchema,
  cloudCodeRequestSchema,
  cloudCodeVerifySchema,
  fishAudioIssue,
  llmProbeSchema,
  navidromeProbeSchema,
  normalizeNavidromeCredentials,
  type LlmProbeInput,
} from '../schemas/onboarding.js';
import { DEFAULT_LOCCA_BASE_URL, OPENROUTER_APP_HEADERS, noThinkFetch } from '../llm/provider.js';
import { openaiCompatibleGateway } from '../schemas/providers.js';
import * as settings from '../settings.js';
import * as jingles from '../broadcast/jingles.js';
import { queue } from '../broadcast/queue.js';
import { refreshAutoPlaylist } from '../broadcast/scheduler.js';
import { loadSetupConfig, saveSetupConfig } from '../setup/config.js';
import { readSelection } from '../setup/music-source.js';
import { applyNavidromeConnection, applySelection, prepareSelection } from '../setup/music-source-save.js';
import { saveSecrets, SECRET_ENV_KEYS, secretValueIssue } from '../setup/secrets.js';
import { getSetupStatus } from '../setup/firstRun.js';
import { armAfterSetup } from '../setup/first-analysis.js';
import { unreachableLlmHint } from '../setup/llm-reach-policy.js';
import { stripManagedSecrets, stripManagedSettings } from '../setup/hosted.js';
import { libraryWith, pingWith } from '../music/subsonic.js';
import * as cloud from '../setup/cloud-account.js';

export const router = express.Router();

// Mirrors scripts/generate-jingles.sh so both paths render the same idents.
const DEFAULT_JINGLES = [
  "You're listening to Subwave. Personal frequency from the homelab.",
  'Subwave radio. The signal continues.',
  'This is Subwave. Late night sounds for the connected few.',
  "You're tuned to Subwave. Single stream, one frequency.",
  'Subwave — broadcasting on whatever wavelength reaches you.',
];

// Deliberately public (not admin-gated) so the landing page can read it; it only
// exposes whether the station is configured yet.
router.get('/onboarding/status', async (req, res) => {
  try {
    res.json(await getSetupStatus());
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/onboarding/test-navidrome', requireAdmin, validateBody(navidromeProbeSchema), async (req, res) => {
  const { url, user, pass } = req.body as { url: string; user: string; pass: string };
  const ping = await pingWith({ url, user, pass, client: 'sub-wave-wizard' });
  if (!ping.ok) return res.json(ping);
  res.json({ ...ping, ...(await libraryWith({ url, user, pass, client: 'sub-wave-wizard' })) });
});

// Constructs a one-off model and asks for a single token; never touches live
// llm settings. With a `station` name (the web wizard sends it) the ask is the
// DJ's first line on that station, which the wizard shows and has the voice
// step speak; the pass/fail meaning is the same either way.
router.post('/onboarding/test-llm', requireAdmin, validateBody(llmProbeSchema), async (req, res) => {
  // The schema owns "provider and model required" and "openai-compatible needs a
  // baseUrl"; the wizard runs the same rule to hold the button shut.
  const { provider, model, apiKey, baseUrl, ollamaUrl, station } = req.body as LlmProbeInput;
  const keyIssue = apiKey ? secretValueIssue(apiKey) : null;
  if (keyIssue) return res.json({ ok: false, error: keyIssue });

  // The server a self-hosted provider is called at, to explain a connection
  // that fails (setup/llm-reach-policy.ts); empty for a cloud API.
  let target = '';
  let targetName = 'the server';
  try {
    let m: any;
    switch (provider) {
      case 'anthropic':
        m = createAnthropic(apiKey ? { apiKey } : {})(model);
        break;
      case 'openai':
        m = createOpenAI(apiKey ? { apiKey } : {})(model);
        break;
      case 'openai-compatible':
        // noThinkFetch so a thinking model returns visible content, not reasoning.
        m = createOpenAI({ baseURL: baseUrl, apiKey: apiKey || 'unused', fetch: noThinkFetch }).chat(model);
        target = baseUrl;
        break;
      case 'locca':
        // openai-compatible llama.cpp; base URL defaults to the host locca server.
        m = createOpenAI({
          baseURL: baseUrl || DEFAULT_LOCCA_BASE_URL,
          apiKey: apiKey || 'unused',
          fetch: noThinkFetch,
        }).chat(model);
        target = baseUrl || DEFAULT_LOCCA_BASE_URL;
        targetName = 'locca';
        break;
      case 'google':
        m = createGoogleGenerativeAI(apiKey ? { apiKey } : {})(model);
        break;
      case 'deepseek':
        m = createDeepSeek(apiKey ? { apiKey } : {})(model);
        break;
      case 'openrouter':
        m = createOpenRouter({ headers: OPENROUTER_APP_HEADERS, ...(apiKey ? { apiKey } : {}) })(model);
        break;
      case 'gateway':
        // Vercel AI Gateway; with no apiKey the SDK resolves env / OIDC
        // credentials, as the registry's client does.
        m = createGateway(apiKey ? { apiKey } : {})(model);
        break;
      case 'ollama':
      default: {
        // A fixed-endpoint OpenAI-compatible gateway from the catalogue; model
        // ids are provider/model (openai/gpt-4o-mini). Any other id is Ollama.
        const gw = openaiCompatibleGateway(provider);
        if (gw) {
          m = createOpenAI({ baseURL: gw.openaiCompatible.baseUrl, apiKey: apiKey || 'unused' }).chat(model);
          break;
        }
        const url = ollamaUrl || 'http://localhost:11434';
        m = createOllama({ baseURL: url })(model);
        target = url;
        targetName = 'Ollama';
        break;
      }
    }

    const out = await generateText({
      model: m,
      prompt: station
        ? `You are the DJ on a radio station called "${station}". Welcome listeners in one short sentence of at most 20 words, naming the station. Reply with only that sentence, no quotes.`
        : 'Reply with the single word OK.',
      // OpenAI's Responses API rejects max_output_tokens below 16.
      maxOutputTokens: station ? 120 : 32,
      // A test must always answer: an unbounded call hangs the wizard (#682).
      // maxRetries 0 so the first real error surfaces instead of silent backoff.
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(45_000),
    });
    res.json({ ok: true, sample: (out.text || '').trim().replace(/\s+/g, ' ').slice(0, station ? 240 : 60) });
  } catch (err: any) {
    const hint = target ? unreachableLlmHint(err, target, targetName) : null;
    res.json({ ok: false, error: hint || err.message || 'LLM call failed' });
  }
});

// The wizard's SUB/WAVE account relay (setup/cloud-account.ts): sign in by
// emailed code, then read the account's DJ Brain key or start a subscription.
// Always 200 with `{ ok }`: a refusal is an answer the step shows in words,
// and `status` carries the control plane's own (401 = sign in again). Nothing
// is stored; the key is saved only by /onboarding/save.
router.post('/onboarding/cloud/request', requireAdmin, validateBody(cloudCodeRequestSchema), async (req, res) => {
  res.json(await cloud.requestCode(req.body.email));
});

router.post('/onboarding/cloud/verify', requireAdmin, validateBody(cloudCodeVerifySchema), async (req, res) => {
  res.json(await cloud.verifyCode(req.body.email, req.body.code));
});

router.post('/onboarding/cloud/brain', requireAdmin, validateBody(cloudBrainSchema), async (req, res) => {
  res.json(await cloud.brainOf(req.body.session));
});

router.post('/onboarding/cloud/checkout', requireAdmin, validateBody(cloudCheckoutSchema), async (req, res) => {
  res.json(await cloud.brainCheckout(req.body.session, req.body.tier, req.body.interval));
});

// The non-blank fields of a normalised credentials block. saveSetupConfig
// spreads its patch over the stored block, so a blank that reached it would
// overwrite a saved value rather than leave it alone.
function providedNavidromeFields(nv: { url: string; user: string; pass: string }) {
  const out: { url?: string; user?: string; pass?: string } = {};
  if (nv.url) out.url = nv.url;
  if (nv.user) out.user = nv.user;
  if (nv.pass) out.pass = nv.pass;
  return out;
}

// Every block is optional; the wizard sends only what it collected. navidrome
// goes to state/setup-config.json, apiKeys to state/secrets.env, the rest through
// settings.update(). Only the navidrome block affects needsSetup().
router.post('/onboarding/save', requireAdmin, async (req, res) => {
  const b = req.body || {};
  try {
    // Must run before ANY wizard store is mutated: setup credentials are written
    // before the settings patch, so a late Fish rejection would leave onboarding
    // hidden on the next reload.
    const fishIssue = fishAudioIssue(b.tts?.cloud);
    if (fishIssue) throw new Error(fishIssue);

    // Wizard-managed overlay only; never mutates the live env. Unlike the probe,
    // save does not require the fields (skipping Navidrome is supported). A blank
    // field is "not provided", never "clear": the web wizard sends an empty block
    // when the step is skipped, and a re-run must not wipe stored credentials.
    const before = await loadSetupConfig();
    const prevSelection = readSelection(before);
    const pendingNavidrome = b.navidrome && typeof b.navidrome === 'object'
      ? providedNavidromeFields(normalizeNavidromeCredentials(b.navidrome))
      : undefined;

    // A music-source choice (#692) is validated against the router's plugin
    // manifests up front for the same reason, with any Navidrome login this
    // request carries laid over the stored one (the default source needs it).
    const music = b.music && typeof b.music === 'object' ? await prepareSelection(b.music, prevSelection, pendingNavidrome) : null;
    if (music && !music.ok) throw new Error(music.error);

    if (pendingNavidrome && Object.keys(pendingNavidrome).length) {
      await saveSetupConfig({ navidrome: pendingNavidrome });
      // Live wherever the station plays them: direct mode applies now, the
      // router's navidrome source is rebuilt from them, and a station on other
      // sources keeps them on file for the direct escape hatch and the failover.
      // A music choice below applies its own connection.
      if (music?.ok !== true) await applyNavidromeConnection(pendingNavidrome);
    }

    if (music?.ok) {
      const applied = await applySelection(music.selection, prevSelection, music.status?.plugins ?? []);
      if (applied.routerError) throw new Error(applied.routerError);
    }

    // What hosted mode dropped from this save (setup/hosted.ts), so the reply
    // can say so, as POST /settings does.
    const managed: string[] = [];

    // state/secrets.env (0600), also set on process.env for immediate use.
    if (b.apiKeys && typeof b.apiKeys === 'object') {
      const patch: Record<string, string> = {};
      for (const k of SECRET_ENV_KEYS) {
        if (typeof b.apiKeys[k] === 'string') patch[k] = b.apiKeys[k];
      }
      const { patch: allowed, dropped } = stripManagedSecrets(patch);
      managed.push(...dropped.map(k => `apiKeys.${k}`));
      if (Object.keys(allowed).length) await saveSecrets(allowed);
    }

    const settingsPatch: any = {};
    if (b.llm && typeof b.llm === 'object') settingsPatch.llm = b.llm;
    if (b.tts && typeof b.tts === 'object') settingsPatch.tts = b.tts;
    if (typeof b.djPrompt === 'string') settingsPatch.djPrompt = b.djPrompt;
    if (Array.isArray(b.personas)) settingsPatch.personas = b.personas;
    if (b.weather && typeof b.weather === 'object') settingsPatch.weather = b.weather;
    if (typeof b.station === 'string') settingsPatch.station = b.station;
    if (typeof b.timezone === 'string') settingsPatch.timezone = b.timezone;
    // Who is on the mic: one of the station's personas, by id. An empty id is
    // "not chosen" (the wizard could not read the roster), never a clear, and
    // an id the roster no longer holds is dropped here: settings.update()
    // would refuse it after the music source was already written.
    if (typeof b.activePersonaId === 'string' && b.activePersonaId) {
      const roster = ((settings.get() as any)?.personas ?? []) as { id?: string }[];
      if (roster.some(p => p?.id === b.activePersonaId)) settingsPatch.activePersonaId = b.activePersonaId;
    }
    // A hosted station's LLM route and voice engine belong to its box agent.
    const { patch: allowedPatch, dropped } = stripManagedSettings(settingsPatch, {
      defaultEngine: (settings.get() as any)?.tts?.defaultEngine,
    });
    managed.push(...dropped);
    if (Object.keys(allowedPatch).length) await settings.update(allowedPatch);

    // Mark setup complete so the wizard exits even if Navidrome was skipped.
    await saveSetupConfig({ setupCompletedAt: new Date().toISOString() });

    // The boot-time refresh ran before creds existed, and the next retry is the
    // 60-minute cron, so kick it here or the stream stays dark. Fire-and-forget.
    refreshAutoPlaylist().catch(err =>
      queue.log('error', `Post-onboarding playlist refresh failed: ${err.message}`),
    );

    const status = await getSetupStatus();
    // The first finished setup of a new station arms the library's first
    // analysis, whole-file loudness included, and tries it now
    // (setup/first-analysis.ts). Setup is saved by now, so a failure here only
    // logs.
    await armAfterSetup({ completedBefore: before.setupCompletedAt, needsSetup: status.needsSetup, hosted: status.hosted })
      .catch((err: any) => queue.log('error', `The first library analysis could not be armed: ${err.message}`));

    res.json({ ok: true, status, ...(managed.length ? { managed } : {}) });
  } catch (err: any) {
    res.status(400).json({ ok: false, error: err.message || 'save failed' });
  }
});

// Synchronous: returns once every default jingle is rendered, or on the first
// failure. The wizard polls /jingles for progress.
router.post('/onboarding/generate-jingles', requireAdmin, async (req, res) => {
  try {
    const existing = await jingles.list();
    const existingTexts = new Set(existing.map((j: any) => j.text));
    const created: any[] = [];
    for (const text of DEFAULT_JINGLES) {
      if (existingTexts.has(text)) continue;
      const j = await jingles.create(text);
      queue.log('scheduler', `[wizard] jingle rendered: "${text.slice(0, 60)}…"`);
      created.push(j);
    }
    res.json({ ok: true, created: created.length, total: (await jingles.list()).length });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err.message || 'jingle render failed' });
  }
});
