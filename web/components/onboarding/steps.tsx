'use client';

import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { useController } from 'react-hook-form';
import { useZodForm, fieldAria } from '@/lib/form';
import { TextField, SelectField, SwitchField } from '@/lib/form-fields';
import {
  Field,
  FieldLabel,
  FieldError,
} from '@/components/ui/field';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  llmProbeSchema,
  navidromeProbeSchema,
  TTS_ENGINES,
  TTS_CLOUD_PROVIDERS,
  SETTINGS_STATION_NAME_MAX,
} from '@/lib/schemas.generated';
import type { WizardController, WizardData } from './useWizard';
import { ProviderPicker } from '../admin/llm/ProviderPicker';
import { useSettingsQuery } from '../admin/settings/queries';
import { ModelCombobox } from '../admin/llm/ModelCombobox';
import { PROVIDER_IDS } from '../admin/llm/providerMeta';
import { useModelDiscovery } from '@/hooks/useModelDiscovery';
import { LocationPicker } from '../LocationPicker';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { V3Alert } from '@/components/ui/alert';
import { SourceFields } from '../admin/music/SourceFields';
import { CRATES, DIRECT_NAVIDROME, blankSource, missingFields, sourceOptions, type DraftSource, type SourceChoice } from '../admin/music/sourceDraft';
import { SourcePicker } from '../admin/music/SourcePicker';
import { llmNext, nextStillApplies } from './llmGate';
import type { MusicPluginInfo, RouterTestResult } from '@/lib/schemas.generated';
import { CRATES_CREDITS_URL } from '@/lib/repo';
import {
  DJ_BRAIN_BASE_URL,
  DJ_BRAIN_CHAT_MODEL,
  DJ_BRAIN_SIGNUP_URL,
  isDjBrainUrl,
} from '@/lib/djBrain';

// Presentation primitives kept local to the wizard, so a screen most operators
// see once doesn't drag in the full admin UI library.

// Shared by the bare-span composite-control labels below; none of them is a
// single labelable input, so none uses FieldLabel/htmlFor.
const WIZARD_LABEL_CLASS =
  'font-mono text-[11px] font-bold tracking-[0.18em] text-ink uppercase';

function StepHeader({ title, blurb }: { title: string; blurb: string }) {
  return (
    <div className="mb-5">
      <h2 className="font-display text-xl font-bold text-ink">{title}</h2>
      <p className="mt-1 text-sm text-muted">{blurb}</p>
    </div>
  );
}

function TestPill({ result }: { result: { ok: boolean | null; msg?: string } }) {
  if (result.ok === null) return null;
  return (
    <div
      role="status"
      className={
        'mt-2 inline-block border px-2 py-0.5 font-mono text-xs ' +
        (result.ok
          ? 'border-ink bg-accent-soft text-ink'
          : 'border-destructive text-destructive')
      }
    >
      {result.ok ? '✓ ' : '✗ '}
      {result.msg || (result.ok ? 'connection ok' : 'connection failed')}
    </div>
  );
}

function NextButton({ disabled, label = 'Next →' }: { disabled: boolean; label?: string }) {
  return (
    <div className="mt-2 flex justify-end">
      <Button type="submit" variant="solid" disabled={disabled}>
        {label}
      </Button>
    </div>
  );
}

// Skipping Navidrome mid-wizard is a supported path (only the PROBE needs all
// three fields), so this step's schema carries no format rules and Next stays
// enabled. The stricter shared navidromeProbeSchema gates only the Test button.
const navidromeStepSchema = z.object({
  url: z.string(),
  user: z.string(),
  pass: z.string(),
});

