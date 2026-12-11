'use client';

import type { ChangeEvent } from 'react';
import { useEffect, useState } from 'react';
import { notify, errorMessage } from '../../../lib/notify';
import { adminResponse } from '../../../lib/admin-query';
import { useModelDiscovery } from '@/hooks/useModelDiscovery';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import {
  Select, SelectTrigger, SelectValue, SelectContent, SelectItem, SelectGroup,
} from '../../ui/select';
import { Card, Btn, Seg } from '../ui';
import { Advanced } from './section-chrome';
import { ProviderPicker } from '../llm/ProviderPicker';
import { ModelCombobox } from '../llm/ModelCombobox';
import { EMBED_MODEL_SUGGESTIONS, LLM_ENV_VARS, llmProviderLabel } from '../llm/providerMeta';
import { EMBEDDING_PROVIDER_IDS } from '../../../lib/schemas.generated';
import { cn } from '../../../lib/cn';
import { HeaderRowsEditor } from './LlmSection';
import { effectiveCompatMode } from './compat-mode';
import { scrobbleReadiness } from './ScrobbleSection';
import { lastfmTagsChoice, lastfmTagsEnabled, lastfmTagsFromChoice, lastfmTrackTagsBlocker } from './lastfm-track-tags';
import {
  SectionHeader, SaveBar, KeyStatus, KeyTestResult, NowBanner,
  headerMap,
  type SectionProps,
} from './shared';
import { useHosted } from '../HostedContext';
import { BeatGridAdvanced } from '../library/BeatGridControls';

const LLM_BATCH_SIZES = [5, 10, 25] as const;

interface LibrarySectionProps extends SectionProps {
  adminFetch: (path: string, init?: RequestInit) => Promise<Response>;
  refresh: () => void;
}

