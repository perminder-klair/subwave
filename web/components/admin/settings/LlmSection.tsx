'use client';

import { LLM_PROVIDER_FORM_KEYS } from './registry';

import type { ChangeEvent } from 'react';
import { useEffect, useRef, useState } from 'react';
import { notify, errorMessage } from '../../../lib/notify';
import { adminResponse } from '../../../lib/admin-query';
import { useModelDiscovery } from '@/hooks/useModelDiscovery';
import { V3AlertDialog } from '../../ui/alert-dialog';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import {
  Select, SelectTrigger, SelectValue, SelectContent, SelectItem, SelectGroup, SelectLabel,
} from '../../ui/select';
import { Card, Btn, Pill, Seg } from '../ui';
import { ProviderPicker } from '../llm/ProviderPicker';
import { LLM_ENV_VARS, groupProviders, llmProviderLabel } from '../llm/providerMeta';
import { Advanced } from './section-chrome';
import { ContextSizing } from './ContextSizing';
import { callModelsForSave } from './call-models';
import { DjBrainFields, brainVoiceKeyOnFile, savedBrainState } from './DjBrainFields';
import {
  DJ_BRAIN_BASE_URL, DJ_BRAIN_CHAT_MODEL, brainVoiceWirable, djBrainSettingsPatch,
  isBrainRoute, isBrainVoice, isDjBrainUrl, sameBaseUrl, type DjBrainCheckResult,
} from '../../../lib/djBrain';
import { effectiveCompatMode } from './compat-mode';
import { pinnedFieldNames, type SwapEmbeddingPreview } from './llm-swap-copy';
import { bodyParamsPayload } from './llmBodyParams';
import { hostedReasoningHint } from './reasoningEffort';
import {
  SectionHeader, SaveBar, NowBanner,
  headerMap,
  type SectionProps, type LlmHeaderRow, type FormState,
} from './shared';
import { saveSecret, testSecret, type KeyTestReply } from './secrets';
import { GeminiSafetyEditor, ReasoningEffortField } from './llm-fields';
import { INLINE_KEY_PROVIDERS, LOCCA_DEFAULT_BASE_URL, LlmLegFields } from './LlmLegFields';

// Provider descriptors, the cloud-key env-var map and the badge logic live in
// ./llm/providerMeta — don't redefine them here.

