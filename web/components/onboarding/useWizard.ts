'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useAdminAuth } from '@/lib/adminAuth';
import { fishAudioIssue, type MusicPluginInfo } from '@/lib/schemas.generated';
import { LLM_ENV_VARS } from '../admin/llm/providerMeta';
import type { SavedSelectionView } from '../admin/music/sourceDraft';
import { musicFromSaved, musicSaveBody, type WizardMusic } from './wizardMusic';
import { answersOf, clearDraft, readDraft, reopenAt, secretsTyped, withAnswers, writeDraft } from './wizardDraft';
import { djBrainSettingsPatch, isBrainRoute, isBrainVoice, isDjBrainUrl, type DjBrainCheckResult } from '@/lib/djBrain';

// Every step reads and writes through the `set` updater rather than its own
// state, so the Review step can show the whole picture without prop-drilling.
export interface WizardData {
  // Where the music comes from (#692): Navidrome directly, or a source served
  // by the SUB/WAVE music router (Jellyfin, Plex, an installed plugin, or the
  // demo library).
  music: WizardMusic;
  navidrome: { url: string; user: string; pass: string };
  // How the music chosen did when it was tested; null when it was not.
  musicTest: { ok: boolean | null; msg?: string; empty?: boolean };

  llm: {
    provider: string;
    model: string;
    apiKey: string;
    baseUrl: string;
    ollamaUrl: string;
  };
  llmTest: { ok: boolean | null; msg?: string };
  // The DJ Brain key's plan includes the studio voice (the brain's answer,
  // read when the LLM step moves on). While true and the LLM is the brain,
  // save wires the voice from the same key and the TTS step shows it as done.
  djBrainVoice: boolean;
  // Whether the key's plan includes that voice, once the brain was asked.
  djBrainPlanVoice: boolean | null;

  tts: {
    defaultEngine: 'piper' | 'kokoro' | 'cloud' | 'chatterbox' | 'pocket-tts' | 'remote' | 'gemini';
    // Advisory only: the web wizard can't start the tts-heavy sidecar, so this
    // records intent (settings.tts.heavyEnabled) and shows the docker commands.
    heavyEnabled: boolean;
    cloud: { enabled: boolean; provider: string; apiKey: string; model: string; voice: string };
  };

  dj: {
    stationName: string;
    locationName: string;
    // Strings because they back text inputs; parsed and range-checked by the
    // controller's settings.update() on save.
    lat: string;
    lng: string;
    // IANA zone. '' = Auto (server zone), matching the admin sentinel.
    timezone: string;
    frequency: 'silent' | 'quiet' | 'moderate' | 'chatty' | 'aggressive';
    // Who is on the mic: one of the station's personas, by id. '' = not
    // chosen (the roster could not be read), which saves nothing.
    personaId: string;
    // That persona's name, for the summary before going on air.
    personaName: string;
  };
  // The location was offered from the browser's time zone once already; a
  // return to the step never offers it again over what was picked since.
  locationGuessed: boolean;
  // Each persona's own voice slot, by persona id, as the station holds it:
  // the Voice step auditions Kokoro in the chosen DJ's voice. Empty when the
  // roster could not be read.
  personaVoices: Record<string, { engine: string; voice: string }>;
  // The DJ's first line, as the model wrote it in the Brain step's test. The
  // Voice step speaks it; '' until a test answered with one.
  djLine: string;

  // Destined for state/secrets.env, keyed by env-var name to match the
  // controller's allow list.
  apiKeys: Record<string, string>;

  // What the station already runs on, as the wizard opened with it. A block
  // still equal to this is left out of the save, so a re-run changes only what
  // was changed in it. Null: nothing chosen yet, or it could not be read.
  saved: {
    navidrome: { url: string; user: string } | null;
    llm: WizardData['llm'] | null;
    tts: WizardData['tts'] | null;
    // The voice is the DJ Brain's, on the same key as the brain.
    brainVoice: boolean;
  };
}