// Step 1 is "where is your music?" (#692): the same source cards as Admin →
// Music source. Navidrome is the direct connection (the form below); the rest
// are served by the SUB/WAVE music router. The starter crate needs no setup, so
// a newcomer without a server is never stuck here.
export function NavidromeStep({ w }: { w: WizardController }) {
  const [plugins, setPlugins] = useState<MusicPluginInfo[] | null>(null);
  const [routerError, setRouterError] = useState<string | null>(null);
  // Follows the wizard's music mode, which opens on what the station plays
  // from once that loads, until the operator picks a card.
  const [chosen, setChosen] = useState<SourceChoice | null>(null);
  const choice: SourceChoice = chosen ?? (w.data.music.mode === 'router' ? w.data.music.sources[0]?.plugin || DIRECT_NAVIDROME : DIRECT_NAVIDROME);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const r = await w.auth.adminFetch('/settings/music-source', { signal: AbortSignal.timeout(20000) });
        const j = (await r.json().catch(() => ({}))) as { router?: { plugins: MusicPluginInfo[] } | null; routerError?: string | null };
        if (!live) return;
        if (j.router) setPlugins(j.router.plugins);
        else setRouterError(j.routerError || `controller returned HTTP ${r.status}`);
      } catch (err: unknown) {
        if (live) setRouterError(err instanceof Error ? err.message : 'could not reach the controller');
      }
    })();
    return () => { live = false; };
  }, [w.auth]);

  const loading = !plugins && !routerError;
  const options = sourceOptions(plugins, routerError).map((o) => (loading && o.id !== DIRECT_NAVIDROME ? { ...o, disabled: 'checking the music router…' } : o));
  const plugin = plugins?.find((p) => p.name === choice);

  return (
    <div>
      <StepHeader
        title="Where is your music?"
        blurb="Pick the library the AI DJ plays from. No server ready? Start with the starter crate and connect yours later in Admin → Music source."
      />
      <div className="mb-6">
        <SourcePicker options={options} value={choice} onChange={setChosen} narrow />
      </div>
      {choice === DIRECT_NAVIDROME ? (
        <NavidromeForm w={w} />
      ) : plugin ? (
        <RouterSourceForm key={plugin.name} w={w} plugin={plugin} />
      ) : routerError ? (
        <V3Alert tone="error" title="music router unreachable">
          {routerError}. Start it with <code>docker compose up -d router</code> and come back, or connect Navidrome instead.
        </V3Alert>
      ) : (
        <p className="text-sm text-muted">Loading sources…</p>
      )}
    </div>
  );
}

function LicensingNote() {
  return (
    <V3Alert title="Music licensing">
      Owning these files covers your own private listening, not{' '}
      <em>public</em> broadcast. If anyone but you can hear the stream,
      you&apos;re publicly performing copyrighted works and need the
      relevant licences (PRS&nbsp;+&nbsp;PPL in the UK,
      ASCAP/BMI&nbsp;+&nbsp;SoundExchange in the US) — or broadcast only
      content you&apos;re cleared to use (your own, Creative Commons,
      royalty-free, public domain). You are the broadcaster and are
      responsible for clearing these rights. Not legal advice.
    </V3Alert>
  );
}

function CrateLicensingNote() {
  return (
    <V3Alert title="Music licensing">
      Every track in a crate is published by its artist under a Creative
      Commons licence that allows it to be broadcast. Most ask for credit:
      the DJ names the artist, and each crate lists its tracks and their
      licences in the{' '}
      <a className="underline" href={CRATES_CREDITS_URL} target="_blank" rel="noreferrer">crate&apos;s credits</a>.
      You are the broadcaster, so read them before a public station plays
      these tracks. Not legal advice.
    </V3Alert>
  );
}

function RouterSourceForm({ w, plugin }: { w: WizardController; plugin: MusicPluginInfo }) {
  const saved = w.data.music.sources[0];
  const [source, setSource] = useState<DraftSource>(() => (saved?.plugin === plugin.name ? saved : blankSource(plugin)));
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<{ ok: boolean | null; msg?: string }>({ ok: null });
  const missing = missingFields(source, plugin);
  const demo = plugin.name === 'mock';
  // The starter crate has settings (which crate, a mirror), but none a newcomer
  // needs: the defaults play, and Admin → Music source shows the fields.
  const crate = plugin.name === CRATES;

  const onTest = async () => {
    setTesting(true);
    setTest({ ok: null });
    try {
      const r = await w.auth.adminFetch('/settings/music-source/test', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ plugin: source.plugin, config: source.config }),
        signal: AbortSignal.timeout(30000),
      });
      const j = (await r.json().catch(() => ({}))) as RouterTestResult;
      setTest(j.ok
        ? { ok: true, msg: j.stats ? `${j.stats.songs.toLocaleString()} songs, ${j.stats.albums.toLocaleString()} albums` : 'connected' }
        : { ok: false, msg: j.error || j.state });
    } catch (err: unknown) {
      setTest({ ok: false, msg: err instanceof Error ? err.message : 'test failed' });
    } finally {
      setTesting(false);
    }
  };

  const onNext = (ev: React.FormEvent) => {
    ev.preventDefault();
    if (missing.length) return;
    w.patch({ music: { ...w.data.music, mode: 'router', sources: [source], label: demo ? 'Demo library' : plugin.label } });
    w.next();
  };

  return (
    <form onSubmit={onNext} noValidate>
      <div className="grid gap-4">
        {demo ? (
          <p className="text-sm leading-relaxed text-muted">
            The demo library is generated tones, not music: enough to hear the DJ, the jingles and the mixer working.
            Connect your real library any time from Admin → Music source.
          </p>
        ) : crate ? (
          <p className="text-sm leading-relaxed text-muted">
            The starter crate is Creative Commons music picked for SUB/WAVE: real tracks, with nothing to install.
            Each one is downloaded the first time it plays, then kept on this machine.
            Connect your own library any time from Admin → Music source.
          </p>
        ) : (
          <SourceFields
            plugin={plugin}
            source={source}
            idPrefix="wizard-src"
            onChange={(config) => {
              setSource({ ...source, config });
              setTest({ ok: null });
            }}
          />
        )}
        {!demo && (
          <div>
            <Button type="button" variant="solid" onClick={onTest} disabled={testing || missing.length > 0}>
              {testing ? 'Testing…' : 'Test connection'}
            </Button>
            <TestPill result={test} />
          </div>
        )}
        {crate ? <CrateLicensingNote /> : !demo && <LicensingNote />}
        <NextButton disabled={missing.length > 0} />
      </div>
    </form>
  );
}

