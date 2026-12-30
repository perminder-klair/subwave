// Checks over the external services the station depends on: the LLM provider,
// Navidrome, the broadcast chain and TTS. Each returns findings and never
// throws - doctor.ts's `safe` wrapper is the backstop, not the contract.
//
// Part of the doctor/ split - see ../doctor.ts for the section runner.

import { config } from '../config.js';
import * as subsonic from '../music/subsonic.js';
import * as subsonicLog from '../music/subsonic-log.js';
import { currentSelection, routerStatus } from '../setup/music-source.js';
import { failoverState } from '../music/source-failover.js';
import { proveLibraryMount } from '../music/library-mount.js';
import { libraryMountFinding } from '../music/library-mount-policy.js';
import { passiveRealPathStatus, sampleLocalPaths } from '../music/navidrome-players.js';
import { realPathFinding } from '../music/navidrome-players-policy.js';
import * as library from '../music/library.js';
import * as embeddings from '../music/embeddings.js';
import * as tts from '../audio/tts.js';
import { personaRescueSlot, sameTtsTarget, type PersonaFallbackVoiceConfig, type RescueSlot } from '../audio/tts-fallback.js';
import { resolvePersonaVoiceSlot } from '../schemas/persona.js';
import { getStreamStatus } from '../broadcast/listeners.js';
import { streamStatusFresh } from '../broadcast/liquidsoap-control.js';
import {
  primaryLeg,
  fallbackLeg,
  probeLegReachable,
  providerName,
  activeModelLabel,
  pickModelLabel,
  detectCompatibleMode,
  type CompatDetection,
  type Leg,
} from '../llm/provider.js';
import { recentCalls, generationHealthSnapshot, failoverRoutingSnapshot, holdsSnapshot } from '../llm/log.js';
import type { Finding, StationSettings } from './types.js';
import { isSchemaFailure } from './util.js';
import { settingsAgentRoutes } from '../schemas/settings.js';
import { modelClassConcern } from './agent-fit.js';
import { STATE_FILE_WATCHES } from '../music/library-file-watch.js';

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

