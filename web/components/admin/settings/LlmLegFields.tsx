'use client';

// The connection fields one LLM leg shows, from the server URL down to forced
// tool calls: the same run in the Provider card (the primary) and the
// Fallback card (the backup). Each leg keeps its own settings, so every field
// reads and writes only its own leg (`leg`), and each leg keeps its own words
// (LEG_COPY). What only one leg has arrives from LlmSection: the primary's
// URL presets and num_ctx sizing, the backup's discovery rounds. Everything
// around the run stays in each card: the primary's banner, DJ Brain source and
// provider picker, the backup's switches, provider list, reasoning and swap.
//
// The key boxes' state stays in LlmSection, because its save() posts them.

import type { ChangeEvent, ReactNode } from 'react';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { Btn, Seg } from '../ui';
import { ModelCombobox } from '../llm/ModelCombobox';
import { LLM_ENV_VARS, llmProviderLabel } from '../llm/providerMeta';
import type { useModelDiscovery } from '@/hooks/useModelDiscovery';
import { CallModelsTable } from './CallModelsTable';
import { COMPAT_MODE_OPTIONS, compatDetectedNote, effectiveCompatMode, type CompatMode } from './compat-mode';
import { BodyParamsFields, HeaderRowsEditor } from './llm-fields';
import type { LlmLegId } from './llmBodyParams';
import type { KeyTestReply } from './secrets';
import {
  KeyStatus, KeyTestResult, KEY_HINTS,
  type FormState, type FormUpdater, type LlmFallbackForm, type SectionProps,
} from './shared';

// Bearer typed inline (into settings.llm.keys per provider, not secrets.env), URL
// in providerBaseUrls. locca's URL may be blank: the controller falls back to
// DEFAULT_LOCCA_BASE_URL (registry.ts), mirrored here so Test connection works
// without an explicit override.
export const INLINE_KEY_PROVIDERS = ['openai-compatible', 'locca'];
export const LOCCA_DEFAULT_BASE_URL = 'http://host.docker.internal:8080/v1';

/** The fields both legs carry: `form.llm` for the primary, `form.llm.fallback`
 *  for the backup. */
type LlmLegForm = Omit<LlmFallbackForm, 'enabled' | 'shareTagging'>;

const legOf = (form: FormState, leg: LlmLegId): LlmLegForm =>
  (leg === 'primary' ? form.llm : form.llm.fallback);

/** A FormState update to one leg, computed from that leg as it stands. */
function patchLeg(leg: LlmLegId, patch: (cur: LlmLegForm) => Partial<LlmLegForm>) {
  return (f: FormState): FormState => (leg === 'primary'
    ? { ...f, llm: { ...f.llm, ...patch(f.llm) } }
    : { ...f, llm: { ...f.llm, fallback: { ...f.llm.fallback, ...patch(f.llm.fallback) } } });
}

/** The words that differ between the two legs. The primary's hints explain a
 *  field; the backup's mostly point back at the primary. */
interface LegCopy {
  ollamaUrlLabel: string;
  ollamaUrlHint: ReactNode;
  numCtxLabel: string;
  numCtxHint: ReactNode;
  baseUrlLabel: string;
  baseUrlHint: ReactNode;
  apiBehaviorLabel: string;
  /** Shown before the detection note; the backup has only the note. */
  apiBehaviorHint?: ReactNode;
  loccaUrlLabel: string;
  loccaUrlHint: ReactNode;
  bearerHint: ReactNode;
  headersHint: ReactNode;
  repeatPenaltyHint: ReactNode;
  /** Under an OPENAI_API_KEY box; the backup says nothing. */
  openAiKeyNote?: ReactNode;
  modelLabel: string;
  ollamaModelPlaceholder: string;
  deepseekModelPlaceholder: string;
  forcedToolCallsLabel: string;
  forcedToolCallsHint: ReactNode;
}