function NavidromeForm({ w }: { w: WizardController }) {
  const [busy, setBusy] = useState(false);
  const form = useZodForm(navidromeStepSchema, { ...w.data.navidrome });
  const values = form.watch();
  const navParsed = navidromeProbeSchema.safeParse(values);
  // Track what was actually tested and hide the pill once the live values drift
  // from it, or a stale "connection ok" survives an edit until the next Next.
  const testedRef = useRef<string | null>(null);
  const stale = testedRef.current !== JSON.stringify(values);

  const onTest = async () => {
    if (!navParsed.success) return;
    setBusy(true);
    testedRef.current = JSON.stringify(values);
    try {
      await w.testNavidrome(navParsed.data);
    } finally {
      setBusy(false);
    }
  };

  const onNext = form.handleSubmit(vals => {
    // patch() merges with the existing data; the callback returns only the keys
    // to overwrite, never the whole object.
    w.patch({
      navidrome: vals,
      music: { ...w.data.music, mode: 'navidrome', label: '' },
      // Commit clears the pill only when the committed values differ from what
      // was last tested.
      ...(testedRef.current !== JSON.stringify(vals) ? { navidromeTest: { ok: null } } : {}),
    });
    w.next();
  });

  return (
    <form onSubmit={onNext} noValidate>
      <div className="grid gap-3">
        <TextField
          control={form.control}
          name="url"
          label="Navidrome URL"
          placeholder="http://host.docker.internal:4533"
          description="e.g. http://host.docker.internal:4533"
        />
        <TextField
          control={form.control}
          name="user"
          label="Username"
          autoComplete="username"
          description="tip: a dedicated Navidrome user that can only access the libraries you want on air keeps audiobooks and seasonal collections off the stream"
        />
        <TextField
          control={form.control}
          name="pass"
          label="Password"
          type="password"
          autoComplete="current-password"
        />
        <div>
          <Button
            type="button"
            variant="solid"
            onClick={onTest}
            disabled={busy || !navParsed.success}
          >
            {busy ? 'Testing…' : 'Test connection'}
          </Button>
          <TestPill result={stale ? { ok: null } : w.data.navidromeTest} />
        </div>
        <LicensingNote />
        <NextButton disabled={!form.formState.isValid} />
      </div>
    </form>
  );
}

// Wrap llmProbeSchema in a Zod object so RHF can bind fields; superRefine preserves the probe validation.
const llmStepSchema = z.object({
  provider: z.string(),
  model: z.string(),
  apiKey: z.string(),
  baseUrl: z.string(),
  ollamaUrl: z.string(),
}).superRefine((val, ctx) => {
  const r = llmProbeSchema.safeParse(val);
  if (!r.success) {
    for (const issue of r.error.issues) {
      ctx.addIssue({ code: 'custom', message: issue.message, path: issue.path });
    }
  }
});

// The hosted DJ Brain is a preset over the openai-compatible provider, not a
// provider of its own (lib/djBrain.ts): one click fills base URL + model, and
// moving on asks the brain whether the key's plan includes the studio voice,
// which the save then wires from the same key.

