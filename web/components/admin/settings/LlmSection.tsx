'use client';

import { LLM_PROVIDER_FORM_KEYS } from './registry';

import type { ChangeEvent } from 'react';
import { useEffect, useRef, useState } from 'react';
import { notify, errorMessage } from '../../../lib/notify';
import { adminResponse } from '../../../lib/admin-query';
import { fieldAria } from '../../../lib/form';
import { useModelDiscovery } from '@/hooks/useModelDiscovery';
import { V3AlertDialog } from '../../ui/alert-dialog';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import {
  Select, SelectTrigger, SelectValue, SelectContent, SelectItem, SelectGroup, SelectLabel,
} from '../../ui/select';
import { Card, Btn, Pill, Seg } from '../ui';
import { ProviderPicker } from '../llm/ProviderPicker';
import { ModelCombobox } from '../llm/ModelCombobox';
import { LLM_ENV_VARS, groupProviders, llmProviderLabel } from '../llm/providerMeta';
import { Advanced } from './section-chrome';
import { ContextSizing } from './ContextSizing';
import { CallModelsTable } from './CallModelsTable';
import { callModelsForSave } from './call-models';
import { DjBrainFields, brainVoiceKeyOnFile, savedBrainState } from './DjBrainFields';
import {
  DJ_BRAIN_BASE_URL, DJ_BRAIN_CHAT_MODEL, brainVoiceWirable, djBrainSettingsPatch,
  isBrainRoute, isBrainVoice, isDjBrainUrl, sameBaseUrl, type DjBrainCheckResult,
} from '../../../lib/djBrain';
import { COMPAT_MODE_OPTIONS, compatDetectedNote, effectiveCompatMode, type CompatMode } from './compat-mode';
import { pinnedFieldNames, type SwapEmbeddingPreview } from './llm-swap-copy';
import {
  LLM_BODY_PARAM_PRESETS, LLM_BODY_PARAMS_MAX, bodyParamProblem, bodyParamsPayload, fillBodyParamsPreset,
  type LlmBodyParamRow, type LlmLegId,
} from './llmBodyParams';
import {
  REASONING_EFFORT_OPTIONS, hostedReasoningHint, reasoningEffortHiddenHint, reasoningEffortHint,
  reasoningEffortShown, setReasoningEffort, type ReasoningEffort, type ReasoningLegView,
} from './reasoningEffort';
import {
  SectionHeader, SaveBar, KeyStatus, KeyTestResult, KEY_HINTS, NowBanner,
  headerMap,
  type SectionProps, type LlmHeaderRow, type FormState,
} from './shared';
import {
  LLM_HEADER_NAME_RE,
  LLM_HEADER_VALUE_RE,
  LLM_HEADER_VALUE_MAX,
  LLM_HEADERS_MAX,
  type GeminiSafety,
} from '@/lib/schemas.generated';

// Provider descriptors, the cloud-key env-var map and the badge logic live in
// ./llm/providerMeta — don't redefine them here.

// Bearer typed inline (into settings.llm.keys per provider, not secrets.env), URL
// in providerBaseUrls. locca's URL may be blank: the controller falls back to
// DEFAULT_LOCCA_BASE_URL (registry.ts), mirrored here so Test connection works
// without an explicit override.
const INLINE_KEY_PROVIDERS = ['openai-compatible', 'locca'];
const LOCCA_DEFAULT_BASE_URL = 'http://host.docker.internal:8080/v1';

const GEMINI_SAFETY_LABELS: { id: keyof GeminiSafety; label: string }[] = [
  { id: 'harassment', label: 'Harassment' },
  { id: 'hateSpeech', label: 'Hate speech' },
  { id: 'sexuallyExplicit', label: 'Sexually explicit' },
  { id: 'dangerousContent', label: 'Dangerous content' },
];

function GeminiSafetyEditor({ value, onChange, idPrefix }: {
  value: GeminiSafety;
  onChange: (category: keyof GeminiSafety, checked: boolean) => void;
  idPrefix: string;
}) {
  const aria = fieldAria(idPrefix, undefined, { hasDescription: true });
  return (
    <div className="field">
      <div {...aria.labelledByProps} className="text-[13px] font-bold">Block categories</div>
      <div role="group" {...aria.groupProps} className="mt-2 flex flex-col gap-2">
        {GEMINI_SAFETY_LABELS.map(({ id, label }) => (
          <label key={id} className="flex cursor-pointer items-center gap-2 text-[13px] leading-[1.5] text-ink">
            <input
              type="checkbox"
              checked={value[id]}
              onChange={e => onChange(id, e.target.checked)}
              className="accent-[var(--accent)]"
            />
            <span>{label}</span>
          </label>
        ))}
      </div>
      <div {...aria.descriptionProps} className="field-hint mt-2">
        Checked categories block content with a medium or high probability of harm. Primary and
        fallback are set separately, and apply only when that model uses Google.
      </div>
    </div>
  );
}