export const DEFAULT_DATA: WizardData = {
  music: { mode: 'navidrome', merge: false, sources: [], label: '', secretKeys: [], saved: null },
  navidrome: { url: '', user: '', pass: '' },
  musicTest: { ok: null },
  llm: {
    provider: 'ollama',
    // Ollama's hosted "cloud" model works with a stock install (no local pull)
    // and matches the terminal wizard's default.
    model: 'glm-5.1:cloud',
    apiKey: '',
    baseUrl: '',
    ollamaUrl: 'http://host.docker.internal:11434',
  },
  llmTest: { ok: null },
  djBrainVoice: false,
  djBrainPlanVoice: null,
  tts: {
    defaultEngine: 'piper',
    heavyEnabled: false,
    cloud: { enabled: false, provider: 'openai', apiKey: '', model: 's2.1-pro', voice: '' },
  },
  dj: {
    stationName: 'SUB/WAVE',
    // Punjab (Chandigarh) — operator's home region; coordinates drive weather.
    locationName: 'Punjab',
    lat: '30.7333',
    lng: '76.7794',
    timezone: '',
    frequency: 'moderate',
    personaId: '',
    personaName: '',
  },
  locationGuessed: false,
  personaVoices: {},
  djLine: '',
  apiKeys: {},
  saved: { navidrome: null, llm: null, tts: null, brainVoice: false },
};

export type StepId = 'navidrome' | 'llm' | 'tts' | 'dj' | 'review';

// The station is named first: it cannot fail, and every later step speaks of
// the station by that name (the Brain step's test line, the Voice audition).
export const STEP_ORDER: StepId[] = ['dj', 'navidrome', 'llm', 'tts', 'review'];
// A station run by SUB/WAVE Cloud (status.hosted): its box agent manages the
// LLM route and the voice engine, so those steps would only offer choices the
// controller then ignores (setup/hosted.ts).
export const HOSTED_STEP_ORDER: StepId[] = ['dj', 'navidrome', 'review'];

export const STEP_LABELS: Record<StepId, string> = {
  dj: 'Station',
  navidrome: 'Music',
  llm: 'Brain',
  tts: 'Voice',
  review: 'On air',
};

// What each stage of the chain is, in a few words, under its name.
export const STEP_HINTS: Record<StepId, string> = {
  dj: 'name and place',
  navidrome: 'your library',
  llm: 'what the DJ thinks with',
  tts: 'what the DJ sounds like',
  review: 'throw the switch',
};

/** A connection test that worked, on a library with nothing in it. */
export const EMPTY_LIBRARY = 'connected, but no music found';

// AbortSignal timeouts reject with TimeoutError; everything else (refused, DNS,
// CORS/TLS) is a bare "Failed to fetch", so name the controller instead.
function fetchErrorMsg(err: unknown): string {
  if (err instanceof DOMException && err.name === 'TimeoutError') {
    return 'timed out — the controller did not respond';
  }
  const m = err instanceof Error ? err.message : '';
  return `could not reach the controller${m ? ` (${m})` : ''}`;
}

// Between two reads of a station that did not answer.
const READ_RETRY_MS = 1500;

// The part of GET /settings the wizard opens on.
interface SettingsAnswer {
  values?: SavedStation;
  // The Ollama server and model in use when no model was ever chosen.
  ollama?: { url?: string; model?: string };
  navidrome?: { url?: string; user?: string; passSet?: boolean };
}

interface SavedStation {
  station?: string;
  timezone?: string;
  activePersonaId?: string;
  weather?: { locationName?: string; lat?: number | string; lng?: number | string };
  llm?: { provider?: string; model?: string; baseUrl?: string; ollamaUrl?: string };
  tts?: {
    defaultEngine?: string;
    heavyEnabled?: boolean;
    cloud?: { enabled?: boolean; provider?: string; model?: string; voice?: string; baseUrl?: string };
  };
  personas?: { id?: string; tts?: { engine?: string; voice?: string } }[];
}

/** The Kokoro voice the DJ with this slot speaks in when the station's voice
 * is Kokoro: the slot's own voice when it follows the station's engine or
 * names Kokoro itself (schemas/persona.ts resolvePersonaVoiceSlot), and
 * otherwise none, which is the engine's default. */
export function kokoroVoiceOf(slot: { engine: string; voice: string } | undefined): string {
  if (!slot || !slot.voice) return '';
  return slot.engine === 'inherit' || slot.engine === 'kokoro' ? slot.voice : '';
}