export function LlmStep({ w }: { w: WizardController }) {
  const [busy, setBusy] = useState(false);
  const [brainCheck, setBrainCheck] = useState<{ ok: boolean; msg: string } | null>(null);
  // The values whose test failed on Next: the step held once to say so, and
  // Next with the same values goes on (the model can be fixed in Settings).
  const [heldFor, setHeldFor] = useState<string | null>(null);
  const form = useZodForm(llmStepSchema, {
    provider: w.data.llm.provider,
    model: w.data.llm.model,
    apiKey: w.data.llm.apiKey,
    baseUrl: w.data.llm.baseUrl,
    ollamaUrl: w.data.llm.ollamaUrl,
  });
  const control = form.control;

  const provider = String(form.watch('provider') ?? '');
  const baseUrl = String(form.watch('baseUrl') ?? '');
  const ollamaUrl = String(form.watch('ollamaUrl') ?? '');
  const isOllama = provider === 'ollama';
  const isLocca = provider === 'locca';
  const isCustom = provider === 'openai-compatible';
  const isDjBrain = isCustom && isDjBrainUrl(baseUrl);

  const providerField = useController({ control, name: 'provider' });
  const useDjBrain = () => {
    form.setValue('provider', 'openai-compatible', { shouldValidate: true });
    form.setValue('baseUrl', DJ_BRAIN_BASE_URL, { shouldValidate: true });
    form.setValue('model', DJ_BRAIN_CHAT_MODEL, { shouldValidate: true });
    form.setValue('ollamaUrl', '', { shouldValidate: true });
  };
  const modelField = useController({ control, name: 'model' });
  const modelAria = fieldAria('llm-model', modelField.fieldState.error);

  // Same staleness tracking as NavidromeStep.
  const testedRef = useRef<string | null>(null);
  const liveValues = form.watch();
  const liveKey = JSON.stringify(liveValues);
  const stale = testedRef.current !== liveKey;
  // Next holds on these values once (llmGate.ts).
  const held = heldFor === liveKey;

  // Next awaits a check (the LLM test, or the DJ Brain check) that can take
  // up to 45 s, while Back and the fields stay live: it acts on the answer only
  // if the step is still here, on the same values (llmGate.ts nextStillApplies).
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const stillApplies = (startedOn: string) =>
    nextStillApplies(mountedRef.current, startedOn, JSON.stringify(form.getValues()));

  const onTest = async () => {
    setBusy(true);
    testedRef.current = liveKey;
    try {
      await w.testLlm(form.getValues() as unknown as WizardData['llm']);
    } finally {
      setBusy(false);
    }
  };

  // Enabled for the keyless-discoverable providers; cloud providers need their
  // key saved on the box first, so they fall back to free-typing the model id.
  // Never for the brain: it serves one fixed model id, and its key-gated list
  // would only read as "Discovery failed" before the key is saved.
  const discoveryEnabled =
    isOllama || isLocca ||
    (isCustom && !!baseUrl.trim() && !isDjBrain) ||
    provider === 'openrouter';
  const discovery = useModelDiscovery({
    provider,
    baseUrl,
    ollamaUrl,
    enabled: discoveryEnabled,
    adminFetch: w.auth.adminFetch,
  });

  // The server's provider list, as Settings renders it; the client's copy of
  // the catalogue stands in until it arrives, or if the read fails.
  const settingsQuery = useSettingsQuery<{ llm?: { providers?: string[] } }>({
    adminFetch: w.auth.adminFetch,
    enabled: true,
  });
  const serverProviders = settingsQuery.data?.llm?.providers;

  const onNext = form.handleSubmit(async vals => {
    const v = vals as unknown as WizardData['llm'];
    const startedOn = JSON.stringify(form.getValues());
    let djBrainVoice = false;
    if (v.provider === 'openai-compatible' && isDjBrainUrl(v.baseUrl)) {
      // The brain can't work without a key it accepts, so a refusal stays here.
      setBusy(true);
      const c = await w.checkDjBrain(v.baseUrl, v.apiKey);
      setBusy(false);
      if (!stillApplies(startedOn)) return;
      setBrainCheck({ ok: c.ok, msg: c.message });
      if (!c.ok) return;
      djBrainVoice = c.voice;
    } else {
      // Untested values are tested here; a failure holds the step once
      // (llmGate.ts).
      const key = liveKey;
      let ok = testedRef.current === key ? w.data.llmTest.ok : null;
      if (llmNext(key, testedRef.current, ok, heldFor).kind === 'test') {
        setBusy(true);
        testedRef.current = key;
        try {
          ok = (await w.testLlm(v)).ok;
        } finally {
          setBusy(false);
        }
        // Back or an edit during the test: the answer is about values this
        // step no longer shows, so Next neither holds nor goes on.
        if (!stillApplies(startedOn)) return;
      }
      if (llmNext(key, testedRef.current, ok, heldFor).kind === 'hold') {
        setHeldFor(key);
        return;
      }
    }
    w.patch({
      llm: v,
      djBrainVoice,
      ...(testedRef.current !== liveKey ? { llmTest: { ok: null } } : {}),
    });
    w.next();
  });

  return (
    <form onSubmit={onNext} noValidate>
      <StepHeader
        title="Pick a language model"
        blurb="The DJ talks between tracks. Ollama running on the host is the homelab default — no API key needed."
      />
      <div className="grid gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3 border border-ink bg-accent-soft p-3">
          <div className="grid gap-0.5">
            <span className={WIZARD_LABEL_CLASS}>No model to run?</span>
            <span className="text-sm text-ink">
              SUB/WAVE DJ Brain is a hosted brain for this station, with the studio voice on Brain Studio. One key, from $6/month.{' '}
              <a href={DJ_BRAIN_SIGNUP_URL} target="_blank" rel="noreferrer" className="underline">Get a key</a>
              {isDjBrain ? ', then paste it below.' : '.'}
            </span>
          </div>
          <Button type="button" variant={isDjBrain ? 'solid' : 'outline'} onClick={useDjBrain} disabled={isDjBrain}>
            {isDjBrain ? '✓ Using DJ Brain' : 'Use DJ Brain'}
          </Button>
        </div>
        {/* ProviderPicker labels its radiogroup. A wrapping label would hijack clicks. */}
        <div className="flex flex-col gap-1">
          <span className={WIZARD_LABEL_CLASS}>Provider</span>
          <ProviderPicker
            value={providerField.field.value}
            providerIds={serverProviders ?? PROVIDER_IDS}
            label="LLM provider"
            keyAware={false}
            onChange={providerField.field.onChange}
          />
        </div>
        {isOllama && (
          <TextField
            control={control}
            name="ollamaUrl"
            label="Ollama URL"
            description="Reachable from the controller container"
          />
        )}
        {isCustom && (
          <TextField
            control={control}
            name="baseUrl"
            label="Base URL"
            description={isDjBrain ? 'The hosted DJ Brain proxy' : 'e.g. http://localhost:8080/v1 (llama.cpp / vLLM / LM Studio)'}
          />
        )}
        {isLocca && (
          <TextField
            control={control}
            name="baseUrl"
            label="Base URL"
            placeholder="http://host.docker.internal:8080/v1"
            description="Blank → http://host.docker.internal:8080/v1 (the locca server on the host)"
          />
        )}
        {!isOllama && !isLocca && (
          <TextField
            control={control}
            name="apiKey"
            label="API key"
            type="password"
            autoComplete="off"
            description={isDjBrain
              ? 'Your DJ Brain key from my.getsubwave.com/brain. On Brain Studio it wires the studio voice too. Stored in settings.json'
              : isCustom
                ? 'Optional for most self-hosted servers — stored in settings.json'
                : 'Stored in state/secrets.env (mode 0600), not in settings.json'}
          />
        )}
        <div className="flex flex-col gap-1">
          <span className={WIZARD_LABEL_CLASS}>Model</span>
          <div className="flex items-stretch gap-2">
            {discovery.models.length > 0 ? (
              <ModelCombobox
                models={discovery.models}
                value={modelField.field.value}
                onChange={modelField.field.onChange}
                placeholder="Select a model"
              />
            ) : (
              <Input
                {...modelAria.controlProps}
                aria-label="Model"
                value={modelField.field.value}
                onChange={e => modelField.field.onChange(e.target.value)}
                onBlur={modelField.field.onBlur}
                ref={modelField.field.ref}
                placeholder={isOllama ? 'glm-5.1:cloud' : (isCustom || isLocca) ? 'model filename or id' : 'e.g. claude-sonnet-4 · gpt-4o-mini'}
                className="max-w-[360px] flex-1"
              />
            )}
            {discovery.loading
              ? <span className="self-center text-xs whitespace-nowrap text-muted">discovering…</span>
              : discoveryEnabled && (
                <button
                  type="button"
                  onClick={discovery.refresh}
                  title="Refresh model list"
                  className="border border-ink px-2.5 text-sm text-ink hover:bg-ink hover:text-bg"
                >↻</button>
              )
            }
          </div>
          <span className="text-xs text-muted">
            {discovery.models.length > 0
              ? `${discovery.models.length} model${discovery.models.length !== 1 ? 's' : ''} discovered — pick one or filter.`
              : discoveryEnabled
                ? (discovery.error
                    ? `Discovery failed: ${discovery.error}. Type a model ID manually.`
                    : discovery.loading
                      ? 'Discovering models…'
                      : 'No models found yet — set the URL above, or type a model ID.')
                : 'Type the model ID. Discovery runs here once the API key is saved.'}
          </span>
          <FieldError {...modelAria.errorProps} errors={modelField.fieldState.error ? [modelField.fieldState.error] : undefined} />
        </div>
        <div>
          <Button variant="solid" type="button" onClick={onTest} disabled={busy || !form.formState.isValid}>
            {busy ? 'Asking…' : 'Send a test prompt'}
          </Button>
          <TestPill result={stale ? { ok: null } : w.data.llmTest} />
        </div>
        {isDjBrain && brainCheck && !brainCheck.ok && (
          <p role="alert" className="text-sm text-destructive">{brainCheck.msg}</p>
        )}
        {held && !w.data.llmTest.ok && (
          <p role="alert" className="text-sm text-destructive">
            The station couldn&apos;t get an answer from this model, so the DJ would stay quiet. Fix it above, or continue and set it later in Settings.
          </p>
        )}
        <NextButton
          disabled={busy || !form.formState.isValid}
          label={busy ? 'Testing…' : held ? 'Continue anyway →' : 'Next →'}
        />
      </div>
    </form>
  );
}