interface LlmSectionProps extends SectionProps {
  adminFetch: (path: string, init?: RequestInit) => Promise<Response>;
  refresh: () => void;
  /** Settings holds unsaved edits in ANY section, not just this one. The swap
   *  saves straight away from the stored settings, and while anything is
   *  unsaved the panel holds the post-swap read back from the form. */
  unsavedChanges?: boolean;
  /** POST /settings/llm/swap through the panel, which adopts the swapped legs
   *  from the authoritative read (SettingsPanel swapLlmLegs). */
  swapLegs: () => Promise<boolean>;
}
export function LlmSection({ data, form, setForm, busy, saveSettings, adminFetch, refresh, fieldErrors, unsavedChanges = false, swapLegs }: LlmSectionProps) {
  const [swapOpen, setSwapOpen] = useState(false);
  const [swapping, setSwapping] = useState(false);
  // What the backup may not suit once primary, for the agentic routes set in
  // Music selection / DJ behaviour (settings/llm-swap-fit.ts). Warning only:
  // null while loading, 'error' when the check could not run.
  const [swapFit, setSwapFit] = useState<SwapFit | 'error' | null>(null);
  const openSwap = async () => {
    setSwapFit(null);
    setSwapOpen(true);
    try {
      // admin-query-imperative: llm-swap-fit-preview
      const r = await adminResponse(adminFetch, '/settings/llm/swap/fit');
      setSwapFit(await r.json() as SwapFit);
    } catch {
      setSwapFit('error');
    }
  };
  // The swap is built and saved on the controller (settings/llm-swap.ts):
  // headers only ever reach this page redacted, so the browser cannot move them.
  const confirmSwap = async () => {
    setSwapping(true);
    try {
      await swapLegs();
    } finally {
      setSwapping(false);
      setSwapOpen(false);
    }
  };
  const [resetCompatKey, setResetCompatKey] = useState(false);
  const [primaryKeyInput, setPrimaryKeyInput] = useState('');
  const [fallbackKeyInput, setFallbackKeyInput] = useState('');
  const [primaryKeyTest, setPrimaryKeyTest] = useState<KeyTestReply | null>(null);
  const [primaryKeyTesting, setPrimaryKeyTesting] = useState(false);
  const [fallbackKeyTest, setFallbackKeyTest] = useState<KeyTestReply | null>(null);
  const [fallbackKeyTesting, setFallbackKeyTesting] = useState(false);

  useEffect(() => { setPrimaryKeyInput(''); }, [form.llm.provider]);
  useEffect(() => { setFallbackKeyInput(''); }, [form.llm.fallback.provider]);
  useEffect(() => { setPrimaryKeyTest(null); }, [form.llm.provider]);
  useEffect(() => { setFallbackKeyTest(null); }, [form.llm.fallback.provider]);

  const [compatKeyInput, setCompatKeyInput] = useState('');
  const [compatFallbackKeyInput, setCompatFallbackKeyInput] = useState('');
  const [compatKeyTest, setCompatKeyTest] = useState<KeyTestReply | null>(null);
  const [compatFallbackKeyTest, setCompatFallbackKeyTest] = useState<KeyTestReply | null>(null);
  const [compatKeyTesting, setCompatKeyTesting] = useState(false);
  const [compatFallbackKeyTesting, setCompatFallbackKeyTesting] = useState(false);
  useEffect(() => { setCompatKeyInput(''); setCompatKeyTest(null); }, [form.llm.provider]);
  useEffect(() => { setCompatFallbackKeyInput(''); setCompatFallbackKeyTest(null); }, [form.llm.fallback.provider]);

  // Embeddings inherit settings.llm when embedding.provider === '', so switching the
  // CHAT provider would silently change the EMBEDDING model, invalidating an
  // already-embedded library and breaking vector search until a re-embed. Pin them
  // to the index's actual model instead and surface a notice.
  const [embedPinNotice, setEmbedPinNotice] = useState<{ model: string; dim: number; newProvider: string } | null>(null);
  const changeLlmProvider = (v: string) => {
    if (v === form.llm.provider) return;
    const inheriting = (form.embedding.provider ?? '') === '';
    const meta = data.libraryStats?.embeddingMeta;
    const pin = inheriting && !!meta?.model;
    setForm(f => {
      if (!f) return f;
      const next = { ...f, llm: { ...f.llm, provider: v } };
      if (pin && meta) {
        // Stored as "provider:model"; split on the FIRST colon so ollama tags with
        // their own colon (bge-m3:latest) keep the tag intact.
        const i = meta.model.indexOf(':');
        const pinProvider = i > 0 ? meta.model.slice(0, i) : '';
        const pinModel = i > 0 ? meta.model.slice(i + 1) : meta.model;
        if (pinProvider) next.embedding = { ...f.embedding, provider: pinProvider, model: pinModel };
      }
      return next;
    });
    if (pin && meta) setEmbedPinNotice({ model: meta.model, dim: meta.dim, newProvider: v });
  };

  // ── DJ Brain as the source ────────────────────────────────────────────────
  // The hosted brain is a preset over openai-compatible (lib/djBrain.ts), so
  // "DJ Brain" here is a view of the same form fields, not a provider. The
  // choice is local state so typing a URL in the full form never flips the
  // page mid-edit; it follows the SAVED route whenever that changes.
  const brainSaved = savedBrainState(data.values);
  const formCompatUrl = form.llm.providerBaseUrls['openai-compatible'] ?? '';
  const [source, setSource] = useState<'brain' | 'own'>(
    isBrainRoute({ provider: form.llm.provider, baseUrl: formCompatUrl, model: form.llm.model }) ? 'brain' : 'own',
  );
  const [syncedRouted, setSyncedRouted] = useState(brainSaved.routed);
  if (syncedRouted !== brainSaved.routed) {
    setSyncedRouted(brainSaved.routed);
    setSource(brainSaved.routed ? 'brain' : 'own');
  }
  const brainMode = source === 'brain';
  const [brainTesting, setBrainTesting] = useState(false);
  const [brainCheck, setBrainCheck] = useState<DjBrainCheckResult | null>(null);
  // The route the operator had before trying DJ Brain, put back if they return
  // to their own provider without saving.
  const ownRoute = useRef<{
    llm: Pick<FormState['llm'], 'provider' | 'model' | 'providerBaseUrls' | 'headers' | 'bodyParams' | 'toolCallBodyParams'>;
    embedding: FormState['embedding'];
  } | null>(null);
  const llmKeysOnFile = (data.values?.llm as { keys?: Record<string, unknown> } | undefined)?.keys || {};
  const brainKeyOnFile = llmKeysOnFile['openai-compatible'] === 'set';

  const selectSource = (next: string) => {
    if (next === source) return;
    if (next === 'brain') {
      const { provider, model, providerBaseUrls, headers, bodyParams, toolCallBodyParams } = form.llm;
      ownRoute.current = {
        llm: { provider, model, providerBaseUrls, headers, bodyParams, toolCallBodyParams },
        embedding: form.embedding,
      };
      changeLlmProvider('openai-compatible');
      setForm(f => {
        const cur = f.llm.providerBaseUrls['openai-compatible'] ?? '';
        // Already a brain route (typed by hand in the full form): keep it whole.
        if (provider === 'openai-compatible' && isBrainRoute({ provider, baseUrl: cur, model: f.llm.model })) return f;
        return {
          ...f,
          llm: {
            ...f.llm,
            model: DJ_BRAIN_CHAT_MODEL,
            providerBaseUrls: { ...f.llm.providerBaseUrls, 'openai-compatible': isDjBrainUrl(cur) ? cur : DJ_BRAIN_BASE_URL },
            // Another server's gateway headers and body fields mean nothing to the brain.
            headers: [], bodyParams: [], toolCallBodyParams: [],
          },
        };
      });
      // A preset's "clear the saved token" would wipe the key the brain needs.
      setResetCompatKey(false);
    } else {
      const prev = ownRoute.current;
      if (prev) setForm(f => ({ ...f, llm: { ...f.llm, ...prev.llm }, embedding: prev.embedding }));
      ownRoute.current = null;
    }
    // A key typed for one source is never the other's: the brain would refuse
    // another server's key, and a brain key must not reach another server. The
    // provider-change effect misses this when both sides are openai-compatible.
    setCompatKeyInput('');
    setBrainCheck(null);
    setSource(next === 'brain' ? 'brain' : 'own');
  };

  // Ask the brain what this key includes (POST /settings/dj-brain/check). A
  // blank key reads the openai-compatible key on file.
  const checkBrain = async (): Promise<DjBrainCheckResult> => {
    if (!formCompatUrl.trim()) return { ok: false, voice: false, message: 'Enter a Base URL first', latencyMs: 0 };
    try {
      const r = await adminResponse(adminFetch, '/settings/dj-brain/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: compatKeyInput.trim(), baseUrl: formCompatUrl.trim() }),
      });
      return await r.json() as DjBrainCheckResult;
    } catch (e) {
      return { ok: false, voice: false, message: errorMessage(e), latencyMs: 0 };
    }
  };
  const testBrain = async () => {
    setBrainTesting(true);
    setBrainCheck(null);
    setBrainCheck(await checkBrain());
    setBrainTesting(false);
  };
  // Read from the SAVED voice, not the form: an unsaved edit on TTS voice is
  // not what the station speaks with.
  const brainVoiceWiredToUrl = isBrainVoice(brainSaved.cloud, formCompatUrl);
  const brainVoiceInputs = {
    token: compatKeyInput,
    brainVoiceKeyOnFile: brainVoiceKeyOnFile(data.values, formCompatUrl),
  };

  const primaryKeyVar = LLM_ENV_VARS[form.llm.provider];
  const primaryKeySet = !!(primaryKeyVar && data.env?.[primaryKeyVar]);

  const primaryBaseUrl = form.llm.providerBaseUrls[form.llm.provider] ?? '';
  const primaryTestBaseUrl =
    primaryBaseUrl || (form.llm.provider === 'locca' ? LOCCA_DEFAULT_BASE_URL : '');

  const primaryDiscoveryEnabled =
    form.llm.provider === 'ollama'
    || form.llm.provider === 'locca'
    || (form.llm.provider === 'openai-compatible' && !!primaryBaseUrl.trim())
    || (form.llm.provider === 'openrouter')
    || (!!primaryKeyVar && primaryKeySet);

  const primaryDiscovery = useModelDiscovery({
    provider: form.llm.provider,
    baseUrl: primaryBaseUrl,
    ollamaUrl: form.llm.ollamaUrl,
    enabled: primaryDiscoveryEnabled,
    adminFetch,
  });

  const fallbackKeyVar = LLM_ENV_VARS[form.llm.fallback.provider];
  const fallbackKeySet = !!(fallbackKeyVar && data.env?.[fallbackKeyVar]);

  const fallbackBaseUrl = form.llm.fallback.providerBaseUrls[form.llm.fallback.provider] ?? '';
  const fallbackTestBaseUrl =
    fallbackBaseUrl || (form.llm.fallback.provider === 'locca' ? LOCCA_DEFAULT_BASE_URL : '');

  const fallbackDiscoveryEnabled =
    form.llm.fallback.enabled && (
      form.llm.fallback.provider === 'ollama'
      || form.llm.fallback.provider === 'locca'
      || (form.llm.fallback.provider === 'openai-compatible' && !!fallbackBaseUrl.trim())
      || (form.llm.fallback.provider === 'openrouter')
      || (!!fallbackKeyVar && fallbackKeySet)
    );

  const fallbackDiscovery = useModelDiscovery({
    provider: form.llm.fallback.provider,
    baseUrl: fallbackBaseUrl,
    ollamaUrl: form.llm.fallback.ollamaUrl,
    enabled: fallbackDiscoveryEnabled,
    adminFetch,
  });

  const testKey = (
    envVar: string,
    value: string,
    setTesting: (v: boolean) => void,
    setResult: (r: KeyTestReply | null) => void,
    clearInput?: () => void,
  ) => testSecret(adminFetch, {
    envVar, value, onFile: !!data.env?.[envVar], setTesting, setResult,
    onSaved: () => { clearInput?.(); refresh(); },
  });

  const testCompatKey = async (
    apiKey: string,
    baseUrl: string,
    model: string,
    setTesting: (v: boolean) => void,
    setResult: (r: KeyTestReply | null) => void,
    // The leg's custom headers as currently edited. A gateway that routes on a
    // header rejects a probe without it, so a test that omitted them would fail
    // against exactly the server being configured (#1618). Unsaved rows are
    // tested as typed; a row still showing the redaction sentinel resolves
    // server-side against the stored value.
    customHeaders: LlmHeaderRow[] = [],
    // The leg's provider, so a server the station can't reach is named in the
    // answer (locca, or the generic openai-compatible server).
    provider = '',
  ) => {
    if (!baseUrl.trim()) { setResult({ ok: false, message: 'Set a Base URL first', latencyMs: 0 }); return; }
    if (!model.trim()) { setResult({ ok: false, message: 'Set a Model first', latencyMs: 0 }); return; }
    setTesting(true);
    setResult(null);
    try {
      const r = await adminResponse(adminFetch, '/settings/llm/probe-compat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          apiKey: apiKey.trim(),
          baseUrl: baseUrl.trim(),
          model: model.trim(),
          headers: headerMap(customHeaders),
          provider,
        }),
      });
      const j = await r.json() as KeyTestReply;
      setResult(j);
    } catch (e) {
      setResult({ ok: false, message: errorMessage(e), latencyMs: 0 });
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    const activeProvider = form.llm.provider;
    const activeFallbackProvider = form.llm.fallback.provider;
    // A DJ Brain save that changes the route or the key asks the brain which
    // plan the key is on, and wires (or unwires) the studio voice to match.
    // Any other save on this page (a budget, the backup) leaves the voice
    // alone, so a voice the operator chose since is never taken back.
    let brainTts: ReturnType<typeof djBrainSettingsPatch>['tts'];
    if (brainMode && (
      !!compatKeyInput.trim() || !brainSaved.routed || !sameBaseUrl(brainSaved.brainUrl, formCompatUrl)
    )) {
      const check = await checkBrain();
      setBrainCheck(check);
      // The plan decides whether the voice is wired, so a save the brain can't
      // vouch for stops here rather than guessing.
      if (!check.ok) { notify.err(check.message); return; }
      brainTts = djBrainSettingsPatch({
        baseUrl: formCompatUrl,
        token: compatKeyInput,
        // A voice already on the brain keeps the model and voice chosen for it.
        ...(brainVoiceWiredToUrl
          ? { voiceModel: form.tts.cloud.model, voiceName: form.tts.cloud.voice }
          : {}),
        voice: brainVoiceWirable({ planHasVoice: check.voice, ...brainVoiceInputs }),
        stationEngine: brainSaved.stationEngine,
        voiceWiredToBrain: brainVoiceWiredToUrl,
      }).tts;
    }
    await saveSettings({
      ...(brainTts ? { tts: brainTts } : {}),
      llm: {
        provider: activeProvider,
        model: form.llm.model,
        ollamaUrl: form.llm.ollamaUrl,
        numCtx: form.llm.numCtx,
        repeatPenalty: form.llm.repeatPenalty,
        providerBaseUrls: form.llm.providerBaseUrls,
        headers: headerMap(form.llm.headers),
        bodyParams: bodyParamsPayload(form.llm.bodyParams),
        toolCallBodyParams: bodyParamsPayload(form.llm.toolCallBodyParams),
        compatibleMode: form.llm.compatibleMode,
        reasoning: form.llm.reasoning,
        reasoningEffort: form.llm.reasoningEffort,
        callRouting: form.llm.callRouting,
        callModels: callModelsForSave(form.llm.callModels, form.llm.model),
        toolChoice: form.llm.toolChoice,
        pauseWhenEmpty: form.llm.pauseWhenEmpty,
        dailyTokenCap: form.llm.dailyTokenCap,
        budgetSoftPct: form.llm.budgetSoftPct,
        exemptRequests: form.llm.exemptRequests,
        maxOutputTokens: form.llm.maxOutputTokens,
        geminiSafety: { ...form.llm.geminiSafety },
        ...(INLINE_KEY_PROVIDERS.includes(activeProvider) && (compatKeyInput.trim() || resetCompatKey)
          ? { apiKey: compatKeyInput.trim() }
          : {}),
        fallback: {
          enabled: form.llm.fallback.enabled,
          shareTagging: form.llm.fallback.shareTagging,
          provider: activeFallbackProvider,
          model: form.llm.fallback.model,
          ollamaUrl: form.llm.fallback.ollamaUrl,
          numCtx: form.llm.fallback.numCtx,
          repeatPenalty: form.llm.fallback.repeatPenalty,
          discoverySteps: form.llm.fallback.discoverySteps,
          geminiSafety: { ...form.llm.fallback.geminiSafety },
          providerBaseUrls: form.llm.fallback.providerBaseUrls,
          headers: headerMap(form.llm.fallback.headers),
          bodyParams: bodyParamsPayload(form.llm.fallback.bodyParams),
          toolCallBodyParams: bodyParamsPayload(form.llm.fallback.toolCallBodyParams),
          compatibleMode: form.llm.fallback.compatibleMode,
          reasoning: form.llm.fallback.reasoning,
          reasoningEffort: form.llm.fallback.reasoningEffort,
          callRouting: form.llm.fallback.callRouting,
          callModels: callModelsForSave(form.llm.fallback.callModels, form.llm.fallback.model),
          toolChoice: form.llm.fallback.toolChoice,
          ...(INLINE_KEY_PROVIDERS.includes(activeFallbackProvider) && compatFallbackKeyInput.trim()
            ? { apiKey: compatFallbackKeyInput.trim() }
            : {}),
        },
      },
    });
    // Save API keys if typed — these go to secrets.env, not settings.json
    const primaryKeyVar = LLM_ENV_VARS[activeProvider];
    if (primaryKeyVar && primaryKeyInput.trim()) {
      const ok = await saveSecret(adminFetch, primaryKeyVar, primaryKeyInput);
      if (ok) { notify.ok('API key saved'); setPrimaryKeyInput(''); refresh(); }
    }
    const fallbackKeyVar = LLM_ENV_VARS[activeFallbackProvider];
    if (fallbackKeyVar && fallbackKeyInput.trim()) {
      const ok = await saveSecret(adminFetch, fallbackKeyVar, fallbackKeyInput);
      if (ok) { notify.ok('API key saved'); setFallbackKeyInput(''); refresh(); }
    }
    if (INLINE_KEY_PROVIDERS.includes(activeProvider) && compatKeyInput.trim()) {
      setCompatKeyInput('');
    }
    setResetCompatKey(false);
    if (INLINE_KEY_PROVIDERS.includes(activeFallbackProvider) && compatFallbackKeyInput.trim()) {
      setCompatFallbackKeyInput('');
    }
  };

  const savedLlm = data.values?.llm || {};
  const activeLabel = data.llm?.active || '';
  const activeColon = activeLabel.indexOf(':');
  const activeProvider = activeColon > -1 ? activeLabel.slice(0, activeColon) : (savedLlm.provider || '');
  const activeModel = activeColon > -1 ? activeLabel.slice(activeColon + 1) : '';
  const llmDirty = form.llm.provider !== savedLlm.provider
    || (form.llm.model || '').trim() !== (savedLlm.model || '').trim();

  return (
    <>
      <SectionHeader
        eyebrow="llm provider"
        title="The model that writes scripts and picks tracks."
        sub="Use the hosted DJ Brain on one key, or your own provider: Ollama runs on the homelab box and needs no key, and the cloud providers are opt-in. Switching here reroutes every LLM call, no redeploy."
        metrics={[{ n: String((data.llm?.providers || []).length), l: 'providers' }]}
        manualHref="/manual/llm"
      />

      <Card title="Provider" sub="active routing">
        <div className="grid gap-[18px]">
          <NowBanner label={<>Routing now · {brainSaved.routed ? 'DJ Brain' : llmProviderLabel(activeProvider)}</>}>
            {activeModel
              ? <>Model <code>{activeModel}</code>, {savedLlm.callRouting && Object.keys(savedLlm.callModels || {}).length > 0 ? 'every LLM call without its own model under Context routing goes here' : 'every LLM call goes here'}. {llmDirty ? 'Your edits below aren’t live until you Save.' : 'This is the saved, running config.'}</>
              : <>No model is set for this provider yet.</>}
          </NowBanner>

          <div className="field">
            <Label>Source</Label>
            <Seg
              accent
              value={source}
              options={[
                { id: 'brain', label: 'DJ Brain', title: 'The hosted brain: one key, nothing to run' },
                { id: 'own', label: 'Your own provider', title: 'Ollama, a cloud provider or your own server' },
              ]}
              onChange={selectSource}
            />
            <div className="field-hint">
              {brainMode
                ? 'SUB/WAVE DJ Brain is the hosted model for your station. One key, no GPU and no provider account.'
                : 'Run the model yourself or bring a provider account. DJ Brain is the hosted alternative on one key.'}
            </div>
          </div>

          {brainMode && (
            <DjBrainFields
              data={data}
              baseUrl={formCompatUrl}
              model={form.llm.model}
              onBaseUrl={v => setForm(f => ({ ...f, llm: { ...f.llm, providerBaseUrls: { ...f.llm.providerBaseUrls, 'openai-compatible': v } } }))}
              onModel={v => setForm(f => ({ ...f, llm: { ...f.llm, model: v } }))}
              token={compatKeyInput}
              onToken={setCompatKeyInput}
              keyOnFile={brainKeyOnFile}
              check={brainCheck}
              testing={brainTesting}
              onTest={testBrain}
              voiceNeedsKey={!!brainCheck?.voice && !brainVoiceWirable({ planHasVoice: true, ...brainVoiceInputs })}
            />
          )}

          {!brainMode && (<>
          <div className="field">
            <div className="flex items-center gap-2">
              <Label>Provider</Label>
              {llmDirty && <Pill tone="accent" dot>unsaved</Pill>}
            </div>
            <ProviderPicker
              value={form.llm.provider}
              providerIds={data.llm?.providers || ['ollama']}
              label="LLM provider"
              env={data.env}
              onChange={changeLlmProvider}
            />
            <div className="field-hint">
              {llmDirty
                ? 'Provider changed. Hit "Save LLM provider" below to route every call here.'
                : 'The provider every LLM call routes through. Switching reroutes instantly on save, no redeploy.'}
            </div>
          </div>

          <LlmLegFields
            leg="primary"
            form={form}
            setForm={setForm}
            data={data}
            testBaseUrl={primaryTestBaseUrl}
            discovery={primaryDiscovery}
            discoveryEnabled={primaryDiscoveryEnabled}
            savedProvider={savedLlm.provider}
            apiKey={{
              input: primaryKeyInput, setInput: setPrimaryKeyInput, test: primaryKeyTest, testing: primaryKeyTesting,
              onTest: keyVar => testKey(keyVar, primaryKeyInput, setPrimaryKeyTesting, setPrimaryKeyTest, () => setPrimaryKeyInput('')),
            }}
            bearer={{
              input: compatKeyInput, setInput: setCompatKeyInput, test: compatKeyTest, testing: compatKeyTesting,
              onTest: () =>
                testCompatKey(
                  compatKeyInput || '',
                  primaryTestBaseUrl,
                  form.llm.model,
                  setCompatKeyTesting,
                  setCompatKeyTest,
                  form.llm.headers,
                  form.llm.provider,
                ),
            }}
            urlPresets={
              <div className="flex flex-wrap gap-2">
                <Btn onClick={() => { setCompatKeyInput(''); setResetCompatKey(true); setForm(f => ({ ...f, llm: { ...f.llm, compatibleMode: 'hosted', headers: [], providerBaseUrls: { ...f.llm.providerBaseUrls, 'openai-compatible': 'https://api.atlascloud.ai/v1' } } })); }}>
                  Use Atlas Cloud
                </Btn>
                <Btn onClick={() => { setCompatKeyInput(''); setResetCompatKey(true); setForm(f => ({ ...f, llm: { ...f.llm, compatibleMode: 'hosted', headers: [], providerBaseUrls: { ...f.llm.providerBaseUrls, 'openai-compatible': '' } } })); }}>
                  Use Azure OpenAI v1
                </Btn>
                <Btn onClick={() => { setCompatKeyInput(''); setResetCompatKey(true); setForm(f => ({ ...f, llm: { ...f.llm, compatibleMode: 'hosted', headers: [], providerBaseUrls: { ...f.llm.providerBaseUrls, 'openai-compatible': 'https://api.mistral.ai/v1' } } })); }}>
                  Use Mistral
                </Btn>
              </div>
            }
            contextSizing={
              <ContextSizing
                adminFetch={adminFetch}
                numCtx={form.llm.numCtx}
                onUse={tokens => setForm(f => ({ ...f, llm: { ...f.llm, numCtx: tokens } }))}
              />
            }
          />
          </>)}
        </div>
      </Card>

      <Advanced note="tuning, the fallback chain and the daily budget">
      <Card title="Fallback" sub="backup when the primary is offline">
        <div className="grid gap-[18px]">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto] sm:items-center sm:gap-4">
            <div>
              <div className="text-[13px] font-bold">Use a backup LLM</div>
              <div className="mt-0.5 max-w-[480px] text-[14px] leading-[1.5] text-muted">
                When the primary host can&apos;t be reached (refused, DNS failure, timeout), the call is
                retried once on this backup, and the next call goes back to the primary. A primary that is
                up but rate-limited or erroring is <em>not</em> failed over. Library tagging uses both,
                unless you turn that off below.
              </div>
            </div>
            <Seg
              accent
              value={form.llm.fallback.enabled ? 'on' : 'off'}
              options={[
                { id: 'off', label: 'Off' },
                { id: 'on', label: 'On' },
              ]}
              onChange={v =>
                setForm(f => ({ ...f, llm: { ...f.llm, fallback: { ...f.llm.fallback, enabled: v === 'on' } } }))
              }
            />
          </div>

          {form.llm.fallback.enabled && (
            <>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto] sm:items-center sm:gap-4">
                <div>
                  <div className="text-[13px] font-bold">Share library tagging</div>
                  <div className="field-hint mt-1 max-w-[480px]">
                    On, a tagging run hands tracks to both models at once, which is faster. Turn it off
                    if the backup is smaller or costs more: the primary then tags everything, and the
                    backup steps in only when the primary can&apos;t be reached.
                  </div>
                </div>
                <Seg
                  accent
                  value={form.llm.fallback.shareTagging ? 'on' : 'off'}
                  options={[
                    { id: 'off', label: 'Off' },
                    { id: 'on', label: 'On' },
                  ]}
                  onChange={v =>
                    setForm(f => ({ ...f, llm: { ...f.llm, fallback: { ...f.llm.fallback, shareTagging: v === 'on' } } }))
                  }
                />
              </div>

              <div className="field">
                <Label>Backup provider</Label>
                <Select
                  value={form.llm.fallback.provider}
                  onValueChange={v =>
                    setForm(f => ({ ...f, llm: { ...f.llm, fallback: { ...f.llm.fallback, provider: v } } }))
                  }
                >
                  <SelectTrigger className="max-w-[360px]" aria-label="Backup provider"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {groupProviders(data.llm?.providers || ['ollama']).map(g => (
                      <SelectGroup key={g.group}>
                        <SelectLabel>{g.label}</SelectLabel>
                        {g.ids.map(p => (
                          <SelectItem key={p} value={p}>{llmProviderLabel(p)}</SelectItem>
                        ))}
                      </SelectGroup>
                    ))}
                  </SelectContent>
                </Select>
                <div className="field-hint">
                  The provider to fall back to. Can differ from the primary, e.g.
                  primary on a self-hosted box, backup on always-on Ollama.
                </div>
              </div>

              <LlmLegFields
                leg="fallback"
                form={form}
                setForm={setForm}
                data={data}
                testBaseUrl={fallbackTestBaseUrl}
                discovery={fallbackDiscovery}
                discoveryEnabled={fallbackDiscoveryEnabled}
                savedProvider={savedLlm.fallback?.provider}
                apiKey={{
                  input: fallbackKeyInput, setInput: setFallbackKeyInput, test: fallbackKeyTest, testing: fallbackKeyTesting,
                  onTest: keyVar => testKey(keyVar, fallbackKeyInput, setFallbackKeyTesting, setFallbackKeyTest, () => setFallbackKeyInput('')),
                }}
                bearer={{
                  input: compatFallbackKeyInput, setInput: setCompatFallbackKeyInput, test: compatFallbackKeyTest, testing: compatFallbackKeyTesting,
                  onTest: () =>
                    testCompatKey(
                      compatFallbackKeyInput || '',
                      fallbackTestBaseUrl,
                      form.llm.fallback.model,
                      setCompatFallbackKeyTesting,
                      setCompatFallbackKeyTest,
                      form.llm.fallback.headers,
                      form.llm.fallback.provider,
                    ),
                }}
                discoveryRounds={form.llm.trackSelection === 'agentic' && (
                  <div className="field">
                    <Label>Discovery rounds per pick</Label>
                    <Input
                      type="number"
                      min={0}
                      max={5}
                      step={1}
                      value={form.llm.fallback.discoverySteps}
                      onChange={(e: ChangeEvent<HTMLInputElement>) =>
                        setForm(f => ({ ...f, llm: { ...f.llm, fallback: { ...f.llm.fallback, discoverySteps: Number(e.target.value) } } }))
                      }
                      placeholder="0"
                      className="max-w-[200px]"
                    />
                    <div className="field-hint">
                      The backup has its own budget. <strong>0 = auto</strong>. The DJ is told its rounds before
                      a pick starts, so with the backup enabled the station uses the <em>lower</em> of the two.
                      0&ndash;5.
                    </div>
                  </div>
                )}
              />

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto] sm:items-center sm:gap-4">
                <div>
                  <div className="text-[13px] font-bold">Backup chain-of-thought</div>
                  <div className="mt-0.5 max-w-[480px] text-[14px] leading-[1.5] text-muted">
                    {form.llm.fallback.provider === 'openai-compatible' && effectiveCompatMode(form.llm.fallback.compatibleMode, data.llm?.compatDetection?.fallback) === 'hosted'
                      ? hostedReasoningHint(form.llm.fallback.model, true)
                      : 'Whether the backup model may emit a reasoning step. Off by default, like the primary.'}
                  </div>
                </div>
                <Seg
                  accent
                  value={form.llm.fallback.reasoning ? 'on' : 'off'}
                  options={[
                    { id: 'off', label: 'Off' },
                    { id: 'on', label: 'On' },
                  ]}
                  onChange={v =>
                    setForm(f => ({ ...f, llm: { ...f.llm, fallback: { ...f.llm.fallback, reasoning: v === 'on' } } }))
                  }
                />
              </div>
              <ReasoningEffortField
                leg="fallback"
                view={{ provider: form.llm.fallback.provider, model: form.llm.fallback.model, compatibleMode: effectiveCompatMode(form.llm.fallback.compatibleMode, data.llm?.compatDetection?.fallback) }}
                on={form.llm.fallback.reasoning}
                value={form.llm.fallback.reasoningEffort}
                setForm={setForm}
              />

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto] sm:items-center sm:gap-4">
                <div>
                  <div className="text-[13px] font-bold">Swap with primary</div>
                  <div className="mt-0.5 max-w-[480px] text-[14px] leading-[1.5] text-muted">
                    {unsavedChanges
                      ? 'Save or discard your unsaved settings changes first (on any page of Settings): the swap saves straight away.'
                      : 'Make this backup the primary, and the primary the backup. Each keeps its own settings, so swapping again swaps the two back.'}
                  </div>
                </div>
                <Btn
                  tone="accent"
                  onClick={() => { void openSwap(); }}
                  disabled={unsavedChanges || busy || swapping}
                  title={unsavedChanges ? 'Unsaved changes in Settings' : undefined}
                >
                  {swapping ? 'Swapping…' : 'Swap with primary'}
                </Btn>
              </div>
            </>
          )}
        </div>
      </Card>

      <Card title="Reasoning" sub="thinking models">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto] sm:items-center sm:gap-4">
          <div>
            <div className="text-[13px] font-bold">Chain-of-thought</div>
            <div className="field-hint mt-1 max-w-[440px]">
              {form.llm.provider === 'openai-compatible' && effectiveCompatMode(form.llm.compatibleMode, data.llm?.compatDetection?.primary) === 'hosted'
                ? hostedReasoningHint(form.llm.model, false)
                : <>When off, thinking-capable models skip their internal reasoning
              step (Ollama, Qwen3, Gemini, OpenAI o-series/gpt-5, Claude,
              DeepSeek). DJ scripts and structured picks are short, so thinking
              mostly just adds latency and cost; leave it off unless your model
              needs it. On Claude and DeepSeek, structured/tool calls always skip
              thinking anyway, so the toggle only affects free-text lines there.</>}
            </div>
          </div>
          <Seg
            accent
            value={form.llm.reasoning ? 'on' : 'off'}
            options={[
              { id: 'off', label: 'Off' },
              { id: 'on', label: 'On' },
            ]}
            onChange={v => setForm(f => ({ ...f, llm: { ...f.llm, reasoning: v === 'on' } }))}
          />
        </div>
        <ReasoningEffortField
          leg="primary"
          view={{ provider: form.llm.provider, model: form.llm.model, compatibleMode: effectiveCompatMode(form.llm.compatibleMode, data.llm?.compatDetection?.primary) }}
          on={form.llm.reasoning}
          value={form.llm.reasoningEffort}
          setForm={setForm}
        />

        <div className="field mt-4">
          <Label>Max response size (tokens)</Label>
          <Input
            type="number"
            min={0}
            max={8000}
            step={500}
            value={form.llm.maxOutputTokens}
            onChange={(e: ChangeEvent<HTMLInputElement>) =>
              setForm(f => ({ ...f, llm: { ...f.llm, maxOutputTokens: Math.min(8000, Math.max(0, Number(e.target.value))) } }))
            }
            placeholder="0"
            className="max-w-[200px]"
          />
          <div className="field-hint">
            The most tokens the model may generate per response. <strong>0 = the built-in
            defaults</strong>. A value (500&ndash;8000) shrinks it, for a local model with a small
            context window where a large allowance crowds out the prompt and tool list. 1 to 499 round
            up to 500.
          </div>
        </div>
      </Card>

      {form.llm.provider === 'google' && (
        <Card title="Gemini safety filters" sub="primary model">
          <GeminiSafetyEditor
            value={form.llm.geminiSafety}
            idPrefix="primary-gemini-safety"
            onChange={(category, checked) => setForm(f => ({
              ...f, llm: { ...f.llm, geminiSafety: { ...f.llm.geminiSafety, [category]: checked } },
            }))}
          />
        </Card>
      )}

      {form.llm.fallback.enabled && form.llm.fallback.provider === 'google' && (
        <Card title="Fallback Gemini safety filters" sub="backup model">
          <GeminiSafetyEditor
            value={form.llm.fallback.geminiSafety}
            idPrefix="fallback-gemini-safety"
            onChange={(category, checked) => setForm(f => ({
              ...f,
              llm: { ...f.llm, fallback: {
                ...f.llm.fallback,
                geminiSafety: { ...f.llm.fallback.geminiSafety, [category]: checked },
              } },
            }))}
          />
        </Card>
      )}

      <Card title="Idle behaviour" sub="when no one's listening">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto] sm:items-center sm:gap-4">
          <div>
            <div className="text-[13px] font-bold">Pause DJ when empty</div>
            <div className="field-hint mt-1 max-w-[440px]">
              On, the DJ makes no LLM calls while nobody is listening. The stream plays from the auto
              playlist and the DJ resumes when someone tunes in.
            </div>
          </div>
          <Seg
            accent
            value={form.llm.pauseWhenEmpty ? 'on' : 'off'}
            options={[
              { id: 'off', label: 'Off' },
              { id: 'on', label: 'On' },
            ]}
            onChange={v => setForm(f => ({ ...f, llm: { ...f.llm, pauseWhenEmpty: v === 'on' } }))}
          />
        </div>
      </Card>

      <Card title="Daily token budget" sub="cap LLM spend per day">
        <div className="field">
          <Label>Daily token cap</Label>
          <Input
            type="number"
            min={0}
            step={10000}
            value={form.llm.dailyTokenCap}
            onChange={(e: ChangeEvent<HTMLInputElement>) =>
              setForm(f => ({ ...f, llm: { ...f.llm, dailyTokenCap: Math.max(0, Number(e.target.value)) } }))
            }
            placeholder="0"
            className="max-w-[200px]"
          />
          <div className="field-hint">
            The most tokens the DJ may spend per day (UTC). <strong>0 = unlimited</strong>
            {' '}(the default). Near the cap the DJ drops to the cheap picker and mutes optional
            segments; at the cap it stops calling the model and coasts on the auto playlist. Music never
            stops.
          </div>
        </div>

        {form.llm.dailyTokenCap > 0 && (
          <div className="field mt-4">
            <Label>Soft threshold (%)</Label>
            <Input
              type="number"
              min={0}
              max={100}
              step={5}
              value={form.llm.budgetSoftPct}
              onChange={(e: ChangeEvent<HTMLInputElement>) =>
                setForm(f => ({ ...f, llm: { ...f.llm, budgetSoftPct: Math.min(100, Math.max(0, Number(e.target.value))) } }))
              }
              placeholder="80"
              className="max-w-[200px]"
            />
            <div className="field-hint">
              At this percent of the cap the DJ goes to the cheap tier: stateless pool picks, no links,
              station IDs or weather and news. 0 or 100 skips the tier.
            </div>
          </div>
        )}

        {form.llm.dailyTokenCap > 0 && (
          <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto] sm:items-center sm:gap-4">
            <div>
              <div className="text-[13px] font-bold">Always answer requests</div>
              <div className="mt-0.5 max-w-[480px] text-[14px] leading-[1.5] text-muted">
                On, the AI DJ still answers listener requests over the cap. Off, requests over the cap
                fall back to plain library matching.
              </div>
            </div>
            <Seg
              accent
              value={form.llm.exemptRequests ? 'on' : 'off'}
              options={[
                { id: 'off', label: 'Off' },
                { id: 'on', label: 'On' },
              ]}
              onChange={v => setForm(f => ({ ...f, llm: { ...f.llm, exemptRequests: v === 'on' } }))}
            />
          </div>
        )}
      </Card>
      </Advanced>

      <SaveBar
        note={`Active model: ${data.llm?.active}. Applies to the next LLM call, no restart needed.`}
        busy={busy}
        onSave={save}
        saveLabel="Save LLM provider"
        errors={fieldErrors}
        ownedKeys={LLM_PROVIDER_FORM_KEYS}
        // All four key boxes are component-local — the panel diffs FormState
        // and cannot see them, so a pasted key alone would leave the section
        // "clean" and unmount the very button that saves it. The managed pair
        // has a Test-and-save path too; the compat pair only has this button.
        dirty={!!(
          primaryKeyInput.trim() || fallbackKeyInput.trim()
          || compatKeyInput.trim() || compatFallbackKeyInput.trim()
        )}
      />

      <V3AlertDialog
        open={swapOpen}
        onOpenChange={(o) => { if (!o && !swapping) setSwapOpen(false); }}
        title="Swap primary and backup LLM"
        description={
          <>
            <strong>{llmProviderLabel(form.llm.fallback.provider)}</strong>
            {form.llm.fallback.model ? <> / <code>{form.llm.fallback.model}</code></> : null}
            {' '}becomes the primary, and{' '}
            <strong>{llmProviderLabel(form.llm.provider)}</strong>
            {form.llm.model ? <> / <code>{form.llm.model}</code></> : null}
            {' '}the backup. Each keeps its own settings, and the change is saved at once.
          </>
        }
        details={<><SwapFitNotice fit={swapFit} /><SwapPinNotice fit={swapFit} /></>}
        confirmLabel="swap"
        cancelLabel="cancel"
        onConfirm={() => { void confirmSwap(); }}
      />

      <V3AlertDialog
        open={embedPinNotice != null}
        onOpenChange={(o) => { if (!o) setEmbedPinNotice(null); }}
        title="Embeddings kept on your library's model"
        description={embedPinNotice ? (
          <>
            Your library is embedded with <code>{embedPinNotice.model}</code> ({embedPinNotice.dim}-d
            vectors). Embeddings were following the chat provider, so switching to{' '}
            <strong>{llmProviderLabel(embedPinNotice.newProvider)}</strong> would have changed the
            embedding model too; a different model produces incompatible vectors, breaking
            library / vibe search until you re-embed every track.
            {' '}To keep search working, embeddings are now <strong>pinned</strong> to{' '}
            <code>{embedPinNotice.model}</code> (Library tagger → Embedding). Switch embeddings to
            the new provider instead? You’ll need to re-embed the whole library afterwards.
          </>
        ) : ''}
        confirmLabel="switch embeddings too"
        cancelLabel="keep pinned"
        danger
        onConfirm={() => {
          setForm(f => (f ? { ...f, embedding: { ...f.embedding, provider: '', model: '' } } : f));
          setEmbedPinNotice(null);
        }}
      />
    </>
  );
}

