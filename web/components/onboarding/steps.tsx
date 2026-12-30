'use client';

import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { useController } from 'react-hook-form';
import { useZodForm, fieldAria } from '@/lib/form';
import { TextField, SwitchField } from '@/lib/form-fields';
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
  TTS_ENGINES,
  TTS_CLOUD_PROVIDERS,
  SETTINGS_STATION_NAME_MAX,
} from '@/lib/schemas.generated';
import { DEFAULT_DATA, EMPTY_LIBRARY, STEP_LABELS, auditionLine, kokoroVoiceOf, sameLlm, sameTts, type StepId, type WizardController, type WizardData } from './useWizard';
import { fetchPreviewSample } from '../admin/tts/previewApi';
import { cn } from '@/lib/cn';
import { ChoiceCards } from './ChoiceCards';
import { CloudSignIn } from './CloudSignIn';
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
import { ADVANCED, DIRECT_NAVIDROME, blankSource, missingFields, sentConfig, sourceOptions, storedSource, type DraftSource, type SourceChoice } from '../admin/music/sourceDraft';
import { readingText, testSource } from '../admin/music/testSource';
import { SourcePicker } from '../admin/music/SourcePicker';
import { gateNext, nextStillApplies } from './nextGate';
import { countedEmpty, hasMusic, hasOwnCard, musicUnchanged, noMusic, type WizardMusic } from './wizardMusic';
import { useTestGate, type Probe } from './useTestGate';
import { currentZone, zoneCity } from './zoneGuess';
import type { MusicPluginInfo } from '@/lib/schemas.generated';
import {
  DJ_BRAIN_BASE_URL,
  DJ_BRAIN_CHAT_MODEL,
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

// The DJ's line, set as the thing it is: words about to go on air.
function OnTheMic({ line, note }: { line: string; note?: string }) {
  return (
    <figure className="border-l-2 border-vermilion bg-accent-soft px-4 py-3">
      <figcaption className="font-mono text-[10px] font-bold tracking-[0.18em] text-vermilion uppercase">On the mic</figcaption>
      <blockquote className="mt-1 font-display text-lg leading-snug text-ink">“{line}”</blockquote>
      {note && <p className="mt-1.5 text-xs text-muted">{note}</p>}
    </figure>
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

// Skipping Navidrome mid-wizard is a supported path (only the test needs all
// three fields), so this step's schema carries no format rules and Next stays
// enabled.
const navidromeStepSchema = z.object({
  url: z.string(),
  user: z.string(),
  pass: z.string(),
});

// Step 1 is "where is your music?" (#692): the same source cards as Admin →
// Music source. Navidrome (the form below) is the station's own Navidrome,
// played through the SUB/WAVE music router by default; the rest are other
// router sources. The demo library needs no setup, so a newcomer without a
// server is never stuck here.
export function NavidromeStep({ w }: { w: WizardController }) {
  const { adminFetch } = w.auth;
  const [plugins, setPlugins] = useState<MusicPluginInfo[] | null>(null);
  const [routerError, setRouterError] = useState<string | null>(null);
  // Follows the wizard's music mode, which opens on what the station plays
  // from, until the operator picks a card.
  const [chosen, setChosen] = useState<SourceChoice | null>(null);
  const music = w.data.music;
  // With the router down no source has a form to show, so what plays now is
  // offered to keep then too: the step is never a dead end.
  const onAirNow = hasOwnCard(music.saved) || (routerError && music.saved?.mode === 'router') ? music.saved : null;
  const choice: SourceChoice = chosen
    ?? (music.mode !== 'router' ? DIRECT_NAVIDROME
      : onAirNow && music.sources === onAirNow.sources ? ADVANCED
        : music.sources[0]?.plugin || DIRECT_NAVIDROME);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const r = await adminFetch('/settings/music-source', { signal: AbortSignal.timeout(20000) });
        const j = (await r.json().catch(() => ({}))) as { router?: { plugins: MusicPluginInfo[] } | null; routerError?: string | null };
        if (!live) return;
        if (j.router) setPlugins(j.router.plugins);
        else setRouterError(j.routerError || `controller returned HTTP ${r.status}`);
      } catch (err: unknown) {
        if (live) setRouterError(err instanceof Error ? err.message : 'could not reach the controller');
      }
    })();
    return () => { live = false; };
  }, [adminFetch]);

  const loading = !plugins && !routerError;
  const options = sourceOptions(plugins, routerError).map((o) => (loading && o.id !== DIRECT_NAVIDROME ? { ...o, disabled: 'checking the music router…' } : o));
  const plugin = plugins?.find((p) => p.name === choice);
  if (onAirNow) options.unshift({ id: ADVANCED, label: 'As it plays now', blurb: `${onAirNow.label}. Set up in Admin → Music source.` });

  // A form opened before this is known would be filled in over it.
  if (!w.musicRead) return <p role="status" className="text-sm text-muted">Loading sources…</p>;

  const keepOnAir = (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!onAirNow) return;
    w.patch({ music: { ...music, mode: 'router', merge: onAirNow.merge, sources: onAirNow.sources, label: onAirNow.label, secretKeys: [] }, musicTest: { ok: null } });
    w.next();
  };

  return (
    <div>
      <StepHeader
        title="Where is your music?"
        blurb={`Pick the library ${w.data.dj.stationName.trim() || 'the station'} plays from. No server ready? Start with the demo library to hear it straight away, and connect yours later in Admin → Music source.`}
      />
      <div className="mb-6">
        <SourcePicker options={options} value={choice} onChange={setChosen} narrow />
      </div>
      {choice === ADVANCED ? (
        <form onSubmit={keepOnAir} noValidate>
          <p className="text-sm text-muted">Nothing changes. Pick another source above to play from that one alone.</p>
          <NextButton disabled={false} />
        </form>
      ) : choice === DIRECT_NAVIDROME ? (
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

// Why Next held once on the music's test.
function HeldNote({ empty }: { empty?: boolean }) {
  return (
    <p role="alert" className="text-sm text-destructive">
      {empty
        ? 'This login finds no music, so the station would have nothing to play. If the server is still scanning, or no library is shared with this user, sort that out and test again. Or continue: the station starts playing once there is music.'
        : 'The station couldn\'t connect to this library, so it would have nothing to play. Fix it above, or continue and connect it later in Admin → Music source.'}
    </p>
  );
}

function RouterSourceForm({ w, plugin }: { w: WizardController; plugin: MusicPluginInfo }) {
  const { music } = w.data;
  const [source, setSource] = useState<DraftSource>(() =>
    music.sources.find((s) => s.plugin === plugin.name)
    ?? (music.saved ? storedSource(music.saved, plugin.name) : undefined)
    ?? blankSource(plugin));
  const [reading, setReading] = useState<{ count: number | null } | null>(null);
  const gate = useTestGate(JSON.stringify(source.config));
  const missing = missingFields(source, plugin);
  const demo = plugin.name === 'mock';

  const probe: Probe = async (applies) => {
    try {
      const r = await testSource(w.auth.adminFetch, source, plugin, (count) => setReading({ count }), applies);
      if (r.ok && countedEmpty(r.stats)) return { ok: false, empty: true, msg: EMPTY_LIBRARY };
      return r.ok
        ? { ok: true, msg: r.stats ? `${r.stats.songs.toLocaleString()} songs, ${r.stats.albums.toLocaleString()} albums` : 'connected' }
        : { ok: false, msg: r.error || r.state };
    } finally {
      setReading(null);
    }
  };

  // Text goes on trimmed, as the test sends it.
  const chosen: WizardMusic = {
    ...music, mode: 'router', merge: false, sources: [{ ...source, config: sentConfig(source, plugin) }], label: demo ? 'Demo library' : plugin.label,
    secretKeys: plugin.config.filter((f) => f.type === 'secret').map((f) => f.key),
  };
  // The save refuses a new source that does not answer, so going on with one
  // would only fail on the last step. The one on air is not sent again.
  const strict = !musicUnchanged(chosen, w.data.navidrome, w.data.saved.navidrome);

  const onNext = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (missing.length || gate.busy) return;
    const answer = demo ? { ok: null } : await gate.next(probe, strict);
    if (!answer) return;
    w.patch({ music: chosen, musicTest: answer });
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
        ) : (
          <SourceFields
            plugin={plugin}
            source={source}
            idPrefix="wizard-src"
            onChange={(config) => setSource({ ...source, config })}
          />
        )}
        {!demo && (
          <div>
            <Button type="button" variant="solid" onClick={() => void gate.run(probe)} disabled={gate.busy || missing.length > 0}>
              {gate.busy ? 'Testing…' : 'Test connection'}
            </Button>
            <TestPill result={gate.answer ?? { ok: null }} />
            {gate.busy && reading && <p role="status" className="mt-2 text-sm text-muted">{readingText(reading.count)} Nothing is wrong.</p>}
          </div>
        )}
        {!demo && <LicensingNote />}
        {gate.held && <HeldNote empty={gate.answer?.empty} />}
        {strict && gate.answer?.ok === false && !gate.answer.empty && (
          <p role="alert" className="text-sm text-destructive">
            The station only plays from a library that answers. Fix it above, or pick another source to go on and connect this one later in Admin → Music source.
          </p>
        )}
        <NextButton
          disabled={gate.busy || missing.length > 0}
          label={gate.busy ? 'Testing…' : gate.held ? 'Continue anyway →' : 'Next →'}
        />
      </div>
    </form>
  );
}