const ttsStepSchema = z.object({
  defaultEngine: z.enum(TTS_ENGINES),
  heavyEnabled: z.boolean(),
  cloud: z.object({
    enabled: z.boolean(),
    provider: z.enum(TTS_CLOUD_PROVIDERS),
    apiKey: z.string(),
    model: z.string(),
    voice: z.string(),
  }),
});

const TTS_ENGINE_OPTIONS = [
  { value: 'piper', label: 'Piper (fast, local)' },
  { value: 'kokoro', label: 'Kokoro (natural, local)' },
  { value: 'cloud', label: 'Cloud (OpenAI / ElevenLabs / Fish Audio)' },
  { value: 'chatterbox', label: 'Chatterbox (voice cloning, sidecar)' },
  { value: 'pocket-tts', label: 'PocketTTS (multilingual, sidecar)' },
  { value: 'remote', label: 'Remote (your own server)' },
];

// Only the three cloud providers the wizard collects credentials for.
// TTS_CLOUD_PROVIDERS also lists 'openai-compatible', which has no base-URL
// field here.
const TTS_CLOUD_PROVIDER_OPTIONS = [
  { value: 'openai', label: 'OpenAI' },
  { value: 'elevenlabs', label: 'ElevenLabs' },
  { value: 'fish-audio', label: 'Fish Audio' },
];