// `candidatePoolMigrated` is passed in rather than read here, so the check
// stays a function of its arguments (settings.migratedFromCandidatePool()).
export async function checkLlm(
  s: StationSettings | null,
  { candidatePoolMigrated = false }: { candidatePoolMigrated?: boolean } = {},
): Promise<Finding[]> {
  const out: Finding[] = [];

  // Primary leg. probeLegReachable returns true for cloud providers (no cheap
  // probe) and only false on a connection failure for local hosts.
  try {
    const leg = primaryLeg();
    const ok = await probeLegReachable(leg);
    out.push({
      label: 'provider',
      status: ok ? 'ok' : 'fail',
      detail: `${providerName()} · ${activeModelLabel()}${ok ? ' · reachable' : ' · unreachable'}`,
      hint: ok
        ? undefined
        : 'Without the LLM the DJ falls back to a stateless picker and skips spoken links. Check the provider, model and host in Settings → LLM provider.',
    });
  } catch (err) {
    out.push({
      label: 'provider',
      status: 'fail',
      detail: err?.message || 'not configured',
      hint: 'Pick a provider + model in Settings → LLM provider.',
    });
  }

  // Fallback leg (optional).
  try {
    const fb = fallbackLeg();
    if (fb) {
      const ok = await probeLegReachable(fb);
      out.push({
        label: 'fallback',
        status: ok ? 'ok' : 'warn',
        detail: ok ? 'configured · reachable' : 'configured · unreachable',
      });
    } else {
      out.push({ label: 'fallback', status: 'skip', detail: 'none configured (optional)' });
    }
  } catch { /* fallback is best-effort */ }

  // openai-compatible connection mode, per leg: is the server driven the way
  // it wants to be? Probed fresh here (the doctor is occasional), never read
  // stale off a call path. A server that is down keeps its earlier verdict, and
  // the finding's text says so.
  for (const [label, legOf] of [
    ['connection mode', primaryLeg],
    ['fallback connection mode', fallbackLeg],
  ] as const) {
    try {
      const leg = legOf();
      if (leg?.cfg?.provider !== 'openai-compatible') continue;
      // The operator's own choice: resolveCompatibleMode keeps 'auto' here
      // when it rewrote compatibleMode to the detected value.
      const setting = leg.cfg.compatibleModeSetting ?? leg.cfg.compatibleMode;
      const detection = await detectCompatibleMode(leg.cfg);
      out.push(compatModeFinding(label, setting, detection, agentRecoveryRate(leg, recentCalls)));
    } catch { /* a leg that cannot be built is reported by the provider rows */ }
  }

  // Reachability cannot diagnose a provider whose generation slot is stuck.
  // Keep this finding independent of probes and cached/LLM-generated reviews.
  const generation = generationHealthSnapshot();
  out.push({
    label: 'generation health',
    status: generation.status === 'fail' ? 'fail' : generation.status === 'idle' ? 'skip' : 'ok',
    detail: `${generation.inFlightCount} client-observed in-flight generation(s) · oldest age ${generation.oldestInFlightAgeMs == null ? 'none' : `${Math.floor(generation.oldestInFlightAgeMs)}ms`} · ${generation.status} · process-local, not provider queue depth`,
    hint: generation.status === 'fail'
      ? 'An observed generation is stale or recently timed out. Check the provider and requestTimeoutMs; client abort does not guarantee release of the remote inference slot. /doctor/llm has live target details.'
      : generation.status === 'idle' ? 'No observed generation failure; endpoint capacity is not measured.' : undefined,
  });

  // Calls going to the backup instead of the primary — the same record /debug
  // shows. Inside a sticky window those calls carry no failover record of
  // their own, so this is where the operator learns why.
  const routing = failoverRoutingSnapshot();
  if (routing) {
    const next = typeof routing.retryPrimaryAt === 'number'
      ? `primary tried again in ${Math.max(1, Math.ceil((routing.retryPrimaryAt - Date.now()) / 1000))} s`
      : 'the next call tries the primary first';
    out.push({
      label: 'backup routing',
      status: 'warn',
      detail: `${routing.reason} — ${routing.calls} call${routing.calls === 1 ? '' : 's'} sent to ${routing.model}${routing.lastOk === false ? ', which failed too' : ''}; ${next}`,
      hint: 'Calls return to the primary as soon as it answers. A refused connection is probed every 30 s; a 5xx or a hung model is retried after 90 s, or at once if the backup also fails.',
    });
  }

  // Paused targets (llm/internal/core/hold.ts): a refusal — a spent monthly
  // cap, a rejected key — or repeated failures. Calls to them fail at once
  // without a request until the hold expires.
  for (const h of holdsSnapshot()) {
    const mins = Math.max(1, Math.ceil((h.retryAt - Date.now()) / 60_000));
    out.push({
      label: 'paused calls',
      status: h.kind === 'refused' ? 'fail' : 'warn',
      detail: `${h.target} ${h.kind === 'refused' ? 'refused' : 'keeps failing'} (${h.reason}) — paused, tried again in ${mins} min; ${h.heldCalls} call${h.heldCalls === 1 ? '' : 's'} held back`,
      hint: h.kind === 'refused'
        ? 'The provider will keep refusing until something changes: a monthly cap resets on the 1st, or upgrade the plan or fix the key. One call an hour checks. A manual press (Say, a segment, a skill, a voice preview) or a new key in Settings tries again at once, and so does a new model when the refusal was the model’s own.'
        : 'The provider is down or overloaded. Calls back off (30 s up to 15 min) and resume as soon as one succeeds.',
    });
  }

  // Recent error rate from the in-memory ring.
  const recent = recentCalls.slice(0, 20);
  if (recent.length) {
    const fails = recent.filter((c) => c && c.ok === false).length;
    const rate = Math.round((fails / recent.length) * 100);
    out.push({
      label: 'recent calls',
      status: rate === 0 ? 'ok' : rate < 30 ? 'warn' : 'fail',
      detail: `${fails}/${recent.length} failed (${rate}%)`,
      hint:
        rate >= 30
          ? 'High failure rate. Confirm the model is loaded and the host is responsive (Debug → recent LLM calls has the errors).'
          : undefined,
    });
  } else {
    out.push({ label: 'recent calls', status: 'skip', detail: 'no calls yet' });
  }

  // Structured-output health — the silent failure mode behind "the model
  // responds but features quietly break". djObject calls (DJ Doc's own AI review,
  // the request matcher, the pool picker, the library tagger) need the model to
  // emit JSON matching a strict shape; a weak model returns the wrong shape, the
  // call fails Zod validation and the feature degrades or falls back unnoticed.
  // We catch it deterministically here precisely because a model this broken ALSO
  // breaks the AI review that would otherwise explain it to the operator.
  const schemaFails = recentCalls.filter(isSchemaFailure);
  if (schemaFails.length) {
    const kinds = [...new Set(schemaFails.map((c) => c.kind).filter(Boolean))];
    out.push({
      label: 'structured output',
      status: schemaFails.length >= 3 ? 'fail' : 'warn',
      detail: `${schemaFails.length} schema-validation failure(s)${kinds.length ? ` · ${kinds.join(', ')}` : ''}`,
      hint:
        'The model is returning JSON that does not match the required shape, so these features fall back or go silent (DJ Doc’s own AI review is one of them). It’s the classic sign of a model that’s weak at schema-constrained output — usually a code-specialised or very small model. Switch Settings → LLM provider to a general instruction-tuned model (a ~12B+ local or a capable cloud model), and try turning Chain-of-thought OFF in Settings → LLM provider — “thinking” output can corrupt the JSON.',
    });
  }

  // Model class — weigh the chosen model's *name* against how it's being used.
  // Heuristic only (name-based), so it never fails, only warns: a code-specialised
  // model is tuned for programming rather than DJ links / structured picks, and a
  // small model driving Agentic Tools tends to time out into the pool.
  // With per-call models the picks may run on another model than the leg's
  // own (schemas/llm-call-models.ts): the size concern is the pick model's,
  // and a code model is flagged wherever it serves.
  const routes = settingsAgentRoutes(s?.llm);
  const pickModel = pickModelLabel();
  const legModel = activeModelLabel();
  const codeModel = [pickModel, legModel].find((label) => modelClassConcern(label, false)?.kind === 'code');
  const concern = codeModel ? { kind: 'code' as const } : modelClassConcern(pickModel, routes.picks);
  if (concern?.kind === 'code') {
    out.push({
      label: 'model class',
      status: 'warn',
      detail: `${codeModel} looks code-specialised`,
      hint: 'Code models are tuned for programming, not natural-language DJ links or schema-constrained JSON — they tend to write stiff intros and fail structured picks (the request matcher, Track Shortlist, the pool picker and this very report). Prefer a general instruction-tuned model in Settings → LLM provider.',
    });
  } else if (concern?.kind === 'small') {
    out.push({
      label: 'model class',
      status: 'warn',
      detail: `~${concern.sizeB}B model with Agentic Tools selected${pickModel !== legModel ? ` (${pickModel}, the picks' own model)` : ''}`,
      hint: 'Agentic Tools wants a ~12B-class (or good cloud) model; smaller models often time out into the pool fallback or fail structured picks. Either pick a larger model, or switch Settings → Music selection to Track Shortlist, where the controller builds the shortlist and the model makes one bounded choice.',
    });
  }

  // Track selection route. Both are supported choices, so neither warns; DJ Doc
  // weighs the route against the model size + host resources in its review.
  out.push({
    label: 'track selection',
    status: 'ok',
    detail: routes.picks
      ? 'Agentic Tools — model-led library search (wants ~12B+ / good cloud model)'
      : 'Track Shortlist — controller-built shortlist, one bounded model choice',
    // Not a fault (Shortlist is a supported route), but the one upgrade that
    // changed behaviour unasked, so it is named until a save records it.
    hint: candidatePoolMigrated
      ? 'This station used the retired Candidate Pool and was moved to Track Shortlist, its replacement. Keep it, or switch to Agentic Tools in Settings → Music selection; saving any setting records the choice and clears this note.'
      : undefined,
  });

  // Chain-of-thought (reasoning) — on costs latency + tokens; only worth it on a
  // capable model where link quality beats speed. Surfaced so DJ Doc can advise.
  out.push({
    label: 'chain-of-thought',
    status: 'ok',
    detail: s?.llm?.reasoning ? 'reasoning ON (thinking models; slower, pricier)' : 'reasoning OFF (faster, cheaper — good for small/local models)',
  });

  // Agent deadline — the wall-clock budget before the agentic picker falls back
  // to the pool. Reasoning/cloud models routinely need 20–40s.
  const deadlineMs = Number(s?.llm?.agentTimeoutMs);
  if (Number.isFinite(deadlineMs) && deadlineMs > 0) {
    out.push({
      label: 'agent deadline',
      status: 'ok',
      detail: `${Math.round(deadlineMs / 1000)}s before falling back to the pool`,
      hint: deadlineMs < 20000
        ? 'Tight — reasoning-heavy or cloud models routinely need 20–40s, so the agent may keep falling back. Raise it if you run a slow model.'
        : undefined,
    });
  }

  return out;
}

export async function checkNavidrome(): Promise<Finding[]> {
  const out: Finding[] = [];
  const failover = failoverState();
  // While failed over, the live connection is the station's Navidrome directly.
  const routerMode = currentSelection().mode === 'router' && !failover.active;

  if (failover.active) {
    out.push({
      label: 'failover',
      status: 'warn',
      detail: `music router down since ${failover.since} (${failover.reason}) — playing Navidrome directly`,
      hint: 'The station keeps playing, with the same track ids. Check the router service (docker compose ps router) and its logs; it moves back on its own once the router answers.',
    });
  }

  const p = await subsonic.ping();
  out.push({
    label: 'connectivity',
    status: p.ok ? 'ok' : 'fail',
    detail: p.ok ? `${routerMode ? 'music router' : 'Navidrome'} at ${config.navidrome.url} · authenticated` : p.reason || 'unreachable',
    hint: p.ok
      ? undefined
      : routerMode
        ? 'The picker has no music without the music router. Check the router service is running (docker compose ps router) and its logs.'
        : 'The picker has no music source without Navidrome. Check the URL / username / password in Admin → Music source, and that Navidrome is up.',
  });

  // Router mode: the router answering says nothing about the library behind
  // it, so each source reports its own health (#692).
  if (routerMode) out.push(...(await checkMusicRouter()));

  // Whether library.db and playlists.db on disk are still the files the
  // controller has open, from the hourly check (music/library-file-watch.ts):
  // read here, never re-checked.
  for (const watch of STATE_FILE_WATCHES) out.push(watch.finding(Date.now()));

  // Recent call error rate across all endpoints.
  try {
    const snap = subsonicLog.snapshot();
    const calls = snap.endpoints.reduce((n: number, e) => n + e.calls, 0);
    const errs = snap.endpoints.reduce((n: number, e) => n + e.errors, 0);
    if (calls > 0) {
      const rate = Math.round((errs / calls) * 100);
      out.push({
        label: 'call errors',
        status: rate === 0 ? 'ok' : rate < 10 ? 'warn' : 'fail',
        detail: `${errs}/${calls} calls errored (${rate}%)`,
        fix: rate > 0 ? { id: 'subsonic-reset', label: 'Reset stats' } : undefined,
      });
    } else {
      out.push({ label: 'call errors', status: 'skip', detail: 'no calls yet' });
    }
  } catch { /* tracker is best-effort */ }

  // Navidrome's "Report Real Path" on SUB/WAVE's own players — read only; the
  // switch is the opt-in setting or the Music source page's button. The Doctor
  // runs unattended every night, so with the opt-in off it stays out of
  // Navidrome's own API and skips.
  if (p.ok) {
    try {
      const st = await passiveRealPathStatus();
      const localMount = !!process.env.MUSIC_LIBRARY_PATH;
      const sample = st.state === 'on' && localMount ? await sampleLocalPaths() : null;
      out.push({ label: 'real file paths', ...realPathFinding(st, { localMount, sample }) });
    } catch { /* never throws; belt and braces */ }
  }

  // Mood-tag coverage — the picker leans on these tags to match the vibe.
  try {
    await library.load();
    const st = library.stats();
    out.push({
      label: 'mood-tag coverage',
      status: st.total > 0 ? 'ok' : 'warn',
      detail:
        st.total > 0
          ? `${st.total} tracks tagged · ${st.distinctArtists} artists`
          : 'no tracks tagged yet',
      hint:
        st.total > 0
          ? undefined
          : 'The picker matches tracks to the time-of-day / weather mood via these tags. Tag the library so it has something to work with.',
      fix: st.total === 0 ? { id: 'tag-library', label: 'Tag library' } : undefined,
    });
  } catch (err) {
    out.push({ label: 'mood-tag coverage', status: 'skip', detail: err?.message || 'library unavailable' });
  }

  // Embedding model perf advisory — a heavy LOCAL embedding model (bge-m3,
  // *-large) is the quiet cause of slow re-embeds + Ollama RAM thrash on a
  // CPU/NAS box. The model name decides whether to ask; Ollama's /api/ps
  // decides where it runs (#2406). Wholly in GPU VRAM clears the warning; a
  // partial offload still runs its CPU layers on the host, so it stays a
  // warning that says how much of the model the GPU holds.
  try {
    const adv = embeddings.embeddingPerfAdvisory();
    const placement: OllamaModelPlacement = adv.heavy && adv.local && adv.provider === 'ollama' && adv.ollamaUrl
      ? await ollamaModelPlacement(adv.model, adv.ollamaUrl)
      : { where: 'unknown' };
    const onGpu = placement.where === 'gpu';
    const flag = adv.heavy && adv.local && !onGpu;
    const where = onGpu
      ? ' · GPU (VRAM)'
      : placement.where === 'partial'
        ? ` · heavy for a local host · partly on GPU (${placement.vramPercent}% in VRAM)`
        : flag ? ' · heavy for a local host' : '';
    out.push({
      label: 'embedding model',
      status: flag ? 'warn' : 'ok',
      detail: `${adv.provider}:${adv.model}${where}`,
      hint: flag
        ? `This is a large local embedding model — roughly 3–4× the size and 2–3× slower per track than the default nomic-embed-text, with bigger vectors (slower KNN, more RAM). On a CPU / NAS host it dominates re-embed time and can thrash Ollama when RAM is tight (it reloads the model between calls).${placement.where === 'partial' ? ' Ollama has only part of it in GPU VRAM, so the rest runs on the CPU; free VRAM or use a smaller model to fit it whole.' : ''} Unless you have a GPU or specifically need its multilingual / long-context quality, switch Settings → Library tagger → Embedding server → Model to nomic-embed-text, then re-embed (Library → Maintenance → Re-embed all tracks).`
        : undefined,
    });
  } catch { /* embedding cfg unavailable — skip silently */ }

  return out;
}

// Where Ollama has `model` loaded right now, from its /api/ps runner list:
//   gpu      — wholly in VRAM (size_vram >= size)
//   partial  — split, some layers on the CPU (0 < size_vram < size)
//   unknown  — not loaded (idle keep_alive unloads it), CPU only, an entry
//              without a usable size, or any error/timeout.
// Best-effort and fails closed: anything short of a whole-GPU answer leaves the
// heavy-model warning up, and an operator on a GPU host can dismiss it (#2406).
export type OllamaModelPlacement =
  | { where: 'gpu' }
  | { where: 'partial'; vramPercent: number }
  | { where: 'unknown' };

export async function ollamaModelPlacement(
  model: string,
  baseUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<OllamaModelPlacement> {
  const unknown: OllamaModelPlacement = { where: 'unknown' };
  const target = (model || '').trim().toLowerCase();
  const base = (baseUrl || '').trim().replace(/\/+$/, '');
  if (!target || !base) return unknown;
  try {
    const res = await fetchImpl(`${base}/api/ps`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return unknown;
    const body = (await res.json()) as {
      models?: Array<{ name?: string; model?: string; size?: number; size_vram?: number }>;
    };
    const list = Array.isArray(body?.models) ? body.models : [];
    const targetBare = target.split(':')[0];
    const namesOf = (e: (typeof list)[number]) => [e?.name, e?.model]
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .map((v) => v.trim().toLowerCase());
    // An exact tag wins over another tag of the same model; a bare configured
    // name (`bge-m3`) matches Ollama's implied `:latest`.
    const entry = list.find((e) => namesOf(e).includes(target))
      ?? list.find((e) => namesOf(e).some((n) => n.split(':')[0] === targetBare));
    if (!entry) return unknown;
    const vram = Number(entry.size_vram);
    const size = Number(entry.size);
    if (!Number.isFinite(vram) || vram <= 0) return unknown;
    if (!Number.isFinite(size) || size <= 0) return unknown;
    if (vram >= size) return { where: 'gpu' };
    // Floor so a nearly-whole offload never reads as 100%.
    return { where: 'partial', vramPercent: Math.floor((vram / size) * 100) };
  } catch {
    return unknown;
  }
}

async function checkMusicRouter(): Promise<Finding[]> {
  const out: Finding[] = [];
  try {
    const status = await routerStatus();
    if (status.configError) {
      out.push({
        label: 'router selection',
        status: 'fail',
        detail: status.configError,
        hint: 'The router refused the saved selection and kept serving the previous one. Fix it in Admin → Music source.',
      });
    }
    if (!status.active.length) {
      out.push({ label: 'music source', status: 'fail', detail: 'no source selected', hint: 'Choose one in Admin → Music source.' });
    }
    for (const a of status.active) {
      const st = a.health.stats;
      out.push({
        label: `source: ${a.label}`,
        status: a.health.state === 'healthy' ? 'ok' : 'fail',
        detail: a.health.state === 'healthy'
          ? (st ? `${st.songs.toLocaleString('en-GB')} songs · ${st.albums.toLocaleString('en-GB')} albums · ${st.artists.toLocaleString('en-GB')} artists` : 'answering')
          : a.health.error || a.health.state,
        hint: a.health.state === 'healthy' ? undefined : `The router cannot reach ${a.label}. Check its URL and credentials in Admin → Music source, and that the server is up.`,
      });
    }
    const broken = status.plugins.filter((pl) => pl.error);
    if (broken.length) {
      out.push({
        label: 'plugins',
        status: 'warn',
        detail: broken.map((pl) => `${pl.name}: ${pl.error}`).join('; '),
        hint: 'These installed plugins failed to load and cannot be selected. See Admin → Music source.',
      });
    }
  } catch (err: any) {
    out.push({ label: 'music router', status: 'fail', detail: err?.message || 'unreachable' });
  }
  return out;
}

// Cached live-config Navidrome connectivity for the always-on admin banner.
// The banner polls this from every admin page every ~30s; a short cache keeps
// that from becoming a steady drip of Subsonic `ping` calls (and shields a
// flapping Navidrome). Shares subsonic.ping() — the same never-throwing check
// checkNavidrome() uses — so the banner and the Doctor's connectivity finding
// can never disagree.
let navidromeCache: { at: number; result: { ok: boolean; reason?: string } } | null = null;
const NAVIDROME_TTL_MS = 20_000;

export async function navidromeConnectivity(): Promise<{
  ok: boolean;
  reason?: string;
  url: string;
  mode: 'navidrome' | 'router';
}> {
  const now = Date.now();
  if (!navidromeCache || now - navidromeCache.at > NAVIDROME_TTL_MS) {
    navidromeCache = { at: now, result: await subsonic.ping() };
  }
  // The banner names what is down: the router in music-router mode (#692).
  return { ...navidromeCache.result, url: config.navidrome.url, mode: currentSelection().mode };
}

// Drop the cached ping so the banner/Doctor re-probe immediately — called when
// the admin saves new Navidrome creds, where a stale "down" result would keep
// the red banner up for the TTL even though the fix just landed.
export function clearNavidromeCache() {
  navidromeCache = null;
}

export async function checkBroadcast(): Promise<Finding[]> {
  const out: Finding[] = [];

  // Icecast — is anything actually being served, and to whom.
  try {
    const st = getStreamStatus();
    out.push({
      label: 'Icecast stream',
      status: st.online ? 'ok' : 'fail',
      detail: st.online
        ? `online · ${st.listeners?.current ?? 0} listening · ${st.bitrate ?? '?'}kbps`
        : 'offline — nothing on /stream.mp3',
      hint: st.online
        ? undefined
        : 'Liquidsoap may have dropped its Icecast connection. A mixer restart reconnects it.',
      fix: st.online ? undefined : { id: 'restart-mixer', label: 'Restart mixer' },
    });
  } catch (err) {
    out.push({ label: 'Icecast stream', status: 'skip', detail: err?.message || 'status unavailable' });
  }

  // Liquidsoap telnet — proves the mixer process is alive and reachable. Reads
  // FRESH, never the /settings badge's cached figure: "proves" is the whole
  // contract here, and a cached reading would let Doctor report a dead mixer as
  // reachable. Doctor is operator-triggered, so the extra connection is rare.
  try {
    const on = await streamStatusFresh();
    out.push({
      label: 'mixer (Liquidsoap)',
      status: on ? 'ok' : 'warn',
      detail: on ? 'telnet reachable · stream on' : 'telnet reachable · stream off',
      fix: on ? undefined : { id: 'restart-mixer', label: 'Restart mixer' },
    });
  } catch (err) {
    out.push({
      label: 'mixer (Liquidsoap)',
      status: 'fail',
      detail: `telnet unreachable: ${err?.message || 'no response'}`,
      hint: 'The mixer process may be down or restarting. Check broadcast logs.',
      fix: { id: 'restart-mixer', label: 'Restart mixer' },
    });
  }

  // A library mount only counts if the mixer can read it: Liquidsoap opens the
  // file, in another container. Asks afresh, as the check above does.
  const mount = process.env.MUSIC_LIBRARY_PATH;
  if (mount) {
    const proof = await proveLibraryMount().catch(() => null);
    out.push({ label: 'library mount', ...libraryMountFinding(proof ?? { mount, state: 'unknown', sample: null }) });
  }

  return out;
}

// Can this rescue engine speak right now, on this provider? checkTts passes
// tts.engineUsable, the probe the rescue chain itself runs, so the Doctor and
// the chain agree on what gets skipped.
export type RescueUsable = (engine: string, cloudProvider: string | null) => boolean;

// Co-hosted shows whose hosts have no rescue voice that would help (#2029).
// When a host's engine fails mid-render the line is rescued in the station's
// fallback voice — one voice for every host, so a co-host can air sounding like
// the other. A host is covered only by a rescue voice of its own that the chain
// would actually reach, so three things count as none:
//   - no rescue voice at all;
//   - one on the same target as the host's own voice (engine, plus provider for
//     cloud: sameTtsTarget, the chain's own exclusion), dropped as "the thing
//     that just failed" before it is tried;
//   - one that can't speak (`usable`, e.g. a cloud provider with no key),
//     skipped by the chain's probe.
// And a rescue voice that is a co-host's own voice (same target AND voice), or
// two hosts on one show whose rescue voices are the same (`piper` with no voice
// twice, say), are the original bug in a new place, so those warn too. Static configuration only: nothing here judges whether two
// DIFFERENT voices sound alike. Null when no show has two or more hosts, so a
// solo station sees no new finding.
export function coHostRescueFinding(
  s: StationSettings | null,
  usable: RescueUsable = () => true,
): Finding | null {
  const personas = Array.isArray(s?.personas) ? s.personas : [];
  const shows = Array.isArray(s?.shows) ? s.shows : [];
  const byId = new Map(personas.filter((p) => p?.id).map((p) => [p.id, p]));
  const defaultProvider = s?.tts?.cloud?.provider ?? null;
  const label = (p: { id?: string; name?: string }) => p.name || p.id || 'unnamed';

  // Why this host's rescue voice can't help, or null when it can.
  type Host = NonNullable<StationSettings['personas']>[number];
  // The host's own voice, `inherit` resolved to the station default engine.
  const ownVoice = (p: Host) => {
    const own = resolvePersonaVoiceSlot(
      p.tts as Parameters<typeof resolvePersonaVoiceSlot>[0],
      s?.tts as Parameters<typeof resolvePersonaVoiceSlot>[1],
    );
    const engine = own?.engine || s?.tts?.defaultEngine || 'piper';
    return {
      engine,
      cloudProvider: engine === 'cloud' ? (own?.cloudProvider ?? null) : null,
      voice: own?.voice || '',
    };
  };
  const uncovered = (p: Host, rescue: RescueSlot | null): string | null => {
    if (!rescue) return 'no rescue voice';
    const provider = rescue.engine === 'cloud' ? (rescue.personaTts?.cloudProvider ?? null) : null;
    const own = ownVoice(p);
    const ownTarget = { engine: own.engine, cloudProvider: own.cloudProvider };
    if (sameTtsTarget({ engine: rescue.engine, cloudProvider: provider }, ownTarget, defaultProvider)) {
      return `rescue on their own engine, ${rescue.engine}`;
    }
    if (!usable(rescue.engine, provider)) {
      return `rescue ${rescue.engine}${provider ? `/${provider}` : ''} can't speak`;
    }
    return null;
  };
  // Same engine, provider (cloud only) and voice: the one rescue voice.
  const voiceKey = (v: { engine: string; cloudProvider?: string | null; voice?: string }) => [
    v.engine,
    v.engine === 'cloud' ? (v.cloudProvider || defaultProvider || '') : '',
    (v.voice || '').trim(),
  ].join('\u0000');
  const rescueKey = (rescue: RescueSlot) => voiceKey({ engine: rescue.engine, ...rescue.personaTts });

  let coHosted = 0;
  const problems: string[] = [];
  for (const show of shows) {
    const ids = [show?.personaId, ...(Array.isArray(show?.guestPersonaIds) ? show.guestPersonaIds : [])];
    const hosts = [...new Set(ids)]
      .map((id) => (typeof id === 'string' ? byId.get(id) : undefined))
      .filter((p): p is NonNullable<typeof p> => !!p);
    if (hosts.length < 2) continue;
    coHosted++;
    const showName = show.name || 'Untitled show';
    const shared = new Map<string, { names: string[]; rescue: RescueSlot }>();
    for (const p of hosts) {
      const rescue = personaRescueSlot(p.fallbackVoice as PersonaFallbackVoiceConfig | null, tts.ENGINES);
      const why = uncovered(p, rescue);
      if (why) {
        problems.push(`${showName}: ${label(p)} (${why})`);
      } else if (rescue) {
        const key = rescueKey(rescue);
        // A rescue that IS a co-host's own voice airs this host as that co-host.
        const twin = hosts.find((o) => o !== p && voiceKey(ownVoice(o)) === key);
        if (twin) {
          problems.push(`${showName}: ${label(p)} (rescue voice is ${label(twin)}'s own voice)`);
          continue;
        }
        const entry = shared.get(key) || { names: [], rescue };
        entry.names.push(label(p));
        shared.set(key, entry);
      }
    }
    for (const { names, rescue } of shared.values()) {
      if (names.length < 2) continue;
      const name = (rescue.personaTts?.voice || '').trim();
      const voice = name ? ` ${name}` : '';
      problems.push(`${showName}: ${names.join(', ')} share one rescue voice (${rescue.engine}${voice})`);
    }
  }
  if (!coHosted) return null;
  if (!problems.length) {
    return {
      label: 'co-host rescue voices',
      status: 'ok',
      detail: `every host on ${coHosted} co-hosted show${coHosted === 1 ? '' : 's'} has a rescue voice of their own`,
    };
  }
  return {
    label: 'co-host rescue voices',
    status: 'warn',
    detail: problems.join('; '),
    hint: "If a host's engine fails mid-render, their lines are rescued in the station's fallback voice — the same voice for every host, which can make one host sound like another. Give each host a Rescue voice in Personas → Voice that can speak, sits on a different engine from their own voice, and differs from each co-host's own voice and rescue voice (Piper with no voice picked is the same built-in voice for everyone).",
  };
}

export async function checkTts(s: StationSettings | null): Promise<Finding[]> {
  const out: Finding[] = [];

  let avail: Record<string, unknown> = {};
  try { avail = tts.availableEngines(); } catch { avail = {}; }

  // Which engines the operator wants vs. which are actually available. A
  // configured-but-unavailable engine silently falls back to Piper.
  const wanted = new Set<string>();
  const def = s?.tts?.defaultEngine;
  if (def) wanted.add(def);
  for (const v of Object.values(s?.tts?.byKind || {})) {
    if (typeof v === 'string' && v) wanted.add(v);
  }
  if (wanted.size === 0) wanted.add('piper');

  const unavailable = [...wanted].filter((e) => avail[e] === false);
  out.push({
    label: 'configured engines',
    status: unavailable.length === 0 ? 'ok' : 'warn',
    detail:
      unavailable.length === 0
        ? `${[...wanted].join(', ')} — available`
        : `unavailable: ${unavailable.join(', ')} (will fall back to Piper)`,
    hint:
      unavailable.length === 0
        ? undefined
        : 'A configured voice engine is unavailable, so the DJ speaks in the Piper fallback voice. Enable the engine (e.g. the tts-heavy profile / cloud key) or pick an available Engine in Settings → TTS voice.',
  });

  // Is the current persona's voice silently routing through a fallback?
  try {
    const { spoken } = tts.describeRouting();
    out.push({
      label: 'active routing',
      status: spoken.fellBack ? 'warn' : 'ok',
      detail: spoken.fellBack
        ? `requested ${spoken.requested ?? '?'} → using ${spoken.engine ?? '?'}`
        : `${spoken.engine ?? 'piper'}`,
    });
  } catch { /* routing snapshot is best-effort */ }

  const coHost = coHostRescueFinding(s, (engine, provider) => tts.engineUsable(engine, provider));
  if (coHost) out.push(coHost);

  return out;
}

// ---------------------------------------------------------------------------
// Connection mode (openai-compatible)
// ---------------------------------------------------------------------------

export interface AgentRecoveryRate {
  agentCalls: number;
  recoveries: number;
}

// How often this leg's recent tool-loop calls needed the done-only recovery
// ("agent stopped without calling done"). On a hosted API driven in local mode
// that is nearly every multi-round call, which is the runtime half of the
// evidence; the probe is the other half.
export function agentRecoveryRate(leg: Pick<Leg, 'label'>, calls: ReadonlyArray<any>): AgentRecoveryRate {
  const agent = calls.filter(c => c?.model === leg.label && typeof c?.via === 'string' && c.via.startsWith('ai-sdk:agent'));
  return { agentCalls: agent.length, recoveries: agent.filter(c => c.via.endsWith(':recovery')).length };
}

// A recovery on most of a handful of agent calls is a pattern, not a blip.
const RECOVERY_MIN_CALLS = 4;
const RECOVERY_SHARE = 0.5;

function recoveryPattern(r: AgentRecoveryRate): boolean {
  return r.agentCalls >= RECOVERY_MIN_CALLS && r.recoveries / r.agentCalls >= RECOVERY_SHARE;
}

function recoveryClause(r: AgentRecoveryRate): string {
  return r.agentCalls ? ` · ${r.recoveries}/${r.agentCalls} recent agent calls needed the done-only recovery` : '';
}

const MODE_NAME: Record<string, string> = {
  local: 'Self-hosted server',
  hosted: 'Hosted API or proxy',
  auto: 'Auto-detect',
};

// Pure: the setting, what the probe saw and the runtime recovery rate in, one
// finding out. Warns only on a mismatch with evidence behind it; an undecided
// probe is never a warning on its own.
export function compatModeFinding(
  label: string,
  setting: unknown,
  detection: CompatDetection,
  recovery: AgentRecoveryRate,
): Finding {
  const mode = setting === 'hosted' || setting === 'auto' ? setting : 'local';
  const seen = detection.mode ? `${detection.server ?? detection.mode} (${detection.evidence})` : `undetected (${detection.evidence})`;

  if (mode === 'auto') {
    return {
      label,
      status: 'ok',
      detail: `${MODE_NAME.auto} → ${detection.mode ?? 'local'} · ${seen}${recoveryClause(recovery)}`,
      hint: detection.mode ? undefined : 'Auto-detect found no positive evidence, so the connection runs as a self-hosted server. If it is a cloud API or proxy, set the mode to Hosted API or proxy.',
    };
  }
  if (mode === 'local' && (detection.mode === 'hosted' || (!detection.mode && recoveryPattern(recovery)))) {
    return {
      label,
      status: 'warn',
      detail: `${MODE_NAME.local}, but this looks like a hosted API · ${seen}${recoveryClause(recovery)}`,
      hint: 'Self-hosted mode forces the final tool call and sends llama.cpp sampling extras. A hosted API or proxy does not honour the forced call after several tool rounds, so agent runs stop without committing and fall to the recovery path (slower, more tokens). Set Settings → LLM provider → connection mode to Auto-detect or Hosted API or proxy.',
    };
  }
  if (mode === 'hosted' && detection.mode === 'local') {
    return {
      label,
      status: 'warn',
      detail: `${MODE_NAME.hosted}, but the server identifies as ${seen}`,
      hint: 'Hosted mode drops the forced tool call and the repeat-penalty / context-size extras that small self-hosted models depend on, so structured picks can fail or loop. Set Settings → LLM provider → connection mode to Auto-detect or Self-hosted server.',
    };
  }
  return {
    label,
    status: 'ok',
    detail: `${MODE_NAME[mode]} · ${seen}${recoveryClause(recovery)}`,
  };
}