/** GET /settings/llm/swap/fit (controller settings/llm-swap-fit.ts, plus the
 *  route's preview of the embedding pins). */
interface SwapFit {
  agenticRoutes: string[];
  target: { provider: string; model: string };
  warnings: { check: string; detail: string }[];
  embedding?: SwapEmbeddingPreview;
}

/** The swap dialog's Library-tagger line. A pin is written once and stays:
 *  swapping back restores the two LLM legs, not the embedding leg's
 *  inheritance, so the operator is told before it happens. */
function SwapPinNotice({ fit }: { fit: SwapFit | 'error' | null }) {
  if (fit === null) return null;
  if (fit === 'error' || !fit.embedding) {
    return (
      <div className="mt-3 text-[12px] leading-[1.5] text-muted">
        Library tagger values inherited from the primary are pinned to their current values, so the
        library&rsquo;s vectors keep their model.
      </div>
    );
  }
  const { pinned, keyNotPinned } = fit.embedding;
  if (!pinned.length && !keyNotPinned) return null;
  return (
    <div role="note" className="mt-3 text-[12px] leading-[1.5]">
      {pinned.length > 0 && (
        <div>
          The Library tagger follows the primary for its {pinnedFieldNames(pinned)}. The swap
          pins {pinned.length === 1 ? 'it' : 'them'} to today&rsquo;s values so the library&rsquo;s
          vectors keep their model. Swapping back does not undo this: clear the field in Library
          tagger to follow the primary again.
        </div>
      )}
      {keyNotPinned && (
        <div className={pinned.length > 0 ? 'mt-1' : undefined}>
          The primary&rsquo;s API key is too long for the Library tagger to store, so it is not
          pinned. If embeddings stop working after the swap, set an embedding key in Library tagger.
        </div>
      )}
    </div>
  );
}