export function TtsStep({ w }: { w: WizardController }) {
  // WizardData's cloud.provider is a plain `string` (it also holds
  // 'openai-compatible'), so cast the seed once rather than widen the schema.
  const form = useZodForm(ttsStepSchema, { ...w.data.tts } as z.input<typeof ttsStepSchema>);
  const engine = form.watch('defaultEngine');
  const heavyEnabled = form.watch('heavyEnabled');
  const cloudEnabled = form.watch('cloud.enabled');
  const heavyPicked = engine === 'chatterbox' || engine === 'pocket-tts';

  // Side-effecting onChange (clears the credential, pre-fills Fish Audio
  // defaults), so a raw useController rather than SelectField.
  const cloudProviderField = useController({ control: form.control, name: 'cloud.provider' });
  const cloudProviderAria = fieldAria('tts-cloud-provider', cloudProviderField.fieldState.error);

  const onNext = form.handleSubmit(vals => {
    w.patch(d => ({ tts: { ...d.tts, ...vals } }));
    w.next();
  });

  const brainLlm = w.data.llm.provider === 'openai-compatible' && isDjBrainUrl(w.data.llm.baseUrl);
  if (brainLlm && w.data.djBrainVoice) {
    return (
      <div>
        <StepHeader
          title="Voice: the DJ Brain studio voice"
          blurb="Your Brain Studio key includes the studio voice, so the DJ will speak with it. Nothing to set up here."
        />
        <div className="grid gap-3">
          <p className="text-sm text-muted">
            When the month&apos;s studio hours are spent, the DJ drops to a plainer voice until
            the month resets, unless you turn on extra voice hours at my.getsubwave.com/brain.
            Fine-tune it later under Admin → Settings → TTS voice.
          </p>
          <div className="mt-2 flex flex-wrap justify-end gap-2">
            <Button variant="outline" type="button" onClick={() => w.patch({ djBrainVoice: false })}>
              Use a different voice instead
            </Button>
            <Button variant="solid" type="button" onClick={w.next}>Next →</Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={onNext} noValidate>
      <StepHeader
        title="Choose a voice engine"
        blurb="Piper is the default — fast, local, decent. Kokoro is slower but more natural. Cloud routes through OpenAI, ElevenLabs, or Fish Audio."
      />
      <div className="grid gap-3">
        {brainLlm && (
          <V3Alert title="Your DJ Brain plan is brain only">
            The DJ speaks with this station&apos;s own voice. Pick one below; Piper works out of
            the box. Brain Studio adds the studio voice from the same key.
          </V3Alert>
        )}
        <SelectField
          control={form.control}
          name="defaultEngine"
          label="Default engine"
          options={TTS_ENGINE_OPTIONS}
        />
        <SwitchField
          control={form.control}
          name="heavyEnabled"
          label="Enable Chatterbox + PocketTTS (tts-heavy sidecar, ~5–6 GB)"
        />
        {heavyEnabled && (
          <V3Alert title="Heavy TTS enabled">
            The sidecar isn&apos;t started by default. On the machine running
            this stack, either:
            <ul className="mt-2 ml-5 list-disc space-y-1">
              <li>
                Add <code>COMPOSE_PROFILES=tts-heavy</code> to your <code>.env</code>, then run{' '}
                <code>docker compose up -d</code> — this enables it permanently.
              </li>
              <li>
                Or run <code>docker compose --profile tts-heavy up -d</code> for a one-off start.
              </li>
            </ul>
          </V3Alert>
        )}
        {heavyPicked && !heavyEnabled && (
          <V3Alert tone="error" title="Heads up">
            {engine === 'chatterbox' ? 'Chatterbox' : 'PocketTTS'} runs in the
            optional <code>tts-heavy</code> sidecar but you haven&apos;t enabled
            it above — this persona will silently fall back to Piper until the
            sidecar is started.
          </V3Alert>
        )}
        <SwitchField
          control={form.control}
          name="cloud.enabled"
          label="Enable cloud TTS as a fallback"
        />
        {cloudEnabled && (
          <>
            <Field data-invalid={cloudProviderAria.invalid || undefined}>
              <FieldLabel {...cloudProviderAria.labelProps}>Cloud TTS provider</FieldLabel>
              <Select
                value={cloudProviderField.field.value}
                onValueChange={(provider) => {
                  cloudProviderField.field.onChange(provider);
                  // Credentials are provider-specific: never carry a typed key
                  // across a selector change.
                  form.setValue('cloud.apiKey', '', { shouldValidate: true, shouldDirty: true });
                  if (provider === 'fish-audio') {
                    form.setValue('cloud.model', 's2.1-pro', { shouldValidate: true, shouldDirty: true });
                    form.setValue('cloud.voice', '', { shouldValidate: true, shouldDirty: true });
                  }
                }}
              >
                <SelectTrigger
                  {...cloudProviderAria.controlProps}
                  onBlur={cloudProviderField.field.onBlur}
                  ref={cloudProviderField.field.ref}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {TTS_CLOUD_PROVIDER_OPTIONS.map(o => (
                      <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <FieldError {...cloudProviderAria.errorProps} errors={cloudProviderField.fieldState.error ? [cloudProviderField.fieldState.error] : undefined} />
            </Field>
            <TextField
              control={form.control}
              name="cloud.apiKey"
              label="API key"
              type="password"
              autoComplete="off"
            />
            {form.watch('cloud.provider') === 'fish-audio' && (
              <>
                <TextField
                  control={form.control}
                  name="cloud.model"
                  label="Fish model id"
                  placeholder="s2.1-pro"
                  maxLength={100}
                />
                <TextField
                  control={form.control}
                  name="cloud.voice"
                  label="Fish voice reference id"
                  placeholder="Paste an account, public, or custom reference_id"
                  maxLength={100}
                />
                <p className="text-xs text-muted">
                  Account voice discovery is available after setup in Admin → Settings → TTS.
                </p>
              </>
            )}
          </>
        )}
        <NextButton disabled={!form.formState.isValid} />
      </div>
    </form>
  );
}

const djStepSchema = z.object({
  stationName: z.string().max(
    SETTINGS_STATION_NAME_MAX,
    `station name must be ${SETTINGS_STATION_NAME_MAX} chars or fewer`,
  ),
  locationName: z.string(),
  lat: z.string(),
  lng: z.string(),
  timezone: z.string(),
});

export function DjStep({ w }: { w: WizardController }) {
  const form = useZodForm(djStepSchema, {
    stationName: w.data.dj.stationName,
    locationName: w.data.dj.locationName,
    lat: w.data.dj.lat,
    lng: w.data.dj.lng,
    timezone: w.data.dj.timezone,
  });
  const locationName = form.watch('locationName');
  const lat = form.watch('lat');
  const lng = form.watch('lng');
  const timezone = form.watch('timezone');

  const onNext = form.handleSubmit(vals => {
    // `frequency` isn't part of this step's schema, so merge rather than
    // replace.
    w.patch(d => ({ dj: { ...d.dj, ...vals } }));
    w.next();
  });

  return (
    <form onSubmit={onNext} noValidate>
      <StepHeader
        title="DJ persona"
        blurb="The DJ's voice on air. Name your station and set your location for weather. Personality tuning lives in /admin/settings — keep this step short."
      />
      <div className="grid gap-3">
        <TextField control={form.control} name="stationName" label="Station name" />
        {/* This picker has three fields and no single labelable control. */}
        <div className="flex flex-col gap-1">
          <span className={WIZARD_LABEL_CLASS}>Location</span>
          <LocationPicker
            variant="onboarding"
            value={{ locationName, lat, lng }}
            onChange={next => {
              form.setValue('locationName', next.locationName, { shouldValidate: true, shouldDirty: true });
              form.setValue('lat', next.lat, { shouldValidate: true, shouldDirty: true });
              form.setValue('lng', next.lng, { shouldValidate: true, shouldDirty: true });
            }}
            onPick={r => {
              if (r.timezone) form.setValue('timezone', r.timezone, { shouldValidate: true, shouldDirty: true });
            }}
          />
          <span className="text-xs text-muted">
            Search a city — coordinates and timezone fill in automatically. Used for weather +
            “broadcasting from…” prompts.
          </span>
          {timezone ? (
            <span className="text-xs text-muted">
              Timezone: {timezone} (from your location)
            </span>
          ) : null}
        </div>
        <NextButton disabled={!form.formState.isValid} />
      </div>
    </form>
  );
}

// REVIEW + SAVE. No fields of its own, so nothing to bind to react-hook-form.
export function ReviewStep({
  w,
  onDone,
}: {
  w: WizardController;
  onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const onSave = async () => {
    setBusy(true);
    setErr(null);
    const r = await w.save();
    if (r.ok) {
      onDone();
    } else {
      setErr(r.error || 'save failed');
      setBusy(false);
    }
  };
  const rows: Array<[string, string]> = [
    w.data.music.mode === 'router'
      ? ['Music', w.data.music.label || w.data.music.sources[0]?.plugin || '—']
      : ['Navidrome', w.data.navidrome.url ? `${w.data.navidrome.user} @ ${w.data.navidrome.url}` : '— skipped —'],
    ...(w.hosted
      ? [['DJ & voice', 'Managed by SUB/WAVE Cloud'] as [string, string]]
      : [
        ['LLM', `${w.data.llm.provider} · ${w.data.llm.model}`] as [string, string],
        ['TTS', w.data.djBrainVoice && isDjBrainUrl(w.data.llm.baseUrl)
          ? 'DJ Brain studio voice'
          : w.data.tts.defaultEngine + (w.data.tts.cloud.enabled ? ` (+ ${w.data.tts.cloud.provider})` : '')] as [string, string],
      ]),
    ['Station', `${w.data.dj.stationName} — ${w.data.dj.locationName}`],
  ];
  return (
    <div>
      <StepHeader
        title="All set?"
        blurb={w.hosted
          ? 'Review and save. You can change all of this later in the admin panel.'
          : 'Review and save. Settings land in state/settings.json + state/setup-config.json; API keys land in state/secrets.env (mode 0600).'}
      />
      <dl className="grid grid-cols-[120px_1fr] gap-x-4 gap-y-2 text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd className="text-ink">{v}</dd>
          </div>
        ))}
      </dl>
      {/* The onboarding endpoint returns no fieldErrors to map onto inputs. */}
      {err && <p role="alert" className="mt-3 text-sm text-destructive">{err}</p>}
      <Button variant="solid" size="lg" className="mt-5" onClick={onSave} disabled={busy}>
        {busy ? 'Saving…' : 'Save and finish'}
      </Button>
    </div>
  );
}