export function LibrarySection({ data, form, setForm, busy, saveSettings, adminFetch, refresh, fieldErrors }: LibrarySectionProps) {
  // Hosted (SUB/WAVE Cloud): the embedding route is the box agent's; the
  // controller drops changes to it on save (setup/hosted.ts).
  const { hosted } = useHosted();
  const e = form.embedding;
  const lfKeySet = scrobbleReadiness(form, data).lfApiKeySet;
  const trackTagsBlocker = lastfmTrackTagsBlocker(lfKeySet, e.enrichment.lastfmTags);
  const [embeddingKeyInput, setEmbeddingKeyInput] = useState('');
  const [compatEmbedKeyInput, setCompatEmbedKeyInput] = useState('');
  // Discogs token: the original-year fallback. Component-local like the key
  // boxes above, saved to state/secrets.env with the rest of the section.
  const [discogsInput, setDiscogsInput] = useState('');
  const [discogsTest, setDiscogsTest] = useState<{ ok: boolean; message: string; latencyMs: number } | null>(null);
  const [discogsTesting, setDiscogsTesting] = useState(false);
  const discogsSet = !!data.env?.['DISCOGS_TOKEN'];
  const testDiscogs = async () => {
    setDiscogsTesting(true);
    setDiscogsTest(null);
    try {
      const r = await adminResponse(adminFetch, '/settings/secrets/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: 'DISCOGS_TOKEN', value: discogsInput.trim() }),
      });
      setDiscogsTest(await r.json());
    } catch (err) {
      setDiscogsTest({ ok: false, message: errorMessage(err), latencyMs: 0 });
    } finally {
      setDiscogsTesting(false);
    }
  };

  useEffect(() => { setEmbeddingKeyInput(''); setCompatEmbedKeyInput(''); }, [form.embedding.provider]);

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

  const save = async () => {
    await saveSettings({
      embedding: {
        enabled: e.enabled,
        provider: e.provider,
        model: e.model,
        providerBaseUrls: e.providerBaseUrls,
        headers: headerMap(e.headers),
        ollamaUrl: e.ollamaUrl,
        seedCount: parseInt(e.seedCount, 10) || 0,
        knnNeighbours: parseInt(e.knnNeighbours, 10) || 10,
        moodVoteThreshold: parseFloat(e.moodVoteThreshold) || 0.4,
        confidenceThreshold: parseFloat(e.confidenceThreshold) || 0.35,
        maxActiveLearningRounds: parseInt(e.maxActiveLearningRounds, 10) || 0,
        // NaN-safe rather than `|| 0.5` — 0 is a deliberate value (fusion off)
        // and must not be coerced back to the default.
        audioFusionWeight: Number.isFinite(parseFloat(e.audioFusionWeight))
          ? parseFloat(e.audioFusionWeight)
          : 0.5,
        // NaN-safe for the same reason: 0 is the deliberate "off".
        audioMoodMinZ: Number.isFinite(parseFloat(e.audioMoodMinZ))
          ? parseFloat(e.audioMoodMinZ)
          : 0,
        audioEnergy: { fillEmpty: e.audioEnergy.fillEmpty, overruleLlm: e.audioEnergy.overruleLlm },
        batchSize: parseInt(e.batchSize, 10) || 25,
        enrichment: {
          lastfmTags: e.enrichment.lastfmTags,
          lastfmTrackTags: e.enrichment.lastfmTrackTags,
          discogsTags: e.enrichment.discogsTags,
          lyrics: e.enrichment.lyrics,
        },
        // Write only when typed; getRedacted()'s 'set' sentinel is ignored
        // server-side, so it never overwrites the stored key.
        ...(effectiveProvider === 'openai-compatible' && compatEmbedKeyInput.trim()
          ? { apiKey: compatEmbedKeyInput.trim() }
          : {}),
      },
    });
    // No separate toast/refresh: saveSettings covers the whole embedding patch, and
    // toasting ok here would lie when the save itself failed.
    if (effectiveProvider === 'openai-compatible' && compatEmbedKeyInput.trim()) {
      setCompatEmbedKeyInput('');
    }
    // embedKeyVar is set only for providers that use a conventional key.
    if (embedKeyVar && embeddingKeyInput.trim()) {
      const ok = await saveKey('EMBEDDING_API_KEY', embeddingKeyInput);
      if (ok) { notify.ok('API key saved'); setEmbeddingKeyInput(''); refresh(); }
    }
    if (discogsInput.trim()) {
      const ok = await saveKey('DISCOGS_TOKEN', discogsInput);
      if (ok) { notify.ok('Discogs token saved'); setDiscogsInput(''); setDiscogsTest(null); refresh(); }
    }
  };

  const savedEmbedding = data.values?.embedding || {};
  const llmProvider = data.values?.llm?.provider || 'ollama';
  // The chat connection's mode as in force, `auto` resolved to its detection.
  const llmCompatMode = effectiveCompatMode(form.llm.compatibleMode, data.llm?.compatDetection?.primary);
  const effectiveProvider = e.provider || llmProvider;
  const embedSuggestions = EMBED_MODEL_SUGGESTIONS[effectiveProvider] ?? [];

  // Embedding-capable subset, not the full LLM list: deepseek, gateway and
  // anthropic have no embeddings endpoint (#493, #522).
  const embedProviders = data.embedding?.providers || [...EMBEDDING_PROVIDER_IDS];
  // Keep a stale explicit choice visible so the Select isn't blank.
  const providers = e.provider && !embedProviders.includes(e.provider)
    ? [e.provider, ...embedProviders]
    : embedProviders;
  // False when the effective provider is chat-only; drives the warning below.
  const canEmbed = embedProviders.includes(effectiveProvider);

  // Probe the endpoint up front rather than failing mid-run (#405 follow-up).
  const [probe, setProbe] = useState<
    { ok: boolean; dim: number | null; code: string; message: string } | null
  >(null);
  const [probing, setProbing] = useState(false);
  const [detecting, setDetecting] = useState(false);
  // Local servers (llama.cpp/locca) need a dedicated embedding endpoint; cloud
  // and Ollama providers serve embeddings on the same endpoint as chat.
  const needsServerUrl = effectiveProvider === 'locca' || effectiveProvider === 'openai-compatible';

  const embedKeyVar = LLM_ENV_VARS[effectiveProvider];
  const embedKeySet = !!(embedKeyVar && data.env?.[embedKeyVar]);
  // Embeddings reuse the DJ provider's key, so "present" means that provider's
  // env var OR the optional EMBEDDING_API_KEY override.
  const embedKeyPresent = embedKeySet || !!data.env?.['EMBEDDING_API_KEY'];

  // `||` (not `??`) so a field cleared in the form ('' entry) falls through to
  // the chat leg's URL, matching the pre-map `e.baseUrl || form.llm.baseUrl`.
  const embedBaseUrl = e.providerBaseUrls[effectiveProvider]
    || form.llm.providerBaseUrls[effectiveProvider]
    || '';

  const embedDiscoveryEnabled =
    effectiveProvider === 'ollama'
    || effectiveProvider === 'locca'
    || (effectiveProvider === 'openai-compatible' && !!embedBaseUrl.trim())
    || (effectiveProvider === 'openrouter')
    || (!!embedKeyVar && embedKeySet);

  const embedDiscovery = useModelDiscovery({
    provider: effectiveProvider,
    baseUrl: embedBaseUrl,
    ollamaUrl: e.ollamaUrl || form.llm.ollamaUrl,
    scope: 'embedding',
    enabled: embedDiscoveryEnabled,
    adminFetch,
  });

  // POST body, not query params — the unsaved bearer token must never ride a
  // URL that reverse-proxy access logs capture.
  const probeBody = () => {
    const b: Record<string, string | Record<string, string>> = {};
    if (e.provider) b.provider = e.provider;
    if (e.model) b.model = e.model;
    if (embedBaseUrl) b.baseUrl = embedBaseUrl;
    if (e.ollamaUrl) b.ollamaUrl = e.ollamaUrl;
    if (compatEmbedKeyInput.trim()) b.apiKey = compatEmbedKeyInput.trim();
    b.headers = headerMap(e.headers);
    return b;
  };

  const runProbe = async () => {
    setProbing(true);
    setProbe(null);
    try {
      const r = await adminResponse(adminFetch, '/settings/embedding/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(probeBody()),
      });
      setProbe(await r.json());
    } catch (err) {
      setProbe({ ok: false, dim: null, code: 'unknown', message: errorMessage(err) });
    } finally {
      setProbing(false);
    }
  };

  // Locca's default port is 8090.
  const detect = async () => {
    setDetecting(true);
    setProbe(null);
    const url = 'http://host.docker.internal:8090/v1';
    try {
      let model = 'nomic-embed-text';
      try {
        const d = await (
          // admin-query-imperative: locca-discovery-probe
          await adminResponse(adminFetch, `/settings/llm/discover?baseUrl=${encodeURIComponent(url)}`)
        ).json();
        if (d.reachable && Array.isArray(d.models) && d.models.length) model = d.models[0];
      } catch {
        /* discovery is best-effort — fall through and probe with the default model */
      }
      const r = await adminResponse(adminFetch, '/settings/embedding/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'locca', baseUrl: url, model }),
      });
      const j = await r.json();
      setProbe(j);
      if (j.ok) {
        setForm(f => ({ ...f, embedding: { ...f.embedding, provider: 'locca', providerBaseUrls: { ...f.embedding.providerBaseUrls, locca: url }, model } }));
      }
    } catch (err) {
      setProbe({ ok: false, dim: null, code: 'unknown', message: errorMessage(err) });
    } finally {
      setDetecting(false);
    }
  };

  // What the tagger will embed with right now, resolved from the LIVE form (not
  // saved state): "Follow LLM" resolves the provider, a blank Model field resolves
  // to that provider's default.
  const embeddedMeta = data.libraryStats?.embeddingMeta || null;
  const suggestedDefault = EMBED_MODEL_SUGGESTIONS[effectiveProvider]?.[0];
  // Providers with no combobox suggestions that still resolve server-side.
  const OTHER_EMBED_DEFAULTS: Record<string, string> = {
    'openai-compatible': 'text-embedding-3-small',
    locca: 'nomic-embed-text',
    anthropic: 'text-embedding-3-small',
  };
  const effectiveModel =
    e.model?.trim() || suggestedDefault?.id || OTHER_EMBED_DEFAULTS[effectiveProvider] || '';
  // Prefer a real measurement (a green probe, or the dim the library was actually
  // embedded at) over the name→dim guess.
  const effectiveDim =
    probe?.dim ??
    embeddedMeta?.dim ??
    EMBED_MODEL_SUGGESTIONS[effectiveProvider]?.find(m => m.id === effectiveModel)?.dim ??
    suggestedDefault?.dim ??
    null;

  return (
    <>
      <SectionHeader
        eyebrow="library tagger"
        title="Embedding-propagated mood tagging."
        sub={<>
          The tagger embeds every track once (embedding provider below),
          LLM-tags a small representative seed set using your DJ&rsquo;s LLM
          (Settings → LLM), then KNN-propagates moods + energy to the rest.
          Cuts LLM call count ~10× vs. brute-force per-track tagging. Tune
          below; changes apply the next time the bulk tagger runs.
        </>}
        metrics={[
          {
            n: String(data.libraryStats?.total ?? '—'),
            l: 'tagged',
          },
        ]}
        manualHref="/manual/llm"
        manualLabel="How embeddings work"
      />

      <Card title="Tagger" sub="enabled?">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto] sm:items-center sm:gap-4">
          <div>
            <div className="text-[13px] font-bold">Embedding-propagated tagging</div>
            <div className="mt-0.5 max-w-[480px] text-[14px] leading-[1.5] text-muted">
              When off, the bulk tagger refuses to start. Single-track retags
              from the Library admin page still work (they bypass the
              embedding pipeline).
            </div>
          </div>
          <Seg
            accent
            value={e.enabled ? 'on' : 'off'}
            options={[
              { id: 'off', label: 'Off' },
              { id: 'on', label: 'On' },
            ]}
            onChange={v =>
              setForm(f => ({ ...f, embedding: { ...f.embedding, enabled: v === 'on' } }))
            }
          />
        </div>

        <hr className="my-5 border-[var(--border)]" />

        <div className="field">
          <Label>LLM batch size</Label>
          <Select
            value={e.batchSize}
            onValueChange={v => setForm(f => ({ ...f, embedding: { ...f.embedding, batchSize: v } }))}
          >
            <SelectTrigger className="max-w-[100px]" aria-label="LLM batch size"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {LLM_BATCH_SIZES.map(s => (
                  <SelectItem key={s} value={String(s)}>{s} songs</SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          <div className="field-hint">
            How many songs to tag in a single LLM call. Smaller models may need
            a lower batch size to avoid truncation or errors. 25 is the default.
          </div>
        </div>
      </Card>

      {hosted ? (
      <Card title="Embedding server" sub="where embeddings come from">
        <NowBanner label={<>Embeddings · Managed by SUB/WAVE Cloud</>}>
          Your library’s embeddings come through SUB/WAVE Cloud, so the provider,
          model and endpoint are set for you and can’t be changed here. Turn the
          tagger on or off and tune it below.
        </NowBanner>
      </Card>
      ) : (
      <Card title="Embedding server" sub="where embeddings come from">
        <div className="grid gap-[18px]">
          {canEmbed && effectiveModel && (
            <div className="flex items-start gap-x-2 border border-[color-mix(in_oklab,var(--accent)_30%,transparent)] bg-[var(--accent-soft)] p-3 text-[11px] leading-[1.5] text-ink">
              <span className="flex-none text-[12px] leading-[1.5] text-[var(--accent)]">✓</span>
              <span className="min-w-0">
                Embeddings ready with defaults: <code>{llmProviderLabel(effectiveProvider)}</code>
                {!e.provider && <span className="text-muted"> (your DJ&rsquo;s provider)</span>}
                {' · '}<code>{effectiveModel}</code>
                {effectiveDim != null && <span className="text-muted"> · {effectiveDim}-d</span>}.
                <span className="text-muted"> Change the provider or model below to override.
                This provider makes the similarity vectors only — the per-track
                mood &amp; energy calls bill to your DJ&rsquo;s LLM
                (<code>{llmProviderLabel(llmProvider)}</code>, Settings → LLM).</span>
              </span>
            </div>
          )}
          <div className="field">
            <Label>Provider</Label>
            <ProviderPicker
              // A blank stored provider resolves to the DJ's provider, so the
              // grid always shows an explicit selection (no "Follow LLM" card).
              value={effectiveProvider}
              // The embedding-capable ids, possibly with a stale explicit choice
              // prepended.
              providerIds={providers}
              label="Embedding provider"
              env={data.env}
              onChange={v =>
                setForm(f => ({ ...f, embedding: { ...f.embedding, provider: v } }))
              }
              className="max-w-[560px]"
            />
            <div className="field-hint">
              Where the text embeddings come from — used for the sounds-like
              similarity and tag-propagation steps <em>only</em>. The mood &amp;
              energy tagging calls themselves always use your DJ&rsquo;s LLM
              provider (Settings → LLM), and bill there. Defaults to your DJ&rsquo;s
              provider, so Ollama-local users get <code>nomic-embed-text</code> free.
              Anthropic has no first-party embedding API; if your LLM is Anthropic,
              pick OpenAI here (needs <code>OPENAI_API_KEY</code>).
            </div>
            {embeddedMeta && embeddedMeta.model !== effectiveModel && (
              <div className="field-hint">
                Your library is embedded with{' '}
                <code>{embeddedMeta.model}</code> ({embeddedMeta.dim}-d); changing
                the model means a full re-embed.
              </div>
            )}

            {!canEmbed && (
              <div
                role="alert"
                className="mt-2 max-w-[480px] border border-l-[3px] border-[var(--danger)] bg-[color-mix(in_oklab,var(--danger)_7%,transparent)] p-3"
              >
                <div className="flex items-center gap-2">
                  <span className="text-[13px] leading-none text-[var(--danger)]">⚠</span>
                  <span className="text-[11px] font-bold tracking-[0.14em] text-[var(--danger)] uppercase">
                    {llmProviderLabel(effectiveProvider)} can’t make embeddings
                  </span>
                </div>
                <p className="mt-2 text-[14px] leading-[1.55] text-muted">
                  {e.provider ? (
                    <><code>{llmProviderLabel(effectiveProvider)}</code> is a chat-only provider, with no embeddings endpoint, so the tagger can’t use it.</>
                  ) : (
                    <>Your DJ provider <code>{llmProviderLabel(llmProvider)}</code> is chat-only and has no embeddings endpoint.</>
                  )}{' '}
                  Pick a real embedding provider above. <strong>Ollama</strong> is local
                  and free (<code>nomic-embed-text</code>, auto-pulled on first run), or
                  use OpenAI / Google / locca. Your DJ stays on{' '}
                  <code>{llmProviderLabel(llmProvider)}</code>.
                </p>
              </div>
            )}
          </div>

          <div className="field">
            <Label>Model</Label>
            <div className="flex flex-wrap items-stretch gap-2 sm:flex-nowrap">
              {embedDiscovery.models.length > 0 ? (
                <ModelCombobox
                  models={embedDiscovery.models}
                  value={e.model}
                  onChange={v => setForm(f => ({ ...f, embedding: { ...f.embedding, model: v } }))}
                  // A blank field means "follow the provider default", so show that
                  // default rather than an empty "Select a model".
                  placeholder={effectiveModel ? `${effectiveModel} · default` : 'Select a model'}
                />
              ) : (
                <Input
                  value={e.model}
                  onChange={(ev: ChangeEvent<HTMLInputElement>) =>
                    setForm(f => ({ ...f, embedding: { ...f.embedding, model: ev.target.value } }))
                  }
                  placeholder={effectiveModel ? `${effectiveModel} · default` : 'model id'}
                  className="max-w-[360px]"
                />
              )}
              {embedDiscovery.loading
                ? <span className="animate-pulse text-[11px] whitespace-nowrap text-muted">discovering…</span>
                : embedDiscoveryEnabled && (
                  <Btn onClick={embedDiscovery.refresh} title="Refresh model list">↻</Btn>
                )
              }
            </div>
            <div className="field-hint">
              {embedDiscovery.models.length > 0
                ? `${embedDiscovery.models.length} model${embedDiscovery.models.length !== 1 ? 's' : ''} discovered. Keep the default${effectiveModel ? ` (${effectiveModel})` : ''} or pick another.`
                : !embedDiscoveryEnabled
                  ? (effectiveProvider === 'openai-compatible'
                      ? 'Set a base URL above to discover available models.'
                      : 'Set an API key above to discover and select a model.')
                  : embedDiscovery.error
                    ? `Discovery failed: ${embedDiscovery.error}. Type a model ID manually.`
                    : embedDiscovery.loading
                      ? 'Discovering models…'
                      : 'No models discovered. Type a model ID manually.'}
            </div>
            <div className="field-hint">
              Leave blank for the sensible default per provider. If you change
              this on a tagged library, the next run will reject the new dim.
              Hit <strong>Re-seed</strong> on the Library tab (or run{' '}
              <code>--reseed</code>) to drop and rebuild the vectors.
            </div>
            {embedSuggestions.length > 0 && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-muted">Suggested:</span>
                {embedSuggestions.map(s => (
                  <Btn
                    key={s.id}
                    sm
                    onClick={() =>
                      setForm(f => ({ ...f, embedding: { ...f.embedding, model: s.id } }))
                    }
                    title={`Use ${s.id} (${s.dim}-dim)`}
                  >
                    {s.id}
                    <span className="ml-1 text-muted">{s.dim}d</span>
                  </Btn>
                ))}
              </div>
            )}
          </div>

          {(effectiveProvider === 'openai-compatible' || effectiveProvider === 'locca') && (
            <div className="field">
              <Label>Embedding server base URL</Label>
              <Input
                value={e.providerBaseUrls[effectiveProvider] ?? ''}
                onChange={(ev: ChangeEvent<HTMLInputElement>) =>
                  setForm(f => ({ ...f, embedding: { ...f.embedding, providerBaseUrls: { ...f.embedding.providerBaseUrls, [effectiveProvider]: ev.target.value } } }))
                }
                placeholder="http://host.docker.internal:8090/v1"
                className="max-w-[360px]"
              />
              <div className="field-hint">
                {effectiveProvider === 'openai-compatible' && llmCompatMode === 'hosted'
                  ? <>Leave blank to use the chat service&apos;s embedding endpoint. For Azure, enter a different resource URL ending in <code>/openai/v1</code> only when embeddings live on another resource. Enter the embedding deployment name above. </>
                  : <>Embeddings need a <strong>dedicated</strong> server when a local chat server cannot embed. </>}
                {effectiveProvider === 'locca' ? (
                  <>
                    Leave blank to use the locca embed server on its default port
                    (<code>http://host.docker.internal:8090/v1</code>). Start it
                    with <code>locca embed nomic</code>. Override only for a
                    non-default port or remote host.
                  </>
                ) : llmCompatMode === 'hosted' ? null : (
                  <>
                    Leave blank only if this server itself does embeddings;
                    otherwise run a separate embedding server (
                    <code>llama-server -m nomic-embed-text-v1.5.Q8_0.gguf --embeddings --pooling mean --port 8090</code>)
                    and point this at it, including the <code>/v1</code> suffix.
                  </>
                )}
                {' '}Must be reachable from the controller container. Use the host
                LAN/Tailscale IP or <code>host.docker.internal</code>, not{' '}
                <code>127.0.0.1</code>.
              </div>
            </div>
          )}

          {effectiveProvider === 'openai-compatible' && (
            <div className="field">
              <Label>Bearer token</Label>
              <Input
                type="password"
                autoComplete="off"
                value={compatEmbedKeyInput}
                onChange={(ev: ChangeEvent<HTMLInputElement>) => setCompatEmbedKeyInput(ev.target.value)}
                placeholder={
                  (data.values?.embedding as { apiKey?: string })?.apiKey === 'set'
                    ? '•••••• (on file)'
                    : 'Bearer token (optional)'
                }
                className="max-w-[360px]"
              />
              <div className="field-hint">
                Optional. Only needed when the embedding server requires bearer
                authentication. Saved to <code>settings.json</code>, takes effect
                on next save.
              </div>
            </div>
          )}

          {effectiveProvider === 'openai-compatible' && (
            <div className="field">
              <Label>Embedding request headers</Label>
              <HeaderRowsEditor idPrefix="embedding-header" rows={e.headers}
                onChange={rows => setForm(f => ({ ...f, embedding: { ...f.embedding, headers: rows } }))} />
              <div className="field-hint">
                Leave empty to use the chat connection&apos;s headers when embeddings
                use the same provider and server. For a separate Azure embedding resource,
                add its <code>api-key</code> here. Values are hidden after saving.
              </div>
            </div>
          )}

          {effectiveProvider === 'ollama' && (
            <div className="field">
              <Label>Embedding server URL</Label>
              <Input
                value={e.ollamaUrl}
                onChange={(ev: ChangeEvent<HTMLInputElement>) =>
                  setForm(f => ({ ...f, embedding: { ...f.embedding, ollamaUrl: ev.target.value } }))
                }
                placeholder="http://host.docker.internal:11434"
                className="max-w-[360px]"
              />
              <div className="field-hint">
                Leave blank to use the same Ollama server as chat (it serves
                embeddings too). Set this only to run embeddings against a
                different Ollama host.
              </div>
            </div>
          )}

          {embedKeyVar && (
            <>
              <div className="field">
                <Label>Embedding API key override</Label>
                <Input
                  type="password"
                  autoComplete="off"
                  value={embeddingKeyInput}
                  placeholder={embedKeyPresent ? '•••••• (reusing your DJ key)' : `${embedKeyVar} — or set it in .env`}
                  onChange={(ev: ChangeEvent<HTMLInputElement>) => setEmbeddingKeyInput(ev.target.value)}
                  className="max-w-[360px]"
                />
                <div className="field-hint">
                  Optional. Embeddings reuse your DJ&rsquo;s <code>{embedKeyVar}</code> automatically;
                  only set this to run embeddings on a different provider than your DJ.
                  Stored in <code>state/secrets.env</code>.
                </div>
              </div>
              <KeyStatus envVar={embedKeyVar} present={embedKeyPresent} />
            </>
          )}

          <div className="field">
            <div className="flex flex-wrap items-center gap-2">
              {needsServerUrl && (
                <Btn sm onClick={detect} disabled={detecting || probing}>
                  {detecting
                    ? 'Detecting…'
                    : effectiveProvider === 'locca'
                      ? 'Detect locca server'
                      : 'Detect server'}
                </Btn>
              )}
              <Btn sm tone="accent" onClick={runProbe} disabled={probing || detecting}>
                {probing ? 'Testing…' : 'Test embeddings'}
              </Btn>
            </div>
            {probe && (
              <div
                role="status"
                className={cn(
                  'mt-2 max-w-[560px] rounded border bg-[var(--ink-softer)] px-3 py-2 text-[11px] leading-[1.6] whitespace-pre-wrap',
                  probe.ok
                    ? 'border-[var(--accent)] text-[color:var(--accent)]'
                    : 'border-[var(--danger)] text-[var(--danger)]',
                )}
              >
                {probe.ok
                  ? `✓ Producing embeddings${probe.dim ? ` (${probe.dim}-dim vectors)` : ''}, you're ready to tag.`
                  : `✗ ${probe.message}`}
              </div>
            )}
          </div>
        </div>
      </Card>
      )}


      <Advanced note="beat grids, seed count, propagation thresholds and enrichment">
      <Card title="Beat grids">
        <BeatGridAdvanced adminFetch={adminFetch} busy={busy} chooseMode />
      </Card>
      <Card title="Seed phase" sub="how many tracks to LLM-tag">
        <div className="grid gap-[18px]">
          <div className="field">
            <Label>Seed count</Label>
            <Input
              type="number"
              min={0}
              max={50000}
              value={e.seedCount}
              onChange={(ev: ChangeEvent<HTMLInputElement>) =>
                setForm(f => ({
                  ...f,
                  embedding: { ...f.embedding, seedCount: ev.target.value },
                }))
              }
              className="max-w-[180px]"
            />
            <div className="field-hint">
              How many tracks the LLM tags by hand before propagation kicks in.
              <code> 0</code> = auto: <code>~4% of the library</code> (floored at
              200, capped at 2500). For a 5k library that&apos;s 200; for 50k,
              2000. A denser seed set is often net-cheaper: more anchors means a
              smaller (expensive) active-learning residual. CLI{' '}
              <code>--seeds N</code> overrides this.
            </div>
          </div>
        </div>
      </Card>

      <Card title="Propagation" sub="KNN voting">
        <div className="grid gap-[18px]">
          <div className="field">
            <Label>KNN neighbours</Label>
            <Input
              type="number"
              min={1}
              max={50}
              value={e.knnNeighbours}
              onChange={(ev: ChangeEvent<HTMLInputElement>) =>
                setForm(f => ({
                  ...f,
                  embedding: { ...f.embedding, knnNeighbours: ev.target.value },
                }))
              }
              className="max-w-[180px]"
            />
            <div className="field-hint">
              How many nearest tagged neighbours vote on an untagged track&apos;s
              moods + energy. Default <code>10</code>, a broader, steadier vote
              than the old 5. Very high values dilute the vote on a sparsely-tagged
              library (coverage below counts against confidence).
            </div>
          </div>

          <div className="field">
            <Label>Mood vote threshold</Label>
            <Input
              type="number"
              min={0}
              max={1}
              step={0.05}
              value={e.moodVoteThreshold}
              onChange={(ev: ChangeEvent<HTMLInputElement>) =>
                setForm(f => ({
                  ...f,
                  embedding: { ...f.embedding, moodVoteThreshold: ev.target.value },
                }))
              }
              className="max-w-[180px]"
            />
            <div className="field-hint">
              Fraction of the total voting <em>weight</em> a mood must carry to
              propagate (neighbours vote weighted by similarity, so close matches
              count for more). Default <code>0.4</code>. Higher = stricter, fewer
              propagated tags; lower = looser, more drift.
            </div>
          </div>

          <div className="field">
            <Label>Confidence threshold</Label>
            <Input
              type="number"
              min={0}
              max={1}
              step={0.05}
              value={e.confidenceThreshold}
              onChange={(ev: ChangeEvent<HTMLInputElement>) =>
                setForm(f => ({
                  ...f,
                  embedding: { ...f.embedding, confidenceThreshold: ev.target.value },
                }))
              }
              className="max-w-[180px]"
            />
            <div className="field-hint">
              Minimum confidence for a propagated tag to be accepted; below it the
              track is queued for (pricier) LLM tagging. Confidence is{' '}
              <code>topSim × coverage</code>: the nearest tagged neighbour&apos;s
              similarity times the fraction of neighbours that were tagged. Being a
              product of two sub-1 numbers it compounds fast, so the default is{' '}
              <code>0.35</code>, not 0.6 (0.6 rejected even strong matches and sent
              most tracks to the LLM).
            </div>
          </div>

          <div className="field">
            <Label>Audio fusion weight</Label>
            <Input
              type="number"
              min={0}
              max={1}
              step={0.05}
              value={e.audioFusionWeight}
              onChange={(ev: ChangeEvent<HTMLInputElement>) =>
                setForm(f => ({
                  ...f,
                  embedding: { ...f.embedding, audioFusionWeight: ev.target.value },
                }))
              }
              className="max-w-[180px]"
            />
            <div className="field-hint">
              Lets tracks with a &ldquo;sounds-like&rdquo; (CLAP) vector pull
              audio-similar neighbours into the mood vote, scaled by this weight;
              sound is the stronger mood signal for instrumentals and tracks with
              thin metadata. <code>0</code> = text-only vote; <code>1</code> =
              trust audio similarity as much as text. Default <code>0.5</code>.
              Only applies where the acoustic analysis has produced audio vectors.
            </div>
          </div>

          <div className="field">
            <Label>Audio mood minimum</Label>
            <Input
              type="number"
              min={0}
              max={3}
              step={0.25}
              value={e.audioMoodMinZ}
              onChange={(ev: ChangeEvent<HTMLInputElement>) =>
                setForm(f => ({
                  ...f,
                  embedding: { ...f.embedding, audioMoodMinZ: ev.target.value },
                }))
              }
              className="max-w-[180px]"
            />
            <div className="field-hint">
              How far a mood heard in the audio must stand out, in standard
              deviations above that mood&apos;s library average, before a track
              is given it. <code>0</code> = off: every track gets its best one to
              three audio moods however faintly they show, so each mood lands on a
              fixed share of the library whatever the music. <code>1.5</code> holds
              any mood to at most about a third of the library and lets a track that sounds
              like nothing in particular carry no audio mood. The moods the tagger
              gave are never touched. A change re-derives labels from the stored
              scores on the next analysis pass.
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto] sm:items-center sm:gap-4">
            <div>
              <div className="text-[13px] font-bold">Fill missing energy from the audio</div>
              <div className="mt-0.5 max-w-[480px] text-[14px] leading-[1.5] text-muted">
                Some tagging models answer a track&apos;s moods but leave its energy
                out, and a show with strict filters then drops that track. With this
                on, a tagged track with no energy gets one from its measured sound:
                high, medium or low. An energy that is already there is never
                changed, and nor are your own tags. Runs at the end of every tagging
                run and analysis pass.
              </div>
            </div>
            <Seg
              accent
              value={e.audioEnergy.fillEmpty ? 'on' : 'off'}
              options={[
                { id: 'off', label: 'Off' },
                { id: 'on', label: 'On' },
              ]}
              onChange={v =>
                setForm(f => ({
                  ...f,
                  embedding: {
                    ...f.embedding,
                    audioEnergy: { ...f.embedding.audioEnergy, fillEmpty: v === 'on' },
                  },
                }))
              }
            />
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto] sm:items-center sm:gap-4">
            <div>
              <div className="text-[13px] font-bold">Correct the AI’s energy where the audio is clear</div>
              <div className="mt-0.5 max-w-[480px] text-[14px] leading-[1.5] text-muted">
                Replaces an energy the AI gave only where the measured sound
                strongly says otherwise, for example a loud, driving track the AI
                called low. Ambiguous tracks keep the AI’s answer, and your own tags
                are never touched. Runs at the end of every tagging run and analysis
                pass.
              </div>
            </div>
            <Seg
              accent
              value={e.audioEnergy.overruleLlm ? 'on' : 'off'}
              options={[
                { id: 'off', label: 'Off' },
                { id: 'on', label: 'On' },
              ]}
              onChange={v =>
                setForm(f => ({
                  ...f,
                  embedding: {
                    ...f.embedding,
                    audioEnergy: { ...f.embedding.audioEnergy, overruleLlm: v === 'on' },
                  },
                }))
              }
            />
          </div>

          <div className="field">
            <Label>Active-learning rounds</Label>
            <Input
              type="number"
              min={0}
              max={10}
              value={e.maxActiveLearningRounds}
              onChange={(ev: ChangeEvent<HTMLInputElement>) =>
                setForm(f => ({
                  ...f,
                  embedding: { ...f.embedding, maxActiveLearningRounds: ev.target.value },
                }))
              }
              className="max-w-[180px]"
            />
            <div className="field-hint">
              Max rounds of (LLM-tag the uncertain residual → re-propagate)
              after the first propagation pass. <code>0</code> skips active
              learning entirely. CLI <code>--max-rounds N</code> overrides
              this.
            </div>
          </div>
        </div>
      </Card>

      <Card title="Enrichment" sub="signals folded into the embedding text">
        <div className="grid gap-4">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto] sm:items-center sm:gap-4">
            <div>
              <div className="text-[13px] font-bold">Last.fm tags</div>
              <div className="mt-0.5 max-w-[480px] text-[14px] leading-[1.5] text-muted">
                With a Last.fm API key configured (Listeners → Last.fm), crowd
                tags come straight from the Last.fm API and work on vanilla
                Navidrome.
                Auto fetches them when a key is set and skips them when none is.
                On without a key falls back to Navidrome&apos;s{' '}
                <code>getArtistInfo2</code>, which only surfaces tags on a custom
                Navidrome, so leave it on Auto unless you have that setup.
              </div>
              {e.enrichment.lastfmTags === null && (
                <div className="mt-1 max-w-[480px] text-[13px] leading-[1.5] text-ink">
                  {lastfmTagsEnabled(null, lfKeySet)
                    ? 'Auto is on: a Last.fm key is set.'
                    : 'Auto is off: no Last.fm key is set.'}
                </div>
              )}
            </div>
            <Seg
              accent
              value={lastfmTagsChoice(e.enrichment.lastfmTags)}
              options={[
                { id: 'auto', label: 'Auto' },
                { id: 'off', label: 'Off' },
                { id: 'on', label: 'On' },
              ]}
              onChange={v =>
                setForm(f => ({
                  ...f,
                  embedding: {
                    ...f.embedding,
                    enrichment: { ...f.embedding.enrichment, lastfmTags: lastfmTagsFromChoice(v) },
                  },
                }))
              }
            />
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto] sm:items-center sm:gap-4">
            <div>
              <div className="text-[13px] font-bold">Last.fm track tags</div>
              <div className="mt-0.5 max-w-[480px] text-[14px] leading-[1.5] text-muted">
                Last.fm tags above describe the artist, so every song by an act
                gets the same list. This adds each song&apos;s own tags ahead of
                them, so two songs by one artist can read differently. It needs
                one Last.fm call per track, about 50 minutes on a 10,000-track
                library, on the next tagging run and resuming on the runs after
                it, then re-embeds the tracks that changed.
              </div>
            </div>
            {trackTagsBlocker ? (
              <div className="text-[10px] font-bold tracking-[0.18em] text-muted uppercase">
                {trackTagsBlocker}
              </div>
            ) : (
              <Seg
                accent
                value={e.enrichment.lastfmTrackTags ? 'on' : 'off'}
                options={[
                  { id: 'off', label: 'Off' },
                  { id: 'on', label: 'On' },
                ]}
                onChange={v =>
                  setForm(f => ({
                    ...f,
                    embedding: {
                      ...f.embedding,
                      enrichment: { ...f.embedding.enrichment, lastfmTrackTags: v === 'on' },
                    },
                  }))
                }
              />
            )}
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto] sm:items-center sm:gap-4">
            <div>
              <div className="text-[13px] font-bold">Tags from Discogs (genres and styles, per album)</div>
              <div className="mt-0.5 max-w-[480px] text-[14px] leading-[1.5] text-muted">
                Adds each album&apos;s Discogs genres and styles (for example
                new wave, post-punk, electronic) to the tags the mood tagger
                and show tag rules read, beside any Last.fm tags. Tagging runs
                look up only the new tracks they enrich anyway, one lookup per
                album (none for a new track of an album already looked up), so
                turning it on adds no work for tracks already in the library:
                their tags, mood tags and similarity vectors stay as they are.
                To look up older tracks, Retag a track, or tick &ldquo;Discogs
                tags for the whole library&rdquo; under Enrich metadata when you
                start a tagging run (at Discogs&apos; limit of 60 a minute:
                hours for a large library). A Re-enrich keeps the Discogs tags
                already looked up. Needs the Discogs token below.
              </div>
              {!discogsSet && (
                <div className="mt-1 text-[10px] font-bold tracking-[0.18em] text-muted uppercase">
                  Needs a Discogs token
                </div>
              )}
            </div>
            <Seg
              accent
              value={e.enrichment.discogsTags ? 'on' : 'off'}
              options={[
                { id: 'off', label: 'Off' },
                { id: 'on', label: 'On' },
              ]}
              onChange={v =>
                setForm(f => ({
                  ...f,
                  embedding: {
                    ...f.embedding,
                    enrichment: { ...f.embedding.enrichment, discogsTags: v === 'on' },
                  },
                }))
              }
            />
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto] sm:items-center sm:gap-4">
            <div>
              <div className="text-[13px] font-bold">Lyrics</div>
              <div className="mt-0.5 max-w-[480px] text-[14px] leading-[1.5] text-muted">
                Fetch a short lyric excerpt per track and fold it into the
                embedding text. Improves propagation quality on
                lyrically-driven tracks (folk, hip-hop, singer-songwriter);
                negligible effect on instrumentals.
              </div>
            </div>
            <Seg
              accent
              value={e.enrichment.lyrics ? 'on' : 'off'}
              options={[
                { id: 'off', label: 'Off' },
                { id: 'on', label: 'On' },
              ]}
              onChange={v =>
                setForm(f => ({
                  ...f,
                  embedding: {
                    ...f.embedding,
                    enrichment: { ...f.embedding.enrichment, lyrics: v === 'on' },
                  },
                }))
              }
            />
          </div>

          <div className="field">
            <Label>Discogs token (original years, Discogs tags)</Label>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                type="password"
                autoComplete="off"
                value={discogsInput}
                placeholder={discogsSet ? '•••••• (token saved)' : 'DISCOGS_TOKEN — or set it in .env'}
                onChange={(ev: ChangeEvent<HTMLInputElement>) => { setDiscogsInput(ev.target.value); setDiscogsTest(null); }}
                className="max-w-[360px]"
              />
              <Btn sm onClick={testDiscogs} disabled={discogsTesting || (!discogsInput.trim() && !discogsSet)}>
                {discogsTesting ? 'Testing…' : 'Test token'}
              </Btn>
            </div>
            <div className="field-hint">
              Optional. Reissues and compilations carry the reissue&rsquo;s year, so
              era-bounded shows ask MusicBrainz (or a mirror set in{' '}
              <code>MUSICBRAINZ_URL</code>) for each song&rsquo;s original year.
              With a token, Discogs is asked when MusicBrainz has none. Create one
              under Discogs &rarr; Settings &rarr; Developers (free). Stored in{' '}
              <code>state/secrets.env</code>. Tracks already marked &ldquo;not
              found&rdquo; are asked again only by{' '}
              <code>npm run analyze -- --facets year --where unmeasurable:not-found</code>.
            </div>
            {discogsTest && <KeyTestResult result={discogsTest} />}
          </div>
          {discogsSet && <KeyStatus envVar="DISCOGS_TOKEN" present />}
        </div>
      </Card>
      </Advanced>

      <SaveBar
        note={`Saved values apply the next time the bulk tagger runs. Current run (if any) keeps its own snapshot.${
          savedEmbedding.provider || savedEmbedding.model
            ? ''
            : ' Provider/model defaults follow the LLM section.'
        }`}
        busy={busy}
        onSave={save}
        saveLabel="Save library tagger"
        errors={fieldErrors}
        ownedKeys={['embedding', 'audio']}
        // Both key boxes are component-local, so the panel's FormState diff
        // can't see them; without this a pasted key looks clean and the save
        // button unmounts.
        dirty={!!(embeddingKeyInput.trim() || compatEmbedKeyInput.trim() || discogsInput.trim())}
      />
    </>
  );
}