const LEG_COPY: Record<LlmLegId, LegCopy> = {
  primary: {
    ollamaUrlLabel: 'Ollama server URL',
    ollamaUrlHint: <>
      Where the Ollama server runs. Leave blank for the default
      (<code>http://localhost:11434</code>).
    </>,
    numCtxLabel: 'Context window (num_ctx)',
    numCtxHint: <>
      Context tokens for <strong>local</strong> Ollama models. Ollama&apos;s default of 4096
      truncates the DJ agent&apos;s prompt, and the pick fails (&ldquo;agent did not call the done
      tool&rdquo;). 16384 suits a 7&ndash;9B model on a 12GB GPU; raise it for reasoning models,
      lower it on tight VRAM. 0 uses Ollama&apos;s default. Ignored for cloud models
      (<code>:cloud</code> or <code>-cloud</code>) and ollama.com.
    </>,
    baseUrlLabel: 'Server base URL',
    baseUrlHint: <>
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
    </>,
    apiBehaviorLabel: 'API behavior',
    apiBehaviorHint: <>
      Auto-detect asks the server what it is: llama.cpp, LM Studio, vLLM or Ollama run as local;
      a cloud model or public API runs as hosted; anything unclear stays local. Hosted uses native
      structured output and leaves sampling and reasoning to the service.
    </>,
    loccaUrlLabel: 'locca server base URL',
    loccaUrlHint: <>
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
    </>,
    bearerHint: <>
      Only if the server requires bearer authentication (llama.cpp <code>--api-key</code>).
      Saved to <code>settings.json</code>.
    </>,
    headersHint: <>
      Sent on every request, on top of the bearer token. Only for gateways that route on their
      own header: OpenCode Zen Go needs <code>x-opencode-session</code>, any stable opaque value.
      Values are hidden once saved; a row showing <code>•••••• (on file)</code> keeps its value
      unless you retype it, and clearing or removing a row drops the header.
    </>,
    repeatPenaltyHint: <>
      Repetition penalty for the local server (llama.cpp, vLLM, LM Studio). llama.cpp&apos;s
      default of <code>1.0</code> is off, which lets the picker loop on a token block and never
      finish. <strong>1.15</strong> is a sound floor; go toward 1.25 if a model still loops.{' '}
      <code>1.0</code> disables it, for a vLLM server that rejects <code>repeat_penalty</code>
      (it calls it <code>repetition_penalty</code>).
    </>,
    openAiKeyNote: <>
      This key is shared across LLM and Cloud TTS.
    </>,
    modelLabel: 'Model',
    ollamaModelPlaceholder: 'nemotron-3-super:cloud',
    deepseekModelPlaceholder: 'deepseek-v4-flash',
    forcedToolCallsLabel: 'Forced tool calls',
    forcedToolCallsHint: <>
      How the picker forces a structured pick. <code>Required</code> (default) sends{' '}
      <code>tool_choice:&quot;required&quot;</code>, the reliable path for local models. Use{' '}
      <code>Auto</code> only if your server <strong>crashes</strong> on a tool call, as some newer
      vLLM images do (Intel/XPU builds). On <code>Auto</code> a capable model still calls the tool,
      and a miss falls back to the stateless picker. Claude Sonnet 5.5, Opus 5.5 and Fable 5 refuse
      forced tool calls, so they always run on <code>Auto</code>.
    </>,
  },
  fallback: {
    ollamaUrlLabel: 'Backup Ollama server URL',
    ollamaUrlHint: <>
      Where the backup Ollama server runs. Leave blank for the
      default (<code>http://localhost:11434</code>).
    </>,
    numCtxLabel: 'Backup context window (num_ctx)',
    numCtxHint: <>
      Tokens of context for a <strong>local</strong> backup Ollama
      model. Set 0 for Ollama&apos;s default. Ignored for cloud
      models (<code>:cloud</code> or <code>-cloud</code>) and for
      ollama.com.
    </>,
    baseUrlLabel: 'Backup server base URL',
    baseUrlHint: <>
      OpenAI-compatible server URL including the <code>/v1</code>
      suffix, required for this provider.
    </>,
    apiBehaviorLabel: 'Backup API behavior',
    loccaUrlLabel: 'Backup locca server base URL',
    loccaUrlHint: <>
      Leave blank to use the locca server on the host
      (<code>http://host.docker.internal:8080/v1</code>). Override only
      for a non-default port or a remote host.
    </>,
    bearerHint: <>
      Optional: only needed when the backup server requires bearer
      authentication. Saved to <code>settings.json</code>, takes effect on
      next save.
    </>,
    headersHint: <>
      Per-leg, like the base URL: the backup may be a different
      gateway with its own routing header. Same rules as the
      primary leg above.
    </>,
    repeatPenaltyHint: <>
      Repetition penalty for the backup local server. <strong>1.15</strong>{' '}
      is a sound floor; <code>1.0</code> disables it.
    </>,
    modelLabel: 'Backup model',
    ollamaModelPlaceholder: 'llama3.2:3b',
    deepseekModelPlaceholder: 'deepseek-chat',
    forcedToolCallsLabel: 'Backup forced tool calls',
    forcedToolCallsHint: <>
      As for the primary: <code>Required</code>{' '}
      (default) is the reliable path for local models; use <code>Auto</code> only if this
      backup&rsquo;s server crashes on a tool call. It moves with the leg when you swap.
    </>,
  },
};

/** One key box's state, held in LlmSection. */
interface LegKeyBox {
  input: string;
  setInput: (v: string) => void;
  test: KeyTestReply | null;
  testing: boolean;
}

interface LlmLegFieldsProps {
  leg: LlmLegId;
  form: FormState;
  setForm: FormUpdater;
  data: SectionProps['data'];
  /** The leg's base URL for Test connection: locca's default when it is blank. */
  testBaseUrl: string;
  /** The leg's model list. Discovered in LlmSection, which outlives a closed
   *  Advanced (the Fallback card unmounts with it). */
  discovery: ReturnType<typeof useModelDiscovery>;
  discoveryEnabled: boolean;
  /** The saved provider of this leg, for CallModelsTable. */
  savedProvider: string | undefined;
  /** The provider key (state/secrets.env): Test key saves a typed key it passed. */
  apiKey: LegKeyBox & { onTest: (keyVar: string) => void };
  /** The inline bearer token (settings.llm.keys), saved with the section. */
  bearer: LegKeyBox & { onTest: () => void };
  /** The primary's preset buttons, above the server base URL. */
  urlPresets?: ReactNode;
  /** The primary's num_ctx sizing, under its field. */
  contextSizing?: ReactNode;
  /** The backup's discovery rounds, between repetition penalty and the key. */
  discoveryRounds?: ReactNode;
}

export function LlmLegFields({
  leg, form, setForm, data, testBaseUrl, discovery, discoveryEnabled, savedProvider,
  apiKey, bearer, urlPresets, contextSizing, discoveryRounds,
}: LlmLegFieldsProps) {
  const copy = LEG_COPY[leg];
  const v = legOf(form, leg);
  const set = (patch: (cur: LlmLegForm) => Partial<LlmLegForm>) => setForm(patchLeg(leg, patch));
  const detection = data.llm?.compatDetection?.[leg];
  const keyVar = LLM_ENV_VARS[v.provider];
  return (
    <>
      {v.provider === 'ollama' && (
        <div className="field">
          <Label>{copy.ollamaUrlLabel}</Label>
          <Input
            value={v.ollamaUrl}
            onChange={(e: ChangeEvent<HTMLInputElement>) =>
              set(() => ({ ollamaUrl: e.target.value }))
            }
            placeholder="http://localhost:11434"
            className="max-w-[360px]"
          />
          <div className="field-hint">
            {copy.ollamaUrlHint}
          </div>
        </div>
      )}

      {v.provider === 'ollama' && (
        <div className="field">
          <Label>{copy.numCtxLabel}</Label>
          <Input
            type="number"
            min={0}
            step={1024}
            value={v.numCtx}
            onChange={(e: ChangeEvent<HTMLInputElement>) =>
              set(() => ({ numCtx: Number(e.target.value) }))
            }
            placeholder="16384"
            className="max-w-[200px]"
          />
          <div className="field-hint">
            {copy.numCtxHint}
          </div>
          {contextSizing}
        </div>
      )}

      {v.provider === 'openai-compatible' && (
        <div className="field">
          <Label>{copy.baseUrlLabel}</Label>
          {urlPresets}
          <Input
            value={v.providerBaseUrls['openai-compatible'] ?? ''}
            onChange={(e: ChangeEvent<HTMLInputElement>) =>
              set(cur => ({ providerBaseUrls: { ...cur.providerBaseUrls, 'openai-compatible': e.target.value } }))
            }
            placeholder="http://192.168.1.101:8080/v1"
            className="max-w-[360px]"
          />
          <div className="field-hint">
            {copy.baseUrlHint}
          </div>
        </div>
      )}

      {v.provider === 'openai-compatible' && (
        <div className="field">
          <Label>{copy.apiBehaviorLabel}</Label>
          <Seg value={v.compatibleMode}
            options={COMPAT_MODE_OPTIONS}
            onChange={mode => set(() => ({ compatibleMode: mode as CompatMode }))} />
          <div className="field-hint">
            {copy.apiBehaviorHint}
            {compatDetectedNote(v.compatibleMode, detection)}
          </div>
        </div>
      )}

      {v.provider === 'locca' && (
        <div className="field">
          <Label>{copy.loccaUrlLabel}</Label>
          <Input
            value={v.providerBaseUrls['locca'] ?? ''}
            onChange={(e: ChangeEvent<HTMLInputElement>) =>
              set(cur => ({ providerBaseUrls: { ...cur.providerBaseUrls, locca: e.target.value } }))
            }
            placeholder="http://host.docker.internal:8080/v1"
            className="max-w-[360px]"
          />
          <div className="field-hint">
            {copy.loccaUrlHint}
          </div>
        </div>
      )}

      {INLINE_KEY_PROVIDERS.includes(v.provider) && (
        <>
          <div className="field">
            <Label>Bearer token</Label>
            <div className="flex flex-wrap items-stretch gap-2 sm:flex-nowrap">
              <Input
                type="password"
                autoComplete="off"
                value={bearer.input}
                onChange={(e: ChangeEvent<HTMLInputElement>) => bearer.setInput(e.target.value)}
                placeholder={(data.values?.llm as { keys?: Record<string, unknown> })?.keys?.[v.provider] === 'set' ? '•••••• (on file)' : 'Bearer token (optional)'}
                className="max-w-[360px]"
              />
              <Btn
                onClick={bearer.onTest}
                disabled={bearer.testing || !testBaseUrl.trim()}
              >
                {bearer.testing ? 'Testing…' : 'Test connection'}
              </Btn>
            </div>
            <div className="field-hint">
              {copy.bearerHint}
            </div>
          </div>
          {bearer.test && <KeyTestResult result={bearer.test} />}
          <div className="field">
            <Label>Custom request headers</Label>
            <HeaderRowsEditor
              idPrefix={`llm-${leg}-header`}
              rows={v.headers}
              onChange={rows => set(() => ({ headers: rows }))}
            />
            <div className="field-hint">
              {copy.headersHint}
            </div>
          </div>
        </>
      )}

      {INLINE_KEY_PROVIDERS.includes(v.provider) && (
        <BodyParamsFields
          leg={leg}
          bodyParams={v.bodyParams}
          toolCallBodyParams={v.toolCallBodyParams}
          setForm={setForm}
        />
      )}

      {(v.provider === 'locca' || (v.provider === 'openai-compatible' && effectiveCompatMode(v.compatibleMode, detection) === 'local')) && (
        <div className="field">
          <Label>Repetition penalty (repeat_penalty)</Label>
          <Input
            type="number"
            min={1}
            max={2}
            step={0.05}
            value={v.repeatPenalty}
            onChange={(e: ChangeEvent<HTMLInputElement>) =>
              set(() => ({ repeatPenalty: Number(e.target.value) }))
            }
            placeholder="1.15"
            className="max-w-[200px]"
          />
          <div className="field-hint">
            {copy.repeatPenaltyHint}
          </div>
        </div>
      )}

      {discoveryRounds}

      {keyVar && (
        <>
          <div className="field">
            <Label>{llmProviderLabel(v.provider)} API key</Label>
            <div className="flex flex-wrap items-stretch gap-2 sm:flex-nowrap">
              <Input
                type="password"
                autoComplete="off"
                value={apiKey.input}
                placeholder={data.env?.[keyVar] ? '•••••• (on file)' : (KEY_HINTS[keyVar] ?? '')}
                onChange={(e: ChangeEvent<HTMLInputElement>) => apiKey.setInput(e.target.value)}
                className="max-w-[360px]"
              />
              <Btn
                onClick={() => apiKey.onTest(keyVar)}
                disabled={apiKey.testing || (!apiKey.input.trim() && !data.env?.[keyVar])}
              >
                {apiKey.testing ? 'Testing…' : 'Test key'}
              </Btn>
            </div>
            <div className="field-hint">
              Stored in <code>state/secrets.env</code>, takes effect immediately. Leave blank to keep the existing key.
            </div>
            {keyVar === 'OPENAI_API_KEY' && copy.openAiKeyNote && (
              <div className="field-hint">
                {copy.openAiKeyNote}
              </div>
            )}
          </div>
          {apiKey.test && <KeyTestResult result={apiKey.test} />}
        </>
      )}

      <div className="field">
        <Label>{copy.modelLabel}</Label>
        <div className="flex flex-wrap items-stretch gap-2 sm:flex-nowrap">
          {discovery.models.length > 0 ? (
            <ModelCombobox
              allowCustom
              models={discovery.models}
              value={v.model}
              onChange={model => set(() => ({ model }))}
              placeholder="Select a model"
            />
          ) : (
            <Input
              value={v.model}
              onChange={(e: ChangeEvent<HTMLInputElement>) =>
                set(() => ({ model: e.target.value }))
              }
              disabled={!discoveryEnabled && v.provider !== 'ollama'}
              placeholder={
                !discoveryEnabled
                  ? (v.provider === 'openai-compatible' ? 'Set a base URL first' : 'Set an API key above to discover and select a model')
                  : v.provider === 'ollama'
                    ? copy.ollamaModelPlaceholder
                    : v.provider === 'deepseek'
                      ? copy.deepseekModelPlaceholder
                      : v.provider === 'openai-compatible' || v.provider === 'locca'
                        ? 'Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf'
                        : 'model id'
              }
              className="max-w-[360px]"
            />
          )}
          {discovery.loading
            ? <span className="animate-pulse text-[11px] whitespace-nowrap text-muted">discovering…</span>
            : discoveryEnabled && (
              <Btn onClick={discovery.refresh} title="Refresh model list">↻</Btn>
            )
          }
        </div>
        <div className="field-hint">
          {discovery.models.length > 0
            ? `${discovery.models.length} model${discovery.models.length !== 1 ? 's' : ''} discovered. Pick one or enter a model ID.`
            : !discoveryEnabled
              ? (v.provider === 'openai-compatible'
                  ? 'Set a base URL above to discover available models.'
                  : 'Set an API key above to discover and select a model.')
              : discovery.error
                ? `Discovery failed: ${discovery.error}. Type a model ID manually.`
                : discovery.loading
                  ? 'Discovering models…'
                  : 'No models discovered. Type a model ID manually.'}
        </div>
        <CallModelsTable
          leg={leg === 'primary' ? 'main' : 'backup'}
          legModel={v.model}
          models={discovery.models}
          value={v.callModels}
          onChange={callModels => set(() => ({ callModels }))}
          on={v.callRouting}
          onToggle={callRouting => set(() => ({ callRouting }))}
          provider={v.provider}
          savedProvider={savedProvider}
        />
      </div>

      {keyVar && (
        <KeyStatus envVar={keyVar} present={!!data.env?.[keyVar]} />
      )}

      {v.provider === 'openai-compatible' && (
        <div className="field">
          <Label>{copy.forcedToolCallsLabel}</Label>
          <Seg
            accent
            value={v.toolChoice === 'auto' ? 'auto' : 'required'}
            options={[
              { id: 'required', label: 'Required' },
              { id: 'auto', label: 'Auto' },
            ]}
            onChange={toolChoice => set(() => ({ toolChoice }))}
          />
          <div className="field-hint">
            {copy.forcedToolCallsHint}
          </div>
        </div>
      )}
    </>
  );
}