const WIZARD_ENGINES: readonly WizardData['tts']['defaultEngine'][] = ['piper', 'kokoro', 'cloud', 'chatterbox', 'pocket-tts', 'remote', 'gemini'];

/** The brain a station runs on, as the step's values. Null while it has never
 * chosen a model and setup is not finished: the wizard's own opens then. The
 * key is never read back, so a blank one means the key on file. */
export function savedLlm(answer: SettingsAnswer, fresh: boolean): WizardData['llm'] | null {
  const llm = answer.values?.llm;
  if (!llm?.provider) return null;
  const text = (v: unknown) => (typeof v === 'string' ? v : '');
  // No model chosen: the station runs on the Ollama model of its environment.
  const model = text(llm.model) || (fresh || llm.provider !== 'ollama' ? '' : text(answer.ollama?.model));
  if (!model) return null;
  return {
    provider: llm.provider,
    model,
    apiKey: '',
    baseUrl: text(llm.baseUrl),
    ollamaUrl: text(llm.ollamaUrl) || text(answer.ollama?.url) || DEFAULT_DATA.llm.ollamaUrl,
  };
}

/** The voice a station speaks with, as the step's values. */
export function savedTts(answer: SettingsAnswer): WizardData['tts'] | null {
  const tts = answer.values?.tts;
  const engine = WIZARD_ENGINES.find((e) => e === tts?.defaultEngine);
  if (!tts || !engine) return null;
  const cloud = tts.cloud ?? {};
  const base = DEFAULT_DATA.tts.cloud;
  return {
    defaultEngine: engine,
    heavyEnabled: tts.heavyEnabled === true,
    cloud: {
      enabled: cloud.enabled === true,
      provider: cloud.provider || base.provider,
      apiKey: '',
      // Only Fish Audio's two ids are the wizard's to edit.
      model: cloud.provider === 'fish-audio' && cloud.model ? cloud.model : base.model,
      voice: cloud.provider === 'fish-audio' && cloud.voice ? cloud.voice : base.voice,
    },
  };
}

/** The step's brain is the one the station runs on already, key included. */
export function sameLlm(a: WizardData['llm'], saved: WizardData['llm'] | null): boolean {
  return !!saved && a.provider === saved.provider && a.model === saved.model && a.apiKey === saved.apiKey
    && a.baseUrl === saved.baseUrl && a.ollamaUrl === saved.ollamaUrl;
}

/** The same for the voice. */
export function sameTts(a: WizardData['tts'], saved: WizardData['tts'] | null): boolean {
  if (!saved || a.defaultEngine !== saved.defaultEngine || a.heavyEnabled !== saved.heavyEnabled) return false;
  const [x, y] = [a.cloud, saved.cloud];
  return x.enabled === y.enabled && x.provider === y.provider && x.apiKey === y.apiKey && x.model === y.model && x.voice === y.voice;
}

/** A passed Navidrome test in a line: the server, and how much music is
 * behind it when the server said. */
export function connectedLine(j: { serverType?: string; serverVersion?: string; tracks?: number }): string {
  const server = `${j.serverType || 'Subsonic'} v${j.serverVersion || ''}`.trim();
  if (typeof j.tracks !== 'number') return server;
  return `${server} · ${j.tracks.toLocaleString('en-US')} ${j.tracks === 1 ? 'track' : 'tracks'}`;
}

/** A model's test answer as a line to show and speak: its wrapping quotes
 * off, and nothing at all for an answer too short to be a sentence (a model
 * that said only "OK"). */
export function spokenLine(sample: unknown): string {
  const line = String(sample ?? '').trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
  return line.split(/\s+/).length >= 3 ? line : '';
}

/** What the Voice step speaks: the model's own line, or a plain ident. */
export function auditionLine(djLine: string, stationName: string): string {
  return djLine || `You're listening to ${stationName.trim() || 'SUB/WAVE'}.`;
}

/** Where the wizard opens: the stage named, when this station's wizard has
 * it, with every stage before it open to go back to; the first otherwise. */
export function openingStep(steps: readonly StepId[], startAt: string | null | undefined): number {
  const i = steps.indexOf(startAt as StepId);
  return i > 0 ? i : 0;
}