// Custom request headers for an openai-compatible gateway (#1618). A row list
// rather than a map: the operator types a name one character at a time, and a
// map keyed by that name loses the row on every blank or duplicate key.
//
// Values already on file arrive redacted as the literal 'set' (getRedacted),
// and posting that back keeps the stored value — so an untouched row shows as
// "on file" and is left alone rather than being re-typed to survive a save.
export function HeaderRowsEditor({
  rows, onChange, disabled, idPrefix,
}: {
  rows: LlmHeaderRow[];
  onChange: (next: LlmHeaderRow[]) => void;
  disabled?: boolean;
  idPrefix: string;
}) {
  const setRow = (i: number, patch: Partial<LlmHeaderRow>) =>
    onChange(rows.map((r, n) => (n === i ? { ...r, ...patch } : r)));

  const problem = (r: LlmHeaderRow): string => {
    const name = (r.name || '').trim();
    const value = (r.value || '').trim();
    if (!name && !value) return '';
    if (!name) return 'Name a header';
    if (!LLM_HEADER_NAME_RE.test(name)) return 'Letters, digits and - . _ only, up to 64 chars';
    if (value === 'set') return ''; // the redaction sentinel — the real value is on file
    if (value.length > LLM_HEADER_VALUE_MAX) return `Value must be ${LLM_HEADER_VALUE_MAX} chars or fewer`;
    if (value && !LLM_HEADER_VALUE_RE.test(value)) return 'Value must be printable ASCII on a single line';
    return '';
  };

  return (
    <div className="flex flex-col gap-2">
      {rows.map((r, i) => {
        const err = problem(r);
        return (
          <div key={`${idPrefix}-${i}`} className="flex flex-col gap-1">
            <div className="flex flex-wrap items-stretch gap-2 sm:flex-nowrap">
              <Input
                value={r.name}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setRow(i, { name: e.target.value })}
                placeholder="x-my-gateway-session"
                disabled={disabled}
                aria-label="Header name"
                className="max-w-[220px]"
              />
              <Input
                value={r.value}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setRow(i, { value: e.target.value })}
                placeholder={r.value === 'set' ? '•••••• (on file)' : 'value'}
                disabled={disabled}
                aria-label="Header value"
                className="max-w-[260px]"
              />
              <Btn onClick={() => onChange(rows.filter((_, n) => n !== i))} disabled={disabled}>
                Remove
              </Btn>
            </div>
            {err && <div className="text-xs text-vermilion">{err}</div>}
          </div>
        );
      })}
      <div>
        <Btn
          onClick={() => onChange([...rows, { name: '', value: '' }])}
          disabled={disabled || rows.length >= LLM_HEADERS_MAX}
        >
          Add header
        </Btn>
      </div>
    </div>
  );
}

// One `{ key, value }` row list of request-body fields (#2296). Values that
// parse as JSON (false, 128, {"a":1}, null) are sent as JSON, anything else
// as a string. Problems are what the save would refuse, from the mirrored rule.
function BodyParamRowsEditor({ rows, onChange, idPrefix, keyPlaceholder, valuePlaceholder, addLabel }: {
  rows: LlmBodyParamRow[];
  onChange: (next: LlmBodyParamRow[]) => void;
  idPrefix: string;
  keyPlaceholder: string;
  valuePlaceholder: string;
  addLabel: string;
}) {
  const setRow = (i: number, patch: Partial<LlmBodyParamRow>) =>
    onChange(rows.map((r, n) => (n === i ? { ...r, ...patch } : r)));
  return (
    <div className="flex flex-col gap-2">
      {rows.map((r, i) => {
        const err = bodyParamProblem(r, rows);
        return (
          <div key={`${idPrefix}-${i}`} className="flex flex-col gap-1">
            <div className="flex flex-wrap items-stretch gap-2 sm:flex-nowrap">
              <Input
                value={r.key}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setRow(i, { key: e.target.value })}
                placeholder={keyPlaceholder}
                aria-label="Field name"
                className="max-w-[220px]"
              />
              <Input
                value={r.value}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setRow(i, { value: e.target.value })}
                placeholder={valuePlaceholder}
                aria-label="Field value"
                className="max-w-[260px]"
              />
              <Btn onClick={() => onChange(rows.filter((_, n) => n !== i))}>Remove</Btn>
            </div>
            {err && <div className="text-xs text-vermilion">{err}</div>}
          </div>
        );
      })}
      <div>
        <Btn onClick={() => onChange([...rows, { key: '', value: '' }])} disabled={rows.length >= LLM_BODY_PARAMS_MAX}>
          {addLabel}
        </Btn>
      </div>
    </div>
  );
}

// Both request-body lists for one leg, shown for the openai-compatible
// transport (openai-compatible, local or hosted, and locca) only.
// The Default / Low / Medium / High control under a leg's Reasoning switch
// (#2296). Shown only while reasoning is On, and only where the leg can
// express a level (reasoningEffort.ts); elsewhere a hint points at Request
// parameters when the leg has them.
function ReasoningEffortField({ leg, view, on, value, setForm }: {
  leg: LlmLegId;
  view: ReasoningLegView;
  on: boolean;
  value: ReasoningEffort;
  setForm: SectionProps['setForm'];
}) {
  if (!on) return null;
  if (!reasoningEffortShown(view)) {
    const hint = reasoningEffortHiddenHint(view);
    return hint ? <div className="field-hint mt-2 max-w-[480px]">{hint}</div> : null;
  }
  return (
    <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto] sm:items-center sm:gap-4">
      <div>
        <div className="text-[13px] font-bold">{leg === 'primary' ? 'Reasoning level' : 'Backup reasoning level'}</div>
        <div className="field-hint mt-1 max-w-[440px]">{reasoningEffortHint(view)}</div>
      </div>
      <Seg
        accent
        value={value}
        options={REASONING_EFFORT_OPTIONS.map(o => ({ id: o.id, label: o.label }))}
        onChange={v => setForm(setReasoningEffort(leg, v as ReasoningEffort))}
      />
    </div>
  );
}