/** The swap dialog's warning: which agentic routes the incoming primary may
 *  not suit, and why. Never blocks the swap — the same engine already takes
 *  those routes on a failover. */
function SwapFitNotice({ fit }: { fit: SwapFit | 'error' | null }) {
  if (fit === null) {
    return <div className="mt-3 text-[12px] text-muted">Checking the agentic routes…</div>;
  }
  if (fit === 'error') {
    return <div className="mt-3 text-[12px] text-muted">Could not check the agentic routes against the backup.</div>;
  }
  if (!fit.warnings.length) return null;
  const who = fit.target.model || llmProviderLabel(fit.target.provider);
  return (
    <div role="note" className="mt-3 border border-[var(--warn,var(--accent))] px-3 py-2 text-[12px] leading-[1.5]">
      <div className="font-bold text-[color:var(--warn,var(--accent))]">
        {who} may not suit the agentic routes
      </div>
      <div className="mt-1">
        Agentic: {fit.agenticRoutes.join(', ')}.
      </div>
      <ul className="m-0 mt-1 list-disc pl-4">
        {fit.warnings.map(w => (
          <li key={w.check + w.detail}><strong>{w.check}</strong>: {w.detail}.</li>
        ))}
      </ul>
      <div className="mt-1 text-muted">
        The swap still goes through. These routes are set in Settings → Music selection and DJ behaviour,
        not on this page, and the backup already takes them over on a failover.
      </div>
    </div>
  );
}