/** `fresh`: this station is being set up for the first time, so the wizard may
 * offer guesses (the location from the browser's time zone) over defaults.
 * `startAt`: a stage to open on (`/onboarding?rerun=1&step=llm`), for a
 * station whose earlier stages were answered somewhere else: the desktop app
 * asks the name and the music while the station downloads. */
export function useWizard(hosted = false, fresh = false, startAt: string | null = null) {
  const auth = useAdminAuth();
  // The effects below depend on these two, never on `auth` itself: it is a new
  // object on every render, so an effect that stores what it read would run
  // again for ever, writing the saved station over every answer (#2787).
  const { auth: token, adminFetch } = auth;
  const [data, setData] = useState<WizardData>(DEFAULT_DATA);
  // The answers given before a reload of this page (wizardDraft.ts).
  const [at] = useState(() => globalThis.location?.search ?? '');
  const [draft] = useState(() => readDraft(at));
  const [opening] = useState(() => {
    const order = hosted ? HOSTED_STEP_ORDER : STEP_ORDER;
    if (draft) return reopenAt(draft, order);
    const step = openingStep(order, startAt);
    return { step, reached: step };
  });
  const [answered, setAnswered] = useState<StepId[]>(draft?.answered ?? []);
  const [retype, setRetype] = useState<StepId[]>(draft?.retype ?? []);
  const [stepIdx, setStepIdx] = useState(opening.step);
  // The furthest step reached, so the chain lets a finished stage be reopened
  // and never a stage ahead of the one being worked on.
  const [reached, setReached] = useState(opening.reached);
  // The saved station was read (or could not be). WizardShell shows no step
  // before this, so every step opens on the saved values and none can be
  // answered while the read could still land on top of it.
  const [stationRead, setStationRead] = useState(false);
  const [stationError, setStationError] = useState<string | null>(null);
  // Read once: signing in again part-way keeps the answers given so far.
  const stationReadRef = useRef(false);
  // The same for what it plays from: the Music step waits for this.
  const [musicRead, setMusicRead] = useState(false);
  const musicReadRef = useRef(false);

  // A re-run opens on what the station is called and where it is now; before
  // this the wizard opened on its own defaults and a save renamed the station.
  useEffect(() => {
    if (!token || stationReadRef.current) return;
    let live = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      let refused = false;
      let failed = '';
      try {
        const r = await adminFetch('/settings', { signal: AbortSignal.timeout(20000) });
        // A stored password the station no longer takes: the sign-in form is
        // next, and the read runs again after it.
        refused = r.status === 401;
        if (!r.ok) {
          failed = `controller returned HTTP ${r.status}`;
          return;
        }
        // GET /settings answers the stored settings under `values`.
        const answer = (await r.json()) as SettingsAnswer;
        const saved = answer.values ?? {};
        if (!live) return;
        const llm = savedLlm(answer, fresh);
        const tts = savedTts(answer);
        const nv = answer.navidrome;
        const navidrome = nv?.url && nv.user && nv.passSet ? { url: nv.url, user: nv.user } : null;
        const brain = saved.llm ?? {};
        const brainVoice = isBrainRoute(brain) && saved.tts?.defaultEngine === 'cloud' && saved.tts.cloud?.enabled === true
          && isBrainVoice(saved.tts.cloud, brain.baseUrl ?? '');
        const personaVoices: WizardData['personaVoices'] = {};
        for (const p of Array.isArray(saved.personas) ? saved.personas : []) {
          if (typeof p?.id !== 'string' || !p.id) continue;
          personaVoices[p.id] = {
            engine: typeof p.tts?.engine === 'string' ? p.tts.engine : '',
            voice: typeof p.tts?.voice === 'string' ? p.tts.voice : '',
          };
        }
        setData((d) => ({
          ...d,
          personaVoices,
          // What the station runs on now, so going through a re-run to
          // change one thing leaves the others as they are.
          saved: { navidrome, llm, tts, brainVoice },
          ...(navidrome ? { navidrome: { ...navidrome, pass: '' } } : {}),
          ...(llm ? { llm } : {}),
          ...(tts ? { tts } : {}),
          djBrainVoice: brainVoice,
          dj: {
            ...d.dj,
            stationName: typeof saved.station === 'string' && saved.station ? saved.station : d.dj.stationName,
            timezone: typeof saved.timezone === 'string' ? saved.timezone : d.dj.timezone,
            personaId: typeof saved.activePersonaId === 'string' ? saved.activePersonaId : d.dj.personaId,
            ...(saved.weather && saved.weather.lat != null && saved.weather.lng != null
              ? {
                locationName: String(saved.weather.locationName ?? d.dj.locationName),
                lat: String(saved.weather.lat),
                lng: String(saved.weather.lng),
              }
              : {}),
          },
        }));
      } catch (err: unknown) {
        failed = fetchErrorMsg(err);
      } finally {
        if (live && !refused) {
          if (failed && !fresh) {
            // A station already set up is never offered the wizard's defaults,
            // which the save would write over it: ask until it answers.
            setStationError(failed);
            retry = setTimeout(() => void read(), READ_RETRY_MS);
          } else {
            // A new station opens on the defaults when it could not be read.
            stationReadRef.current = true;
            setStationRead(true);
          }
        }
      }
    };
    void read();
    return () => {
      live = false;
      clearTimeout(retry);
    };
  }, [token, adminFetch, fresh]);

  // What the station plays from now, so the music step opens on it and a
  // Navidrome choice on a router station actually switches it back.
  useEffect(() => {
    if (!token || musicReadRef.current) return;
    let live = true;
    (async () => {
      let refused = false;
      try {
        const r = await adminFetch('/settings/music-source', { signal: AbortSignal.timeout(20000) });
        refused = r.status === 401;
        if (!r.ok) return;
        const saved = (await r.json()) as SavedSelectionView & { router?: { plugins: MusicPluginInfo[] } | null };
        if (!live) return;
        setData((d) => ({ ...d, music: musicFromSaved(saved, saved.router?.plugins ?? null) }));
      } catch {
        // The wizard still works; it just cannot tell what the station plays from.
      } finally {
        if (live && !refused) {
          musicReadRef.current = true;
          setMusicRead(true);
        }
      }
    })();
    return () => {
      live = false;
    };
  }, [token, adminFetch]);

  // The answers from before a reload go on top once both reads are in, and no
  // step opens before that.
  const [restored, setRestored] = useState(draft === null);
  const bothRead = stationRead && musicRead;
  if (!restored && draft && bothRead) {
    setRestored(true);
    setData((d) => withAnswers(d, draft.data));
  }
  const ready = stationRead && restored;

  const steps = hosted ? HOSTED_STEP_ORDER : STEP_ORDER;
  const step = steps[stepIdx];
  const next = useCallback(() => {
    if (step) {
      setAnswered((a) => (a.includes(step) ? a : [...a, step]));
      setRetype((r) => r.filter((s) => s !== step));
    }
    setStepIdx(i => {
      const to = Math.min(i + 1, steps.length - 1);
      setReached(r => Math.max(r, to));
      return to;
    });
  }, [steps, step]);
  const back = useCallback(() => setStepIdx(i => Math.max(i - 1, 0)), []);
  const goto = useCallback((id: StepId) => {
    const i = steps.indexOf(id);
    if (i >= 0 && i <= reached) setStepIdx(i);
  }, [steps, reached]);

  const forgotten = useRef(false);
  const forgetDraft = useCallback(() => {
    forgotten.current = true;
    clearDraft();
  }, []);
  useEffect(() => {
    const [on, far] = [steps[stepIdx], steps[reached]];
    if (!ready || forgotten.current || !answered.length || !on || !far) return;
    const again = [...new Set([...retype, ...secretsTyped(data, answered)])];
    writeDraft({ v: 1, at, answered, retype: again, step: on, reached: far, data: answersOf(data, answered) });
  }, [ready, at, data, answered, retype, steps, stepIdx, reached]);
  // Leaving for another page of the app ends the run; a reload never gets here.
  useEffect(() => clearDraft, []);

  const patch = useCallback((p: Partial<WizardData> | ((d: WizardData) => Partial<WizardData>)) => {
    setData(d => {
      const incoming = typeof p === 'function' ? p(d) : p;
      return { ...d, ...incoming };
    });
  }, []);

  // Tests use live form values because wizard data updates only on Next. Never throws: a failure is
  // the answer. A blank password is the one on file, which only the admin route's test falls back to.
  const onFile = data.saved.navidrome;
  const testNavidrome = useCallback(async (creds: WizardData['navidrome']) => {
    // 15s: clears the 5s server-side Subsonic probe; the hop has no default.
    try {
      const r = await auth.adminFetch(!creds.pass && onFile ? '/settings/navidrome/test' : '/onboarding/test-navidrome', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(creds),
        signal: AbortSignal.timeout(15000),
      });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; serverType?: string; serverVersion?: string; tracks?: number; empty?: boolean; error?: string };
      if (j.ok && j.empty) return { ok: false, empty: true, msg: EMPTY_LIBRARY };
      return { ok: !!j.ok, msg: j.ok ? connectedLine(j) : (j.error || `controller returned HTTP ${r.status}`) };
    } catch (err: unknown) {
      return { ok: false, msg: fetchErrorMsg(err) };
    }
  }, [auth, onFile]);

  // The test asks for the DJ's first line on this station; `station` is the
  // name as the Station step has it (the wizard commits a step on Next).
  const testLlm = useCallback(async (values: WizardData['llm']) => {
    // 60s sits above the controller's 45s generateText abort, so a slow model
    // surfaces the server's error rather than a client timeout.
    try {
      const r = await auth.adminFetch('/onboarding/test-llm', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...values, station: data.dj.stationName }),
        signal: AbortSignal.timeout(60000),
      });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; sample?: string; error?: string };
      const line = j.ok ? spokenLine(j.sample) : '';
      const result = { ok: !!j.ok, msg: j.ok ? (line || 'the model answered') : (j.error || `controller returned HTTP ${r.status}`) };
      // An answer with no line clears the last one: it was another model's.
      patch({ llmTest: result, ...(j.ok ? { djLine: line } : {}) });
      return result;
    } catch (err: unknown) {
      const result = { ok: false, msg: fetchErrorMsg(err) };
      patch({ llmTest: result });
      return result;
    }
  }, [auth, patch, data.dj.stationName]);

  // What a DJ Brain key includes. Never throws.
  const checkDjBrain = useCallback(async (baseUrl: string, apiKey: string): Promise<DjBrainCheckResult> => {
    try {
      const r = await auth.adminFetch('/settings/dj-brain/check', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ baseUrl, apiKey }),
        signal: AbortSignal.timeout(15000),
      });
      const j = (await r.json().catch(() => ({}))) as Partial<DjBrainCheckResult>;
      return { ok: !!j.ok, voice: !!j.voice, message: j.message || `controller returned HTTP ${r.status}`, latencyMs: j.latencyMs ?? 0 };
    } catch (err: unknown) {
      return { ok: false, voice: false, message: fetchErrorMsg(err), latencyMs: 0 };
    }
  }, [auth]);

  // Uses data.llm.baseUrl when set; otherwise the controller defaults to the
  // locca host URL.
  const discoverLocca = useCallback(async () => {
    const qs = data.llm.baseUrl ? `?baseUrl=${encodeURIComponent(data.llm.baseUrl)}` : '';
    const r = await auth.adminFetch(`/settings/llm/discover${qs}`);
    const j = (await r.json().catch(() => ({}))) as {
      reachable?: boolean;
      models?: string[];
      error?: string;
    };
    return { reachable: !!j.reachable, models: j.models || [], error: j.error };
  }, [auth, data.llm.baseUrl]);

  const save = useCallback(async () => {
    const apiKeys: Record<string, string> = { ...data.apiKeys };
    if (data.llm.apiKey) {
      const k = LLM_ENV_VARS[data.llm.provider] ?? '';
      if (k) apiKeys[k] = data.llm.apiKey;
    }
    if (data.tts.cloud.enabled && data.tts.cloud.apiKey) {
      const k =
        data.tts.cloud.provider === 'openai' ? 'OPENAI_API_KEY' :
        data.tts.cloud.provider === 'elevenlabs' ? 'ELEVENLABS_API_KEY' :
        data.tts.cloud.provider === 'fish-audio' ? 'FISH_API_KEY' : '';
      if (k) apiKeys[k] = data.tts.cloud.apiKey;
    }
    // Left out when they are what the station runs on already: the wizard shows
    // only part of either, so sending the rest back would reset it.
    const llmKept = sameLlm(data.llm, data.saved.llm);
    const ttsKept = sameTts(data.tts, data.saved.tts);
    // The key may come from the root environment, so fishAudioIssue judges only
    // the fields the wizard must persist. Same helper the controller's save runs.
    const fishIssue = ttsKept ? null : fishAudioIssue(data.tts.cloud);
    if (fishIssue) return { ok: false, error: fishIssue };

    // A DJ Brain key with the studio voice wires the LLM and the voice from
    // one key, the same patch Settings → DJ Brain saves.
    const brainVoice = !llmKept && data.djBrainVoice
      && data.llm.provider === 'openai-compatible'
      && isDjBrainUrl(data.llm.baseUrl);
    const brainTts = brainVoice
      ? djBrainSettingsPatch({
        baseUrl: data.llm.baseUrl,
        token: data.llm.apiKey,
        chatModel: data.llm.model,
        voice: true,
        stationEngine: 'piper',
      }).tts
      : undefined;

    const body = {
      // One music source or the other: a router station sends its selection and
      // leaves any stored Navidrome connection alone for switching back.
      ...musicSaveBody(data.music, data.navidrome, data.saved.navidrome),
      ...(llmKept ? {} : { llm: {
        provider: data.llm.provider,
        model: data.llm.model,
        // Deliberately NO apiKey field: cloud keys go to apiKeys
        // (state/secrets.env), and an empty settings.llm.apiKey means "clear the
        // stored key", not "no key" (applyInlineKey, #657/#1351). Absent =
        // leave it alone.
        baseUrl: data.llm.baseUrl,
        ollamaUrl: data.llm.ollamaUrl,
        // Exception: openai-compatible has no env var, so its key lives inline
        // in settings.llm.apiKey. Sent only when typed this run, absent
        // otherwise (#1351). The hosted DJ Brain preset rides this path.
        ...(data.llm.provider === 'openai-compatible' && data.llm.apiKey
          ? { apiKey: data.llm.apiKey }
          : {}),
      } }),
      ...(ttsKept && !brainTts ? {} : { tts: brainTts ? { ...brainTts, heavyEnabled: data.tts.heavyEnabled } : {
        defaultEngine: data.tts.defaultEngine,
        heavyEnabled: data.tts.heavyEnabled,
        cloud: data.tts.cloud.enabled
          ? {
            enabled: true,
            provider: data.tts.cloud.provider,
            ...(data.tts.cloud.provider === 'fish-audio'
              ? { model: data.tts.cloud.model.trim(), voice: data.tts.cloud.voice.trim() }
              : {}),
          }
          : { enabled: false },
      } }),
      weather: { locationName: data.dj.locationName, lat: data.dj.lat, lng: data.dj.lng },
      station: data.dj.stationName,
      // '' = Auto; sent so a picked city's zone reaches settings.update().
      timezone: data.dj.timezone,
      activePersonaId: data.dj.personaId,
      apiKeys,
    };
    // Hosted: never send the LLM, the voice engine or provider keys. The box
    // agent owns them, and the controller drops them anyway.
    const { llm: _llm, tts: _tts, apiKeys: _keys, ...hostedBody } = body;
    try {
      // Long: a new music source is applied to the router before this answers.
      const r = await auth.adminFetch('/onboarding/save', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(hosted ? hostedBody : body),
        signal: AbortSignal.timeout(120000),
      });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      return { ok: !!j.ok, error: j.error || (r.ok ? undefined : `controller returned HTTP ${r.status}`) };
    } catch (err: unknown) {
      return { ok: false, error: `The save didn't finish: ${fetchErrorMsg(err)}. Try again.` };
    }
  }, [auth, data, hosted]);

  return {
    auth,
    data,
    patch,
    hosted,
    fresh,
    stationRead: ready,
    stationError,
    retype,
    forgetDraft,
    musicRead,
    reached,
    steps,
    step,
    stepIdx,
    next,
    back,
    goto,
    testNavidrome,
    testLlm,
    discoverLocca,
    checkDjBrain,
    save,
  };
}

export type WizardController = ReturnType<typeof useWizard>;