function BodyParamsFields({ leg, bodyParams, toolCallBodyParams, setForm }: {
  leg: LlmLegId;
  bodyParams: LlmBodyParamRow[];
  toolCallBodyParams: LlmBodyParamRow[];
  setForm: SectionProps['setForm'];
}) {
  const setList = (list: 'bodyParams' | 'toolCallBodyParams', rows: LlmBodyParamRow[]) =>
    setForm(f => (leg === 'primary'
      ? { ...f, llm: { ...f.llm, [list]: rows } }
      : { ...f, llm: { ...f.llm, fallback: { ...f.llm.fallback, [list]: rows } } }));
  return (
    <>
      <div className="field">
        <Label>Request parameters</Label>
        <BodyParamRowsEditor
          idPrefix={`llm-${leg}-body-param`}
          rows={bodyParams}
          onChange={rows => setList('bodyParams', rows)}
          keyPlaceholder="enable_thinking"
          valuePlaceholder="false"
          addLabel="Add parameter"
        />
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {LLM_BODY_PARAM_PRESETS.map(p => (
            <Btn key={p.id} onClick={() => setForm(fillBodyParamsPreset(leg, p.id))}>
              Fill for {p.label}
            </Btn>
          ))}
        </div>
        <div className="field-hint">
          Extra fields for the body of every request to this server. SUB/WAVE&apos;s reasoning switch
          does nothing on a hosted connection, so <strong>thinking settings go here</strong> (for a
          Qwen3 on Hetzner or vLLM, <code>enable_thinking</code> = <code>false</code>; Fill adds that
          row). Values like <code>false</code>, <code>128</code> or{' '}
          <code>{'{"enable_thinking":false}'}</code> are sent as JSON. A field never replaces one
          SUB/WAVE sets, and <code>model</code>, <code>messages</code>, <code>tools</code>,{' '}
          <code>tool_choice</code> and <code>max_tokens</code> are refused. A server may accept a
          budget field and ignore it, so check{' '}
          <code>usage.completion_tokens_details.reasoning_tokens</code> in the debug log.
        </div>
      </div>
      <div className="field">
        <Label>Structured &amp; tool-call overrides</Label>
        <BodyParamRowsEditor
          idPrefix={`llm-${leg}-tool-call-param`}
          rows={toolCallBodyParams}
          onChange={rows => setList('toolCallBodyParams', rows)}
          keyPlaceholder="thinking_budget"
          valuePlaceholder="null"
          addLabel="Add override"
        />
        <div className="field-hint">
          Laid over the request parameters on picks, structured answers and every call that forces
          a tool. <strong>Put the off-switch for thinking here</strong>: a model that thinks on these
          calls truncates or is refused, and two short calls fail outright. <code>null</code> removes
          a field from these calls. DashScope&apos;s Qwen also rejects a forced tool choice while
          thinking; if picks error, set Tool choice to Auto.
        </div>
      </div>
    </>
  );
}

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
  const [primaryKeyTest, setPrimaryKeyTest] = useState<{ ok: boolean; message: string; latencyMs: number } | null>(null);
  const [primaryKeyTesting, setPrimaryKeyTesting] = useState(false);
  const [fallbackKeyTest, setFallbackKeyTest] = useState<{ ok: boolean; message: string; latencyMs: number } | null>(null);
  const [fallbackKeyTesting, setFallbackKeyTesting] = useState(false);

  useEffect(() => { setPrimaryKeyInput(''); }, [form.llm.provider]);
  useEffect(() => { setFallbackKeyInput(''); }, [form.llm.fallback.provider]);
  useEffect(() => { setPrimaryKeyTest(null); }, [form.llm.provider]);
  useEffect(() => { setFallbackKeyTest(null); }, [form.llm.fallback.provider]);

  const [compatKeyInput, setCompatKeyInput] = useState('');
  const [compatFallbackKeyInput, setCompatFallbackKeyInput] = useState('');
  const [compatKeyTest, setCompatKeyTest] = useState<{ ok: boolean; message: string; latencyMs: number } | null>(null);
  const [compatFallbackKeyTest, setCompatFallbackKeyTest] = useState<{ ok: boolean; message: string; latencyMs: number } | null>(null);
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

  const saveKey = async (envVar: string, value: string): Promise<boolean> => {
    if (!value.trim()) return true;
    try {
      const r = await adminResponse(adminFetch, '/settings/secrets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [envVar]: value.trim() }),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({})) as { error?: string };
        notify.err(j.error || `Key save failed (${r.status})`);
        return false;
      }
      return true;
    } catch (e) {
      notify.err(errorMessage(e));
      return false;
    }
  };

  const testKey = async (
    envVar: string,
    value: string,
    setTesting: (v: boolean) => void,
    setResult: (r: { ok: boolean; message: string; latencyMs: number } | null) => void,
    clearInput?: () => void,
  ) => {
    const hasTyped = !!value.trim();
    if (!hasTyped && !data.env?.[envVar]) return;
    setTesting(true);
    setResult(null);
    try {
      const r = await adminResponse(adminFetch, '/settings/secrets/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: envVar, value: value.trim() }),
      });
      const j = await r.json() as { ok: boolean; message: string; latencyMs: number };
      setResult(j);
      if (j.ok && hasTyped) {
        const saved = await saveKey(envVar, value);
        if (saved) { notify.ok('Key verified and saved'); clearInput?.(); refresh(); }
      } else if (j.ok) {
        notify.ok('Key verified (on file)');
      }
    } catch (e) {
      setResult({ ok: false, message: errorMessage(e), latencyMs: 0 });
    } finally {
      setTesting(false);
    }
  };

  const testCompatKey = async (
    apiKey: string,
    baseUrl: string,
    model: string,
    setTesting: (v: boolean) => void,
    setResult: (r: { ok: boolean; message: string; latencyMs: number } | null) => void,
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
      const j = await r.json() as { ok: boolean; message: string; latencyMs: number };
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
      const ok = await saveKey(primaryKeyVar, primaryKeyInput);
      if (ok) { notify.ok('API key saved'); setPrimaryKeyInput(''); refresh(); }
    }
    const fallbackKeyVar = LLM_ENV_VARS[activeFallbackProvider];
    if (fallbackKeyVar && fallbackKeyInput.trim()) {
      const ok = await saveKey(fallbackKeyVar, fallbackKeyInput);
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

          {form.llm.provider === 'ollama' && (
            <div className="field">
              <Label>Ollama server URL</Label>
              <Input
                value={form.llm.ollamaUrl}
                onChange={(e: ChangeEvent<HTMLInputElement>) =>
                  setForm(f => ({ ...f, llm: { ...f.llm, ollamaUrl: e.target.value } }))
                }
                placeholder="http://localhost:11434"
                className="max-w-[360px]"
              />
              <div className="field-hint">
                Where the Ollama server runs. Leave blank for the default
                (<code>http://localhost:11434</code>).
              </div>
            </div>
          )}

          {form.llm.provider === 'ollama' && (
            <div className="field">
              <Label>Context window (num_ctx)</Label>
              <Input
                type="number"
                min={0}
                step={1024}
                value={form.llm.numCtx}
                onChange={(e: ChangeEvent<HTMLInputElement>) =>
                  setForm(f => ({ ...f, llm: { ...f.llm, numCtx: Number(e.target.value) } }))
                }
                placeholder="16384"
                className="max-w-[200px]"
              />
              <div className="field-hint">
                Context tokens for <strong>local</strong> Ollama models. Ollama&apos;s default of 4096
                truncates the DJ agent&apos;s prompt, and the pick fails (&ldquo;agent did not call the done
                tool&rdquo;). 16384 suits a 7&ndash;9B model on a 12GB GPU; raise it for reasoning models,
                lower it on tight VRAM. 0 uses Ollama&apos;s default. Ignored for cloud models
                (<code>:cloud</code> or <code>-cloud</code>) and ollama.com.
              </div>
              <ContextSizing
                adminFetch={adminFetch}
                numCtx={form.llm.numCtx}
                onUse={tokens => setForm(f => ({ ...f, llm: { ...f.llm, numCtx: tokens } }))}
              />
            </div>
          )}

          {form.llm.provider === 'openai-compatible' && (
            <div className="field">
              <Label>Server base URL</Label>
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
              <Input
                value={form.llm.providerBaseUrls['openai-compatible'] ?? ''}
                onChange={(e: ChangeEvent<HTMLInputElement>) =>
                  setForm(f => ({ ...f, llm: { ...f.llm, providerBaseUrls: { ...f.llm.providerBaseUrls, 'openai-compatible': e.target.value } } }))
                }
                placeholder="http://192.168.1.101:8080/v1"
                className="max-w-[360px]"
              />
              <div className="field-hint">
                Include the <code>/v1</code> suffix. For Azure, enter
                <code> https://YOUR-RESOURCE.openai.azure.com/openai/v1</code>,
                then add an <code>api-key</code> custom header below and enter the
                deployment name as the model. The Atlas preset fills its URL;
                enter your key in the Bearer token field. The Mistral preset
                fills <code>https://api.mistral.ai/v1</code>; enter your Mistral
                API key in the Bearer token field. The URL must be
                reachable from the controller container. A preset clears the
                previous custom headers and saved compatible-provider Bearer
                token on Save; primary and backup share that token.
              </div>
            </div>
          )}

          {form.llm.provider === 'openai-compatible' && (
            <div className="field">
              <Label>API behavior</Label>
              <Seg value={form.llm.compatibleMode}
                options={COMPAT_MODE_OPTIONS}
                onChange={v => setForm(f => ({ ...f, llm: { ...f.llm, compatibleMode: v as CompatMode } }))} />
              <div className="field-hint">
                Auto-detect asks the server what it is: llama.cpp, LM Studio, vLLM or Ollama run as local;
                a cloud model or public API runs as hosted; anything unclear stays local. Hosted uses native
                structured output and leaves sampling and reasoning to the service.
                {compatDetectedNote(form.llm.compatibleMode, data.llm?.compatDetection?.primary)}
              </div>
            </div>
          )}

          {form.llm.provider === 'locca' && (
            <div className="field">
              <Label>locca server base URL</Label>
              <Input
                value={form.llm.providerBaseUrls['locca'] ?? ''}
                onChange={(e: ChangeEvent<HTMLInputElement>) =>
                  setForm(f => ({ ...f, llm: { ...f.llm, providerBaseUrls: { ...f.llm.providerBaseUrls, locca: e.target.value } } }))
                }
                placeholder="http://host.docker.internal:8080/v1"
                className="max-w-[360px]"
              />
              <div className="field-hint">
                Leave blank to use the locca server on the host
                (<code>http://host.docker.internal:8080/v1</code>). Override only
                for a non-default port or a remote host. Bring a model up with{' '}
                <code>locca serve &lt;model&gt; --yes</code>; the model id below is
                what locca reports at <code>/v1/models</code>.{' '}
                <a
                  href="https://github.com/perminder-klair/locca"
                  target="_blank"
                  rel="noreferrer"
                  className="font-bold text-vermilion underline decoration-[1.5px] underline-offset-2"
                >
                  locca on GitHub ↗
                </a>
              </div>
            </div>
          )}

          {INLINE_KEY_PROVIDERS.includes(form.llm.provider) && (
            <>
              <div className="field">
                <Label>Bearer token</Label>
                <div className="flex flex-wrap items-stretch gap-2 sm:flex-nowrap">
                  <Input
                    type="password"
                    autoComplete="off"
                    value={compatKeyInput}
                    onChange={(e: ChangeEvent<HTMLInputElement>) => setCompatKeyInput(e.target.value)}
                    placeholder={(data.values?.llm as { keys?: Record<string, unknown> })?.keys?.[form.llm.provider] === 'set' ? '•••••• (on file)' : 'Bearer token (optional)'}
                    className="max-w-[360px]"
                  />
                  <Btn
                    onClick={() =>
                      testCompatKey(
                        compatKeyInput || '',
                        primaryTestBaseUrl,
                        form.llm.model,
                        setCompatKeyTesting,
                        setCompatKeyTest,
                        form.llm.headers,
                        form.llm.provider,
                      )
                    }
                    disabled={compatKeyTesting || !primaryTestBaseUrl.trim()}
                  >
                    {compatKeyTesting ? 'Testing…' : 'Test connection'}
                  </Btn>
                </div>
                <div className="field-hint">
                  Only if the server requires bearer authentication (llama.cpp <code>--api-key</code>).
                  Saved to <code>settings.json</code>.
                </div>
              </div>
              {compatKeyTest && <KeyTestResult result={compatKeyTest} />}
            </>
          )}

          {INLINE_KEY_PROVIDERS.includes(form.llm.provider) && (
            <div className="field">
              <Label>Custom request headers</Label>
              <HeaderRowsEditor
                idPrefix="llm-primary-header"
                rows={form.llm.headers}
                onChange={rows => setForm(f => ({ ...f, llm: { ...f.llm, headers: rows } }))}
              />
              <div className="field-hint">
                Sent on every request, on top of the bearer token. Only for gateways that route on their
                own header: OpenCode Zen Go needs <code>x-opencode-session</code>, any stable opaque value.
                Values are hidden once saved; a row showing <code>•••••• (on file)</code> keeps its value
                unless you retype it, and clearing or removing a row drops the header.
              </div>
            </div>
          )}

          {INLINE_KEY_PROVIDERS.includes(form.llm.provider) && (
            <BodyParamsFields
              leg="primary"
              bodyParams={form.llm.bodyParams}
              toolCallBodyParams={form.llm.toolCallBodyParams}
              setForm={setForm}
            />
          )}

          {(form.llm.provider === 'locca' || (form.llm.provider === 'openai-compatible' && effectiveCompatMode(form.llm.compatibleMode, data.llm?.compatDetection?.primary) === 'local')) && (
            <div className="field">
              <Label>Repetition penalty (repeat_penalty)</Label>
              <Input
                type="number"
                min={1}
                max={2}
                step={0.05}
                value={form.llm.repeatPenalty}
                onChange={(e: ChangeEvent<HTMLInputElement>) =>
                  setForm(f => ({ ...f, llm: { ...f.llm, repeatPenalty: Number(e.target.value) } }))
                }
                placeholder="1.15"
                className="max-w-[200px]"
              />
              <div className="field-hint">
                Repetition penalty for the local server (llama.cpp, vLLM, LM Studio). llama.cpp&apos;s
                default of <code>1.0</code> is off, which lets the picker loop on a token block and never
                finish. <strong>1.15</strong> is a sound floor; go toward 1.25 if a model still loops.{' '}
                <code>1.0</code> disables it, for a vLLM server that rejects <code>repeat_penalty</code>
                (it calls it <code>repetition_penalty</code>).
              </div>
            </div>
          )}

          {LLM_ENV_VARS[form.llm.provider] && (() => {
            const keyVar = LLM_ENV_VARS[form.llm.provider]!;
            return (
              <>
                <div className="field">
                  <Label>{llmProviderLabel(form.llm.provider)} API key</Label>
                  <div className="flex flex-wrap items-stretch gap-2 sm:flex-nowrap">
                    <Input
                      type="password"
                      autoComplete="off"
                      value={primaryKeyInput}
                      placeholder={data.env?.[keyVar] ? '•••••• (on file)' : (KEY_HINTS[keyVar] ?? '')}
                      onChange={(e: ChangeEvent<HTMLInputElement>) => setPrimaryKeyInput(e.target.value)}
                      className="max-w-[360px]"
                    />
                    <Btn
                      onClick={() => testKey(keyVar, primaryKeyInput, setPrimaryKeyTesting, setPrimaryKeyTest, () => setPrimaryKeyInput(''))}
                      disabled={primaryKeyTesting || (!primaryKeyInput.trim() && !data.env?.[keyVar])}
                    >
                      {primaryKeyTesting ? 'Testing…' : 'Test key'}
                    </Btn>
                  </div>
                  <div className="field-hint">
                    Stored in <code>state/secrets.env</code>, takes effect immediately. Leave blank to keep the existing key.
                  </div>
                  {keyVar === 'OPENAI_API_KEY' && (
                    <div className="field-hint">
                      This key is shared across LLM and Cloud TTS.
                    </div>
                  )}
                </div>
                {primaryKeyTest && <KeyTestResult result={primaryKeyTest} />}
              </>
            );
          })()}

          <div className="field">
            <Label>Model</Label>
            <div className="flex flex-wrap items-stretch gap-2 sm:flex-nowrap">
              {primaryDiscovery.models.length > 0 ? (
                <ModelCombobox
                  allowCustom
                  models={primaryDiscovery.models}
                  value={form.llm.model}
                  onChange={v => setForm(f => ({ ...f, llm: { ...f.llm, model: v } }))}
                  placeholder="Select a model"
                />
              ) : (
                <Input
                  value={form.llm.model}
                  onChange={(e: ChangeEvent<HTMLInputElement>) =>
                    setForm(f => ({ ...f, llm: { ...f.llm, model: e.target.value } }))
                  }
                  disabled={!primaryDiscoveryEnabled && form.llm.provider !== 'ollama'}
                  placeholder={
                    !primaryDiscoveryEnabled
                      ? (form.llm.provider === 'openai-compatible' ? 'Set a base URL first' : 'Set an API key above to discover and select a model')
                      : form.llm.provider === 'ollama'
                        ? 'nemotron-3-super:cloud'
                        : form.llm.provider === 'deepseek'
                          ? 'deepseek-v4-flash'
                          : form.llm.provider === 'openai-compatible' || form.llm.provider === 'locca'
                            ? 'Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf'
                            : 'model id'
                  }
                  className="max-w-[360px]"
                />
              )}
              {primaryDiscovery.loading
                ? <span className="animate-pulse text-[11px] whitespace-nowrap text-muted">discovering…</span>
                : primaryDiscoveryEnabled && (
                  <Btn onClick={primaryDiscovery.refresh} title="Refresh model list">↻</Btn>
                )
              }
            </div>
            <div className="field-hint">
              {primaryDiscovery.models.length > 0
                ? `${primaryDiscovery.models.length} model${primaryDiscovery.models.length !== 1 ? 's' : ''} discovered. Pick one or enter a model ID.`
                : !primaryDiscoveryEnabled
                  ? (form.llm.provider === 'openai-compatible'
                      ? 'Set a base URL above to discover available models.'
                      : 'Set an API key above to discover and select a model.')
                  : primaryDiscovery.error
                    ? `Discovery failed: ${primaryDiscovery.error}. Type a model ID manually.`
                    : primaryDiscovery.loading
                      ? 'Discovering models…'
                      : 'No models discovered. Type a model ID manually.'}
            </div>
            <CallModelsTable
              leg="main"
              legModel={form.llm.model}
              models={primaryDiscovery.models}
              value={form.llm.callModels}
              onChange={callModels => setForm(f => ({ ...f, llm: { ...f.llm, callModels } }))}
              on={form.llm.callRouting}
              onToggle={callRouting => setForm(f => ({ ...f, llm: { ...f.llm, callRouting } }))}
              provider={form.llm.provider}
              savedProvider={savedLlm.provider}
            />
          </div>

          {primaryKeyVar && (
            <KeyStatus envVar={primaryKeyVar} present={!!data.env?.[primaryKeyVar]} />
          )}

          {form.llm.provider === 'openai-compatible' && (
            <div className="field">
              <Label>Forced tool calls</Label>
              <Seg
                accent
                value={form.llm.toolChoice === 'auto' ? 'auto' : 'required'}
                options={[
                  { id: 'required', label: 'Required' },
                  { id: 'auto', label: 'Auto' },
                ]}
                onChange={v => setForm(f => ({ ...f, llm: { ...f.llm, toolChoice: v } }))}
              />
              <div className="field-hint">
                How the picker forces a structured pick. <code>Required</code> (default) sends{' '}
                <code>tool_choice:&quot;required&quot;</code>, the reliable path for local models. Use{' '}
                <code>Auto</code> only if your server <strong>crashes</strong> on a tool call, as some newer
                vLLM images do (Intel/XPU builds). On <code>Auto</code> a capable model still calls the tool,
                and a miss falls back to the stateless picker. Claude Sonnet 5.5, Opus 5.5 and Fable 5 refuse
                forced tool calls, so they always run on <code>Auto</code>.
              </div>
            </div>
          )}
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

              {form.llm.fallback.provider === 'ollama' && (
                <div className="field">
                  <Label>Backup Ollama server URL</Label>
                  <Input
                    value={form.llm.fallback.ollamaUrl}
                    onChange={(e: ChangeEvent<HTMLInputElement>) =>
                      setForm(f => ({ ...f, llm: { ...f.llm, fallback: { ...f.llm.fallback, ollamaUrl: e.target.value } } }))
                    }
                    placeholder="http://localhost:11434"
                    className="max-w-[360px]"
                  />
                  <div className="field-hint">
                    Where the backup Ollama server runs. Leave blank for the
                    default (<code>http://localhost:11434</code>).
                  </div>
                </div>
              )}

              {form.llm.fallback.provider === 'ollama' && (
                <div className="field">
                  <Label>Backup context window (num_ctx)</Label>
                  <Input
                    type="number"
                    min={0}
                    step={1024}
                    value={form.llm.fallback.numCtx}
                    onChange={(e: ChangeEvent<HTMLInputElement>) =>
                      setForm(f => ({ ...f, llm: { ...f.llm, fallback: { ...f.llm.fallback, numCtx: Number(e.target.value) } } }))
                    }
                    placeholder="16384"
                    className="max-w-[200px]"
                  />
                  <div className="field-hint">
                    Tokens of context for a <strong>local</strong> backup Ollama
                    model. Set 0 for Ollama&apos;s default. Ignored for cloud
                    models (<code>:cloud</code> or <code>-cloud</code>) and for
                    ollama.com.
                  </div>
                </div>
              )}

              {form.llm.fallback.provider === 'openai-compatible' && (
                <div className="field">
                  <Label>Backup server base URL</Label>
                  <Input
                    value={form.llm.fallback.providerBaseUrls['openai-compatible'] ?? ''}
                    onChange={(e: ChangeEvent<HTMLInputElement>) =>
                      setForm(f => ({ ...f, llm: { ...f.llm, fallback: { ...f.llm.fallback, providerBaseUrls: { ...f.llm.fallback.providerBaseUrls, 'openai-compatible': e.target.value } } } }))
                    }
                    placeholder="http://192.168.1.101:8080/v1"
                    className="max-w-[360px]"
                  />
                  <div className="field-hint">
                    OpenAI-compatible server URL including the <code>/v1</code>
                    suffix, required for this provider.
                  </div>
                </div>
              )}

              {form.llm.fallback.provider === 'openai-compatible' && (
                <div className="field">
                  <Label>Backup API behavior</Label>
                  <Seg value={form.llm.fallback.compatibleMode}
                    options={COMPAT_MODE_OPTIONS}
                    onChange={v => setForm(f => ({ ...f, llm: { ...f.llm, fallback: { ...f.llm.fallback, compatibleMode: v as CompatMode } } }))} />
                  <div className="field-hint">
                    {compatDetectedNote(form.llm.fallback.compatibleMode, data.llm?.compatDetection?.fallback)}
                  </div>
                </div>
              )}

              {form.llm.fallback.provider === 'locca' && (
                <div className="field">
                  <Label>Backup locca server base URL</Label>
                  <Input
                    value={form.llm.fallback.providerBaseUrls['locca'] ?? ''}
                    onChange={(e: ChangeEvent<HTMLInputElement>) =>
                      setForm(f => ({ ...f, llm: { ...f.llm, fallback: { ...f.llm.fallback, providerBaseUrls: { ...f.llm.fallback.providerBaseUrls, locca: e.target.value } } } }))
                    }
                    placeholder="http://host.docker.internal:8080/v1"
                    className="max-w-[360px]"
                  />
                  <div className="field-hint">
                    Leave blank to use the locca server on the host
                    (<code>http://host.docker.internal:8080/v1</code>). Override only
                    for a non-default port or a remote host.
                  </div>
                </div>
              )}

              {INLINE_KEY_PROVIDERS.includes(form.llm.fallback.provider) && (
                <>
                  <div className="field">
                    <Label>Bearer token</Label>
                    <div className="flex flex-wrap items-stretch gap-2 sm:flex-nowrap">
                      <Input
                        type="password"
                        autoComplete="off"
                        value={compatFallbackKeyInput}
                        onChange={(e: ChangeEvent<HTMLInputElement>) => setCompatFallbackKeyInput(e.target.value)}
                        placeholder={(data.values?.llm as { keys?: Record<string, unknown> })?.keys?.[form.llm.fallback.provider] === 'set' ? '•••••• (on file)' : 'Bearer token (optional)'}
                        className="max-w-[360px]"
                      />
                      <Btn
                        onClick={() =>
                          testCompatKey(
                            compatFallbackKeyInput || '',
                            fallbackTestBaseUrl,
                            form.llm.fallback.model,
                            setCompatFallbackKeyTesting,
                            setCompatFallbackKeyTest,
                            form.llm.fallback.headers,
                            form.llm.fallback.provider,
                          )
                        }
                        disabled={compatFallbackKeyTesting || !fallbackTestBaseUrl.trim()}
                      >
                        {compatFallbackKeyTesting ? 'Testing…' : 'Test connection'}
                      </Btn>
                    </div>
                    <div className="field-hint">
                      Optional: only needed when the backup server requires bearer
                      authentication. Saved to <code>settings.json</code>, takes effect on
                      next save.
                    </div>
                  </div>
                  {compatFallbackKeyTest && <KeyTestResult result={compatFallbackKeyTest} />}
                  <div className="field">
                    <Label>Custom request headers</Label>
                    <HeaderRowsEditor
                      idPrefix="llm-fallback-header"
                      rows={form.llm.fallback.headers}
                      onChange={rows => setForm(f => ({ ...f, llm: { ...f.llm, fallback: { ...f.llm.fallback, headers: rows } } }))}
                    />
                    <div className="field-hint">
                      Per-leg, like the base URL: the backup may be a different
                      gateway with its own routing header. Same rules as the
                      primary leg above.
                    </div>
                  </div>
                </>
              )}

              {INLINE_KEY_PROVIDERS.includes(form.llm.fallback.provider) && (
                <BodyParamsFields
                  leg="fallback"
                  bodyParams={form.llm.fallback.bodyParams}
                  toolCallBodyParams={form.llm.fallback.toolCallBodyParams}
                  setForm={setForm}
                />
              )}

              {(form.llm.fallback.provider === 'locca' || (form.llm.fallback.provider === 'openai-compatible' && effectiveCompatMode(form.llm.fallback.compatibleMode, data.llm?.compatDetection?.fallback) === 'local')) && (
                <div className="field">
                  <Label>Repetition penalty (repeat_penalty)</Label>
                  <Input
                    type="number"
                    min={1}
                    max={2}
                    step={0.05}
                    value={form.llm.fallback.repeatPenalty}
                    onChange={(e: ChangeEvent<HTMLInputElement>) =>
                      setForm(f => ({ ...f, llm: { ...f.llm, fallback: { ...f.llm.fallback, repeatPenalty: Number(e.target.value) } } }))
                    }
                    placeholder="1.15"
                    className="max-w-[200px]"
                  />
                  <div className="field-hint">
                    Repetition penalty for the backup local server. <strong>1.15</strong>{' '}
                    is a sound floor; <code>1.0</code> disables it.
                  </div>
                </div>
              )}

              {form.llm.trackSelection === 'agentic' && (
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

              {LLM_ENV_VARS[form.llm.fallback.provider] && (() => {
                const keyVar = LLM_ENV_VARS[form.llm.fallback.provider]!;
                return (
                  <>
                    <div className="field">
                      <Label>{llmProviderLabel(form.llm.fallback.provider)} API key</Label>
                      <div className="flex flex-wrap items-stretch gap-2 sm:flex-nowrap">
                        <Input
                          type="password"
                          autoComplete="off"
                          value={fallbackKeyInput}
                          placeholder={data.env?.[keyVar] ? '•••••• (on file)' : (KEY_HINTS[keyVar] ?? '')}
                          onChange={(e: ChangeEvent<HTMLInputElement>) => setFallbackKeyInput(e.target.value)}
                          className="max-w-[360px]"
                        />
                        <Btn
                          onClick={() => testKey(keyVar, fallbackKeyInput, setFallbackKeyTesting, setFallbackKeyTest, () => setFallbackKeyInput(''))}
                          disabled={fallbackKeyTesting || (!fallbackKeyInput.trim() && !data.env?.[keyVar])}
                        >
                          {fallbackKeyTesting ? 'Testing…' : 'Test key'}
                        </Btn>
                      </div>
                      <div className="field-hint">
                        Stored in <code>state/secrets.env</code>, takes effect immediately. Leave blank to keep the existing key.
                      </div>
                    </div>
                    {fallbackKeyTest && <KeyTestResult result={fallbackKeyTest} />}
                  </>
                );
              })()}

              <div className="field">
                <Label>Backup model</Label>
                <div className="flex flex-wrap items-stretch gap-2 sm:flex-nowrap">
                  {fallbackDiscovery.models.length > 0 ? (
                    <ModelCombobox
                      allowCustom
                      models={fallbackDiscovery.models}
                      value={form.llm.fallback.model}
                      onChange={v => setForm(f => ({ ...f, llm: { ...f.llm, fallback: { ...f.llm.fallback, model: v } } }))}
                      placeholder="Select a model"
                    />
                  ) : (
                    <Input
                      value={form.llm.fallback.model}
                      onChange={(e: ChangeEvent<HTMLInputElement>) =>
                        setForm(f => ({ ...f, llm: { ...f.llm, fallback: { ...f.llm.fallback, model: e.target.value } } }))
                      }
                      disabled={!fallbackDiscoveryEnabled && form.llm.fallback.provider !== 'ollama'}
                      placeholder={
                        !fallbackDiscoveryEnabled
                          ? (form.llm.fallback.provider === 'openai-compatible' ? 'Set a base URL first' : 'Set an API key above to discover and select a model')
                          : form.llm.fallback.provider === 'ollama'
                            ? 'llama3.2:3b'
                            : form.llm.fallback.provider === 'deepseek'
                              ? 'deepseek-chat'
                              : form.llm.fallback.provider === 'openai-compatible' || form.llm.fallback.provider === 'locca'
                                ? 'Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf'
                                : 'model id'
                      }
                      className="max-w-[360px]"
                    />
                  )}
                  {fallbackDiscovery.loading
                    ? <span className="animate-pulse text-[11px] whitespace-nowrap text-muted">discovering…</span>
                    : fallbackDiscoveryEnabled && (
                      <Btn onClick={fallbackDiscovery.refresh} title="Refresh model list">↻</Btn>
                    )
                  }
                </div>
                <div className="field-hint">
                  {fallbackDiscovery.models.length > 0
                    ? `${fallbackDiscovery.models.length} model${fallbackDiscovery.models.length !== 1 ? 's' : ''} discovered. Pick one or enter a model ID.`
                    : !fallbackDiscoveryEnabled
                      ? (form.llm.fallback.provider === 'openai-compatible'
                          ? 'Set a base URL above to discover available models.'
                          : 'Set an API key above to discover and select a model.')
                      : fallbackDiscovery.error
                        ? `Discovery failed: ${fallbackDiscovery.error}. Type a model ID manually.`
                        : fallbackDiscovery.loading
                          ? 'Discovering models…'
                          : 'No models discovered. Type a model ID manually.'}
                </div>
                <CallModelsTable
                  leg="backup"
                  legModel={form.llm.fallback.model}
                  models={fallbackDiscovery.models}
                  value={form.llm.fallback.callModels}
                  onChange={callModels => setForm(f => ({ ...f, llm: { ...f.llm, fallback: { ...f.llm.fallback, callModels } } }))}
                  on={form.llm.fallback.callRouting}
                  onToggle={callRouting => setForm(f => ({ ...f, llm: { ...f.llm, fallback: { ...f.llm.fallback, callRouting } } }))}
                  provider={form.llm.fallback.provider}
                  savedProvider={savedLlm.fallback?.provider}
                />
              </div>

              {fallbackKeyVar && (
                <KeyStatus envVar={fallbackKeyVar} present={!!data.env?.[fallbackKeyVar]} />
              )}

              {form.llm.fallback.provider === 'openai-compatible' && (
                <div className="field">
                  <Label>Backup forced tool calls</Label>
                  <Seg
                    accent
                    value={form.llm.fallback.toolChoice === 'auto' ? 'auto' : 'required'}
                    options={[
                      { id: 'required', label: 'Required' },
                      { id: 'auto', label: 'Auto' },
                    ]}
                    onChange={v =>
                      setForm(f => ({ ...f, llm: { ...f.llm, fallback: { ...f.llm.fallback, toolChoice: v } } }))
                    }
                  />
                  <div className="field-hint">
                    As for the primary: <code>Required</code>{' '}
                    (default) is the reliable path for local models; use <code>Auto</code> only if this
                    backup&rsquo;s server crashes on a tool call. It moves with the leg when you swap.
                  </div>
                </div>
              )}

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