function NavidromeForm({ w }: { w: WizardController }) {
  const { music, saved } = w.data;
  const form = useZodForm(navidromeStepSchema, { ...w.data.navidrome });
  const values = form.watch();
  const gate = useTestGate(JSON.stringify(values));
  // The Navidrome card: the station's own Navidrome, behind the router by
  // default (musicSaveBody picks the default unless the station was direct).
  const direct: WizardMusic = { ...music, mode: 'navidrome', merge: false, sources: [], label: '', secretKeys: [] };
  const complete = hasMusic(direct, values, saved.navidrome);

  const onNext = form.handleSubmit(async (vals) => {
    if (gate.busy) return;
    // Nothing filled in is a choice: music comes later. A login already on file
    // is tested too, because one that failed can have been saved.
    const blank = !(vals.url.trim() || vals.user.trim() || vals.pass);
    const answer = blank
      ? { ok: null }
      : await gate.next(async () => (complete ? w.testNavidrome(vals) : { ok: false, msg: 'Navidrome needs its URL, username and password' }));
    if (!answer) return;
    w.patch({ navidrome: vals, music: direct, musicTest: answer });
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
          description={w.data.saved.navidrome ? 'blank keeps the password on file' : undefined}
        />
        <div>
          <Button
            type="button"
            variant="solid"
            onClick={() => void gate.run(() => w.testNavidrome(values))}
            disabled={gate.busy || !complete}
          >
            {gate.busy ? 'Testing…' : 'Test connection'}
          </Button>
          <TestPill result={gate.answer ?? { ok: null }} />
        </div>
        <LicensingNote />
        {gate.held && <HeldNote empty={gate.answer?.empty} />}
        <NextButton
          disabled={gate.busy || !form.formState.isValid}
          label={gate.busy ? 'Testing…' : gate.held ? 'Continue anyway →' : 'Next →'}
        />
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
  const pickDjBrain = () => {
    form.setValue('provider', 'openai-compatible', { shouldValidate: true });
    form.setValue('baseUrl', DJ_BRAIN_BASE_URL, { shouldValidate: true });
    form.setValue('model', DJ_BRAIN_CHAT_MODEL, { shouldValidate: true });
    form.setValue('ollamaUrl', '', { shouldValidate: true });
  };
  // Back from the brain to a model of one's own: the wizard's opening values,
  // and never the brain key carried into another provider's key field.
  const pickOwnModel = () => {
    form.setValue('provider', DEFAULT_DATA.llm.provider, { shouldValidate: true });
    form.setValue('baseUrl', DEFAULT_DATA.llm.baseUrl, { shouldValidate: true });
    form.setValue('model', DEFAULT_DATA.llm.model, { shouldValidate: true });
    form.setValue('ollamaUrl', DEFAULT_DATA.llm.ollamaUrl, { shouldValidate: true });
    form.setValue('apiKey', '', { shouldValidate: true });
    setBrainCheck(null);
  };
  const station = w.data.dj.stationName.trim() || 'the station';
  const modelField = useController({ control, name: 'model' });
  const modelAria = fieldAria('llm-model', modelField.fieldState.error);

  // Same staleness tracking as NavidromeStep.
  const testedRef = useRef<string | null>(null);
  const liveValues = form.watch();
  const liveKey = JSON.stringify(liveValues);
  const stale = testedRef.current !== liveKey;
  // Next holds on these values once (nextGate.ts).
  const held = heldFor === liveKey;

  // Next awaits a check (the LLM test, or the DJ Brain check) that can take
  // up to 45 s, while Back and the fields stay live: it acts on the answer only
  // if the step is still here, on the same values (nextGate.ts nextStillApplies).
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
    // The brain the station runs on already, its key on file: nothing to
    // check, and a test here would run without that key.
    if (sameLlm(v, w.data.saved.llm)) {
      w.patch(d => ({ llm: v, djBrainVoice: d.saved.brainVoice && sameTts(d.tts, d.saved.tts), djBrainPlanVoice: null }));
      w.next();
      return;
    }
    const startedOn = JSON.stringify(form.getValues());
    let djBrainVoice = false;
    let djBrainPlanVoice: boolean | null = null;
    if (v.provider === 'openai-compatible' && isDjBrainUrl(v.baseUrl)) {
      // The brain can't work without a key it accepts, so a refusal stays here.
      setBusy(true);
      const c = await w.checkDjBrain(v.baseUrl, v.apiKey);
      setBusy(false);
      if (!stillApplies(startedOn)) return;
      setBrainCheck({ ok: c.ok, msg: c.message });
      if (!c.ok) return;
      djBrainVoice = c.voice;
      djBrainPlanVoice = c.voice;
    } else {
      // Untested values are tested here; a failure holds the step once
      // (nextGate.ts).
      const key = liveKey;
      let ok = testedRef.current === key ? w.data.llmTest.ok : null;
      if (gateNext(key, testedRef.current, ok, heldFor).kind === 'test') {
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
      if (gateNext(key, testedRef.current, ok, heldFor).kind === 'hold') {
        setHeldFor(key);
        return;
      }
    }
    w.patch({
      llm: v,
      djBrainVoice,
      djBrainPlanVoice,
      ...(testedRef.current !== liveKey ? { llmTest: { ok: null } } : {}),
    });
    w.next();
  });

  return (
    <form onSubmit={onNext} noValidate>
      <StepHeader
        title="Who runs the DJ's brain?"
        blurb={`A language model picks the records on ${station} and writes what the DJ says between them. Run it yourself, or let SUB/WAVE run it.`}
      />
      <div className="grid gap-3">
        <ChoiceCards
          label="Who runs the DJ's brain"
          value={isDjBrain ? 'cloud' : 'own'}
          onChange={(v) => {
            if (v === 'cloud' && !isDjBrain) pickDjBrain();
            if (v === 'own' && isDjBrain) pickOwnModel();
          }}
          options={[
            {
              value: 'own',
              kicker: 'Self-hosted',
              title: 'Your own model',
              body: 'Ollama on this machine, or your own key for Anthropic, OpenAI, Google and others. Free with a local model.',
            },
            {
              value: 'cloud',
              kicker: 'SUB/WAVE Cloud',
              title: 'DJ Brain',
              body: 'We run the model, and on Brain Studio the studio voice too. One key, nothing to install, from $6 a month.',
            },
          ]}
        />
        {isDjBrain && (
          <CloudSignIn
            adminFetch={w.auth.adminFetch}
            onKey={(key) => {
              form.setValue('apiKey', key, { shouldValidate: true, shouldDirty: true });
              setBrainCheck(null);
            }}
          />
        )}
        {/* ProviderPicker labels its radiogroup. A wrapping label would hijack clicks. */}
        <div className={cn('flex flex-col gap-1', isDjBrain && 'hidden')}>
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
        {isCustom && !isDjBrain && (
          <TextField
            control={control}
            name="baseUrl"
            label="Base URL"
            description="e.g. http://localhost:8080/v1 (llama.cpp / vLLM / LM Studio)"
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
            label={isDjBrain ? 'DJ Brain key' : 'API key'}
            type="password"
            autoComplete="off"
            description={isDjBrain
              ? 'Filled in when you sign in above, or paste one from my.getsubwave.com/brain. On Brain Studio it wires the studio voice too. Stored in settings.json'
              : isCustom
                ? 'Optional for most self-hosted servers — stored in settings.json'
                : 'Stored in state/secrets.env (mode 0600), not in settings.json'}
          />
        )}
        <div className={cn('flex flex-col gap-1', isDjBrain && 'hidden')}>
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
            {busy ? 'Asking…' : 'Hear from the DJ'}
          </Button>
          <span className="ml-3 text-xs text-muted">Asks this model for the DJ&apos;s first line on {station}.</span>
          {!stale && w.data.llmTest.ok === false && <div><TestPill result={w.data.llmTest} /></div>}
        </div>
        {!stale && w.data.llmTest.ok && (
          w.data.djLine
            ? <OnTheMic line={w.data.djLine} note={w.hosted ? undefined : 'Written by this model just now. The next step lets you hear it spoken.'} />
            : <TestPill result={w.data.llmTest} />
        )}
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

type WizardEngine = 'piper' | 'kokoro' | 'cloud' | 'chatterbox' | 'pocket-tts' | 'remote';

// The two voices every station has, which the step can play before anything
// is saved, then the ones that need a key, an add-on or a server.
const BUILT_IN_ENGINES: { value: WizardEngine; kicker: string; title: string; body: string }[] = [
  { value: 'piper', kicker: 'Built in', title: 'Piper', body: 'Fast and light. Speaks the moment the words are written.' },
  { value: 'kokoro', kicker: 'Built in', title: 'Kokoro', body: 'Warmer and more natural, a little slower to render.' },
];
const OTHER_ENGINES: { value: WizardEngine; kicker: string; title: string; body: string }[] = [
  { value: 'cloud', kicker: 'Your key', title: 'Cloud voice', body: 'OpenAI, ElevenLabs or Fish Audio, with your own key.' },
  { value: 'chatterbox', kicker: 'Add-on', title: 'Chatterbox', body: 'Clones a voice from a short recording. Needs the heavy voice add-on.' },
  { value: 'pocket-tts', kicker: 'Add-on', title: 'PocketTTS', body: 'Many languages. Needs the heavy voice add-on.' },
  { value: 'remote', kicker: 'Your server', title: 'Remote', body: 'A voice server of your own, set in Admin → Settings.' },
];

// Plays one voice saying the line. One sample at a time: a second press
// stops the first, and a press on the one playing stops it.
function useAudition(w: WizardController, line: string) {
  const [state, setState] = useState<{ engine: string; phase: 'loading' | 'playing' } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = useRef<{ abort: AbortController; audio: HTMLAudioElement | null; url: string | null } | null>(null);

  const stop = () => {
    const r = run.current;
    run.current = null;
    if (!r) return;
    r.abort.abort();
    r.audio?.pause();
    if (r.url) URL.revokeObjectURL(r.url);
  };
  useEffect(() => stop, []);

  const play = async (engine: string, voice = '') => {
    const same = state?.engine === engine;
    stop();
    setState(null);
    setError(null);
    if (same) return;
    const mine = { abort: new AbortController(), audio: null as HTMLAudioElement | null, url: null as string | null };
    run.current = mine;
    setState({ engine, phase: 'loading' });
    try {
      const r = await fetchPreviewSample(w.auth.adminFetch, { engine, voice, text: line }, mine.abort.signal);
      if (run.current !== mine) return;
      if (!r.ok) {
        run.current = null;
        setState(null);
        setError(r.message);
        return;
      }
      mine.url = URL.createObjectURL(r.blob);
      mine.audio = new Audio(mine.url);
      const done = () => {
        if (run.current !== mine) return;
        stop();
        setState(null);
      };
      mine.audio.addEventListener('ended', done);
      mine.audio.addEventListener('error', done);
      setState({ engine, phase: 'playing' });
      await mine.audio.play();
    } catch {
      // Stopped by a second press or by leaving the step, or the browser
      // would not play: nothing to say either way.
      if (run.current === mine) {
        stop();
        setState(null);
      }
    }
  };
  return { state, error, play };
}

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
  const cloudProvider = form.watch('cloud.provider');
  // A speech server of the operator's own has no form here, so it is offered
  // only to a station that has one, to keep.
  const savedCloud = w.data.saved.tts?.cloud;
  const ownSpeechServer = cloudProvider === 'openai-compatible';
  const cloudProviders = savedCloud?.provider === 'openai-compatible'
    ? [...TTS_CLOUD_PROVIDER_OPTIONS, { value: 'openai-compatible', label: 'Your speech server (set in Admin)' }]
    : TTS_CLOUD_PROVIDER_OPTIONS;
  const heavyPicked = engine === 'chatterbox' || engine === 'pocket-tts';
  const builtIn = engine === 'piper' || engine === 'kokoro';
  // The engines past the two built in, and the cloud fallback: shown once
  // asked for, or when the station's choice is already one of them.
  const [moreAsked, setMoreAsked] = useState(false);
  const more = moreAsked || !builtIn || heavyEnabled || cloudEnabled;
  const line = auditionLine(w.data.djLine, w.data.dj.stationName);
  const audition = useAudition(w, line);
  // Picking an engine brings what it needs with it: the cloud engine its
  // provider fields, a heavy engine the add-on's instructions.
  const pickEngine = (next: WizardEngine) => {
    form.setValue('defaultEngine', next, { shouldValidate: true, shouldDirty: true });
    if (next === 'cloud') form.setValue('cloud.enabled', true, { shouldValidate: true, shouldDirty: true });
    if (next === 'chatterbox' || next === 'pocket-tts') form.setValue('heavyEnabled', true, { shouldValidate: true, shouldDirty: true });
  };
  // Kokoro speaks in the chosen DJ's own voice, as it will on air; Piper has
  // one voice here, whoever is on the mic.
  const djVoice = kokoroVoiceOf(w.data.personaVoices[w.data.dj.personaId]);
  const hearButton = (value: WizardEngine) => {
    const mine = audition.state?.engine === value ? audition.state.phase : null;
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => void audition.play(value, value === 'kokoro' ? djVoice : '')}
        aria-label={`Hear ${value === 'piper' ? 'Piper' : 'Kokoro'}`}
      >
        {mine === 'loading' ? 'Rendering…' : mine === 'playing' ? '■ Stop' : '▶ Hear it'}
      </Button>
    );
  };
  const builtInCards = BUILT_IN_ENGINES.map((o) => ({
    ...o,
    body: o.value === 'kokoro' && djVoice && w.data.dj.personaName
      ? `${o.body} Heard here in ${w.data.dj.personaName}'s voice.`
      : o.body,
    aside: hearButton(o.value),
  }));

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
        title="What does the DJ sound like?"
        blurb="Two voices come with the station. Press one to hear it say the line below, then keep the one you like. You can change it, and give each persona a voice of its own, later in Admin."
      />
      <div className="grid gap-3">
        {brainLlm && w.data.djBrainPlanVoice === false && (
          <V3Alert title="Your DJ Brain plan is brain only">
            The DJ speaks with this station&apos;s own voice. Pick one below; Piper works out of
            the box. Brain Studio adds the studio voice from the same key.
          </V3Alert>
        )}
        <OnTheMic
          line={line}
          note={w.data.djLine ? 'The line your model wrote in the last step.' : undefined}
        />
        <ChoiceCards
          label="Voice"
          value={engine as WizardEngine}
          onChange={pickEngine}
          options={builtInCards}
        />
        {audition.error && (
          <p role="alert" className="text-sm text-destructive">
            That voice couldn&apos;t render a sample: {audition.error}
          </p>
        )}
        {!more && (
          <div>
            <button type="button" onClick={() => setMoreAsked(true)} className="bs-link text-xs text-muted">
              More voices: cloud, voice cloning, your own server
            </button>
          </div>
        )}
        {more && (
          <>
            <ChoiceCards label="More voices" value={engine as WizardEngine} onChange={pickEngine} options={OTHER_ENGINES} />
            {engine === 'gemini' && (
              <p className="text-xs text-muted">The station speaks with Gemini, set in Admin → Settings → TTS voice. Next keeps it.</p>
            )}
            {!builtIn && (
              <p className="text-xs text-muted">
                This voice can be auditioned once setup is saved, in Admin → Settings → TTS voice.
              </p>
            )}
            <SwitchField
              control={form.control}
              name="heavyEnabled"
              label="Heavy voice add-on: Chatterbox + PocketTTS (about 5–6 GB)"
            />
          </>
        )}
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
        {more && (
          <SwitchField
            control={form.control}
            name="cloud.enabled"
            label={engine === 'cloud' ? 'Cloud voice' : 'A cloud voice as the fallback'}
          />
        )}
        {more && cloudEnabled && (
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
                    {cloudProviders.map(o => (
                      <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <FieldError {...cloudProviderAria.errorProps} errors={cloudProviderField.fieldState.error ? [cloudProviderField.fieldState.error] : undefined} />
            </Field>
            {!ownSpeechServer && (
              <TextField
                control={form.control}
                name="cloud.apiKey"
                label="API key"
                type="password"
                autoComplete="off"
                description={savedCloud?.enabled && savedCloud.provider === cloudProvider ? 'blank keeps the key on file' : undefined}
              />
            )}
            {cloudProvider === 'fish-audio' && (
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

interface RosterPersona {
  id: string;
  name: string;
  tagline: string;
}

export function DjStep({ w }: { w: WizardController }) {
  const { adminFetch } = w.auth;
  const form = useZodForm(djStepSchema, {
    stationName: w.data.dj.stationName,
    locationName: w.data.dj.locationName,
    lat: w.data.dj.lat,
    lng: w.data.dj.lng,
    timezone: w.data.dj.timezone,
  });
  const stationName = form.watch('stationName');
  const locationName = form.watch('locationName');
  const lat = form.watch('lat');
  const lng = form.watch('lng');
  const timezone = form.watch('timezone');

  const [roster, setRoster] = useState<RosterPersona[]>([]);
  const [personaId, setPersonaId] = useState(w.data.dj.personaId);
  const [guessed, setGuessed] = useState('');

  // Who can be on the mic: the station's own roster.
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const r = await adminFetch('/personas', { signal: AbortSignal.timeout(15000) });
        if (!r.ok) return;
        const j = (await r.json()) as { personas?: RosterPersona[]; activePersonaId?: string };
        if (!live) return;
        setRoster((j.personas ?? []).filter((p) => p.id && p.name));
        setPersonaId((p) => p || j.activePersonaId || '');
      } catch {
        // No roster: the step goes on without the choice, and the save leaves
        // the persona as it is.
      }
    })();
    return () => { live = false; };
  }, [adminFetch]);

  // A new station opens on a place, not on the wizard's default: the city the
  // browser's time zone is named for, when the geocoder knows a city of that
  // name in that zone. Offered once, and only over the untouched default.
  const guessRanRef = useRef(false);
  useEffect(() => {
    if (!w.fresh || !w.stationRead || w.data.locationGuessed || guessRanRef.current) return;
    guessRanRef.current = true;
    w.patch({ locationGuessed: true });
    const untouched = () => form.getValues('lat') === DEFAULT_DATA.dj.lat && form.getValues('lng') === DEFAULT_DATA.dj.lng;
    let zone = '';
    try {
      zone = currentZone(Intl.DateTimeFormat().resolvedOptions().timeZone || '');
    } catch {
      return;
    }
    const city = zoneCity(zone);
    if (!city || !untouched()) return;
    (async () => {
      try {
        const r = await w.auth.adminFetch(`/geocode?q=${encodeURIComponent(city)}`, { signal: AbortSignal.timeout(10000) });
        if (!r.ok) return;
        const j = (await r.json()) as { results?: { name: string; lat: number; lng: number; timezone?: string; label?: string }[] };
        const hit = (j.results ?? []).find((x) => x.timezone === zone);
        if (!hit || !untouched()) return;
        form.setValue('locationName', hit.label || hit.name, { shouldValidate: true, shouldDirty: true });
        form.setValue('lat', String(hit.lat), { shouldValidate: true, shouldDirty: true });
        form.setValue('lng', String(hit.lng), { shouldValidate: true, shouldDirty: true });
        form.setValue('timezone', zone, { shouldValidate: true, shouldDirty: true });
        setGuessed(hit.label || hit.name);
      } catch {
        // No guess: the default stays, and the picker is right there.
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once, when the saved station is known
  }, [w.fresh, w.stationRead]);

  const persona = roster.find((p) => p.id === personaId);

  const onNext = form.handleSubmit(vals => {
    // `frequency` isn't part of this step's schema, so merge rather than
    // replace.
    w.patch(d => ({ dj: { ...d.dj, ...vals, personaId, personaName: persona?.name ?? '' } }));
    w.next();
  });

  return (
    <form onSubmit={onNext} noValidate>
      <StepHeader
        title="Name your station"
        blurb="What it is called, where it broadcasts from, and who is on the mic. The DJ says all three on air."
      />
      <div className="grid gap-4">
        {/* The station as it will be announced, redrawn as it is typed. */}
        <div className="border border-ink bg-bg px-4 py-3" aria-hidden="true">
          <p className="font-mono text-[10px] font-bold tracking-[0.18em] text-vermilion uppercase">● On the dial</p>
          <p className="mt-1 font-display text-3xl leading-tight font-black tracking-tight break-words text-ink">
            {stationName.trim() || 'Your station'}
          </p>
          <p className="mt-1 text-xs text-muted">
            {[locationName.trim() && `Broadcasting from ${locationName.trim()}`, persona && `${persona.name} on the mic`].filter(Boolean).join(' · ') || ' '}
          </p>
        </div>
        <TextField control={form.control} name="stationName" label="Station name" />
        {/* This picker has three fields and no single labelable control. */}
        <div className="flex flex-col gap-1">
          <span className={WIZARD_LABEL_CLASS}>Location</span>
          <LocationPicker
            variant="onboarding"
            value={{ locationName, lat, lng }}
            onChange={next => {
              setGuessed('');
              form.setValue('locationName', next.locationName, { shouldValidate: true, shouldDirty: true });
              form.setValue('lat', next.lat, { shouldValidate: true, shouldDirty: true });
              form.setValue('lng', next.lng, { shouldValidate: true, shouldDirty: true });
            }}
            onPick={r => {
              if (r.timezone) form.setValue('timezone', r.timezone, { shouldValidate: true, shouldDirty: true });
            }}
          />
          <span className="text-xs text-muted">
            {guessed
              ? `Guessed from this browser's time zone: ${guessed}. Search to change it.`
              : 'Search a city: coordinates and time zone fill in. Used for the weather, the clock and “broadcasting from…”.'}
          </span>
          {timezone ? (
            <span className="text-xs text-muted">
              Time zone: {timezone}
            </span>
          ) : null}
        </div>
        {roster.length > 1 && (
          <div className="flex flex-col gap-1">
            <span className={WIZARD_LABEL_CLASS}>On the mic</span>
            <ChoiceCards
              label="On the mic"
              value={personaId}
              onChange={setPersonaId}
              columns={roster.length >= 3 ? 3 : 2}
              options={roster.map((p) => ({ value: p.id, title: p.name, body: p.tagline }))}
            />
            <span className="text-xs text-muted">
              The station&apos;s starting DJs. Rewrite them, or add your own, in Admin → Personas.
            </span>
          </div>
        )}
        <NextButton disabled={!form.formState.isValid} />
      </div>
    </form>
  );
}

// THE SWITCH. No fields of its own, so nothing to bind to react-hook-form:
// every stage of the chain in a line, each one a press away from being
// changed, then the one button that saves it all and puts the station on air.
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
      w.forgetDraft();
      onDone();
    } else {
      setErr(r.error || 'save failed');
      setBusy(false);
    }
  };
  const silent = noMusic(w.data.music, w.data.navidrome, w.data.saved.navidrome, w.data.musicTest);
  const silentNote = silent === 'failed' ? ' · not connected' : silent === 'empty' ? ' · no music yet' : '';
  const rows: Array<[StepId, string]> = [
    ['dj', [
      w.data.dj.stationName,
      w.data.dj.locationName && `from ${w.data.dj.locationName}`,
      w.data.dj.personaName && `${w.data.dj.personaName} on the mic`,
    ].filter(Boolean).join(' · ')],
    ['navidrome', w.data.music.mode === 'router'
      ? (w.data.music.label || w.data.music.sources[0]?.plugin || '—') + silentNote
      : silent === 'none' ? 'Not connected yet' : `Navidrome · ${w.data.navidrome.user} @ ${w.data.navidrome.url}${silentNote}`],
    ...(w.hosted
      ? []
      : [
        ['llm', isDjBrainUrl(w.data.llm.baseUrl) && w.data.llm.provider === 'openai-compatible'
          ? 'SUB/WAVE DJ Brain'
          : `${w.data.llm.provider} · ${w.data.llm.model}`] as [StepId, string],
        ['tts', w.data.djBrainVoice && isDjBrainUrl(w.data.llm.baseUrl)
          ? 'DJ Brain studio voice'
          : w.data.tts.defaultEngine + (w.data.tts.cloud.enabled && w.data.tts.defaultEngine !== 'cloud' ? ` (+ ${w.data.tts.cloud.provider})` : '')] as [StepId, string],
      ]),
  ];
  return (
    <div>
      <StepHeader
        title="Ready to go on air?"
        blurb={`This is ${w.data.dj.stationName.trim() || 'the station'} as it will start. Everything here can be changed later in Admin.`}
      />
      <dl className="grid grid-cols-[88px_1fr_auto] items-baseline gap-x-4 gap-y-2.5 text-sm">
        {rows.map(([id, v]) => (
          <div key={id} className="contents">
            <dt className="font-mono text-[10px] font-bold tracking-[0.18em] text-ink-faint uppercase">{STEP_LABELS[id]}</dt>
            <dd className="min-w-0 break-words text-ink">{v}</dd>
            <dd>
              <button type="button" onClick={() => w.goto(id)} className="bs-link text-xs text-muted" aria-label={`Change ${STEP_LABELS[id]}`}>
                change
              </button>
            </dd>
          </div>
        ))}
        {w.hosted && (
          <div className="contents">
            <dt className="font-mono text-[10px] font-bold tracking-[0.18em] text-ink-faint uppercase">Brain + voice</dt>
            <dd className="text-ink">Run by SUB/WAVE Cloud</dd>
            <dd />
          </div>
        )}
      </dl>
      {silent === 'empty' && (
        <div className="mt-4">
          <V3Alert title="No music in the library yet">
            The connection works, but there is nothing to play. Go on anyway and the station starts once there is music, or{' '}
            <button type="button" onClick={() => w.goto('navidrome')} className="underline">pick the demo library</button> to hear it now.
          </V3Alert>
        </div>
      )}
      {(silent === 'none' || silent === 'failed') && (
        <div className="mt-4">
          <V3Alert title={silent === 'failed' ? "The library didn't connect" : 'No music connected'}>
            {silent === 'failed' && w.data.musicTest.msg && <>Its test said: {w.data.musicTest.msg.replace(/\.$/, '')}. </>}
            The station can&apos;t play until it has a library. Go on anyway and connect one in Admin → Music source, or{' '}
            <button type="button" onClick={() => w.goto('navidrome')} className="underline">pick the demo library</button> to hear it now.
          </V3Alert>
        </div>
      )}
      {/* The onboarding endpoint returns no fieldErrors to map onto inputs. */}
      {err && <p role="alert" className="mt-3 text-sm text-destructive">{err}</p>}
      <div className="mt-6 flex flex-wrap items-center gap-4">
        <Button variant="solid" size="lg" onClick={onSave} disabled={busy}>
          {busy ? 'Going on air…' : '● Go on air'}
        </Button>
        {!w.hosted && (
          <span className="text-xs text-muted">
            Saved to <code>state/settings.json</code>; keys to <code>state/secrets.env</code> (mode 0600).
          </span>
        )}
      </div>
    </div>
  );
}
