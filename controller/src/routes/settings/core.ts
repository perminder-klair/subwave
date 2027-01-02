// The settings GET/POST plus the two credential writes (cloud secrets,
// Navidrome) that land outside settings.json.

import express from 'express';
import { isHosted, stripManagedSecrets, stripManagedSettings } from '../../setup/hosted.js';
import { navidromeEnvLocks } from '../../setup/navidrome-policy.js';
import { config, NAVIDROME_ENV_ENABLED } from '../../config.js';
import * as subsonic from '../../music/subsonic.js';
import { passiveRealPathStatus, realPathOptedIn, realPathStatus } from '../../music/navidrome-players.js';
import type { RealPathStatus } from '../../music/navidrome-players-policy.js';
import { clearPoolCache } from '../../music/picker.js';
import { clearNavidromeCache } from '../../doctor.js';
import { refreshAutoPlaylist } from '../../broadcast/scheduler.js';
import { applyNavidromeToLiveConfig, saveSetupConfig, storedNavidrome } from '../../setup/config.js';
import { currentSelection } from '../../setup/music-source.js';
import * as library from '../../music/library.js';
import * as jingles from '../../broadcast/jingles.js';
import * as settings from '../../settings.js';
import { BOUNDARY_MIN_PLAY_SEC, BOUNDARY_TOLERANCE_SEC } from '../../broadcast/show-boundary.js';
import * as tts from '../../audio/tts.js';
import * as remoteTts from '../../audio/remoteTts.js';
import * as chatterbox from '../../audio/chatterbox.js';
import * as piper from '../../audio/piper.js';
import * as llmProvider from '../../llm/provider.js';
import { queue } from '../../broadcast/queue.js';
import { updateEndingSteer } from '../../broadcast/takeover-steer.js';
import { handoverOffsetMinutes } from '../../broadcast/handover-policy.js';
import { autoReturnMinutes } from '../../broadcast/auto-return-policy.js';
import { streamStatus } from '../../broadcast/liquidsoap-control.js';
import { requireAdmin } from '../../middleware/auth.js';
import { validateSettingsBody } from '../../middleware/validate.js';
import { saveSecrets, SECRET_ENV_KEYS } from '../../setup/secrets.js';
import { forgetDiscogsRefusal } from '../../music/discogs.js';
import { forgetLastfmRefusal } from '../../music/lastfm.js';
import { stripSecretControlChars } from '../../schemas/settings.js';
import { takeoverShowId } from '../../schemas/schedule.js';
import { taggerView } from '../../broadcast/tagger.js';
import { wholeFileDecision } from '../../music/whole-file-switch.js';
import { scheduledTagView } from '../../broadcast/tag-schedule.js';
import { currentMode as budgetCurrentMode } from '../../broadcast/dj-budget.js';
import { skillCatalog } from '../../skills/_agent.js';
import { firecrawlKeySource, keenableKeySource, searchKeyRefusedBy } from '../../skills/web-search.js';
import { planLlmSwap, LlmSwapError } from '../../settings/llm-swap.js';
import { llmSwapFit } from '../../settings/llm-swap-fit.js';
import { recentCalls } from '../../llm/log.js';
import { prepareUpcomingGeneratedShows } from '../../broadcast/show-preparation.js';

// Mounted onto the parent settings router in ../settings.ts.
export const router = express.Router();

async function storedNavidromeView() {
  const nv = await storedNavidrome();
  return { url: nv.url, user: nv.user, passSet: !!nv.password };
}

// Everything the /settings UI needs, in one response.
router.get('/settings', requireAdmin, async (req, res) => {
  try {
    await library.load();
    await settings.load();
    // Redacted: secrets come back as "set"/"" and round-trip harmlessly.
    const s = settings.getRedacted();
    // A telnet failure must not 500 the whole settings load.
    let streamOnAir: boolean | null = null;
    try { streamOnAir = await streamStatus(); } catch {}
    // On air is resolved through getEffectivePersona (a live show's owner, else
    // the default), never activePersonaId, so a show override surfaces.
    const onAirPersona = settings.getEffectivePersona();
    const activeShow = settings.resolveActiveShow();
    const onAir = {
      personaId: onAirPersona?.id || '',
      // null means the default persona is on air.
      show: activeShow?.persona?.id ? { id: activeShow.id, name: activeShow.name } : null,
    };
    // Reference-WAV voices are shared by chatterbox + pocket-tts (#213).
    const customVoices = await chatterbox.listReferenceVoices();
    // Custom Piper voices in the same folder (#230), .onnx + .onnx.json pairs.
    const piperVoices = await piper.listPiperVoices();
    const voiceDir = chatterbox.voiceDir();
    res.json({
      autoPick: queue.effectiveAutoPick(),
      pickerBusy: queue.pickerBusy,
      streamOnAir,
      onAir,
      jingles: await jingles.list(),
      libraryStats: library.stats(),
      tagger: taggerView(),
      // The scheduled run's own record (#2282): last start, outcome, a hold.
      taggerSchedule: await scheduledTagView().catch(() => null),
      // Daily-token-budget tier (normal|soft|hard); 'normal' when the cap is off.
      budget: { mode: budgetCurrentMode() },
      // The whole-file analysis lane as it runs (music/whole-file-switch.ts):
      // `source: 'env'` locks the Library toggle, since ANALYZE_WHOLE_FILE set
      // either way overrules values.audio.wholeFile.
      wholeFileLane: wholeFileDecision(),
      ollama: { url: config.ollama.url, model: config.ollama.model },
      // Password never leaves the process (passSet only). Env flags are
      // per-field because server.ts applies setup-config per-field. This is
      // the DIRECT Navidrome connection: in music-router mode the live
      // connection points at the router, and these stay on file (#692).
      navidrome: {
        ...(await storedNavidromeView()),
        env: navidromeEnvLocks(NAVIDROME_ENV_ENABLED),
      },
      musicMode: currentSelection().mode,
      // What timezone '' (Auto) resolves to, for the UI's Auto label.
      serverTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      values: {
        jingleRatio: s.jingleRatio,
        // Who counts the tracks between jingles (#1619) — the admin control that
        // hands the rotate to the controller and writes the mixer's ratio 0.
        jingleRotate: s.jingleRotate,
        jinglePlacement: s.jinglePlacement,
        crossfadeDuration: s.crossfadeDuration,
        ducking: s.ducking,
        // Repaired on the way out via the same function the air path uses: a
        // profile switch or backup restore can seed an off-step value (#1576).
        handover: { offsetMinutes: handoverOffsetMinutes() },
        // Auto-return (S19): minutes a Manual station may sit with no DJ track queued.
        autoReturn: { minutes: autoReturnMinutes() },
        // The DJ Behaviour form saves and hydrates both live-mic controls here.
        mic: s.mic,
        djBehaviour: s.djBehaviour,
        maxTrackSeconds: s.maxTrackSeconds,
        maxTrackLengthMode: s.maxTrackLengthMode,
        // Crossfade-relative floor, shared with the admin/show UI so client
        // hints match server validation.
        minTrackSeconds: settings.minTrackSeconds(s),
        archive: s.archive,
        // Edited from the Backup panel, but saved through POST /settings.
        backups: s.backups,
        // Scheduled tagging (#2282), edited on the Library Tagger's Run tab.
        tagger: s.tagger,
        stream: s.stream,
        loudness: s.loudness,
        silenceTrim: s.silenceTrim,
        fadeAtShowEnd: s.fadeAtShowEnd,
        // Shortest playable track a boundary cut can arm on; a maxTrackSeconds
        // cap at or below this disables the feature. Served, never restated in
        // the UI, so the hint uses the number the drain uses.
        boundaryFadeMinTrackSeconds: BOUNDARY_MIN_PLAY_SEC + BOUNDARY_TOLERANCE_SEC,
        station: s.station,
        stationDescription: s.stationDescription,
        timezone: s.timezone,
        locale: s.locale,
        theme: s.theme,
        festivals: s.festivals,
        moods: s.moods,
        moodSchedule: s.moodSchedule,
        weatherMoods: s.weatherMoods,
        weather: s.weather,
        djPrompt: s.djPrompt,
        djPrompts: s.djPrompts,
        activeDjPromptId: s.activeDjPromptId,
        djHouseRules: s.djHouseRules,
        personas: s.personas,
        subShows: s.subShows,
        activePersonaId: s.activePersonaId,
        shows: s.shows,
        schedule: s.schedule,
        djTalkOnlyBetweenTracks: s.djTalkOnlyBetweenTracks,
        pauseTalkMinSeconds: s.pauseTalkMinSeconds,
        tts: s.tts,
        llm: s.llm,
        search: s.search,
        embedding: s.embedding,
        likes: s.likes,
        // The Listeners form hydrates the Lyrics switch from this, and saves it
        // with likes; omit it and every likes save turns the panel off.
        lyrics: s.lyrics,
        // The admin form hydrates the album-cooldown/min-length inputs from
        // this; omit it and the next save on that card zeroes them.
        picker: s.picker,
        audio: s.audio,
        transitions: s.transitions,
        sfx: s.sfx,
        beds: s.beds,
        ui: s.ui,
        scrobble: s.scrobble,
        // privacy.password arrives redacted ('set'/'').
        privacy: s.privacy,
        alexa: s.alexa,
        requests: s.requests,
      },
      defaults: {
        // Shown by the UI when djPrompt is "".
        djPrompt: settings.DEFAULT_DJ_PROMPT_TEMPLATE,
        personas: settings.getDefaults().personas,
        tts: settings.getDefaults().tts,
        llm: settings.getDefaults().llm,
        search: settings.getDefaults().search,
        locale: settings.getDefaults().locale,
      },
      tts: {
        engines: tts.ENGINES,
        available: tts.availableEngines(),
        kokoroVoices: settings.KOKORO_VOICES,
        kokoroVoiceLanguages: settings.KOKORO_VOICE_LANGUAGES,
        kokoroLangs: settings.KOKORO_LANGS,
        voiceDir,
        piperVoices,
        chatterboxVoices: customVoices,
        // Alias of voiceDir, kept for older UI builds.
        chatterboxVoiceDir: voiceDir,
        pocketTtsVoices: settings.POCKET_TTS_VOICES,
        pocketTtsLanguages: settings.POCKET_TTS_LANGUAGES.map(id => ({
          id,
          label: settings.POCKET_TTS_LANGUAGE_LABELS[id],
        })),
        pocketTtsVoiceLanguages: settings.POCKET_TTS_VOICE_LANGUAGES,
        pocketTtsCustomVoices: customVoices,
        cloudProviders: settings.TTS_CLOUD_PROVIDERS,
        frequencies: settings.FREQUENCIES,
        // Live mood names from the operator-editable vocabulary.
        moods: settings.moodVocab(),
      },
      llm: {
        providers: settings.LLM_PROVIDERS,
        active: llmProvider.activeModelLabel(),
        // What an `auto` connection mode resolved to, per leg (null until the
        // first probe finishes). Read-only display for the mode selector.
        compatDetection: compatDetectionView(),
      },
      embedding: {
        // Embedding-capable providers only, a strict subset of llm.providers,
        // so a chat-only provider can't be chosen here (#493).
        providers: settings.EMBEDDING_PROVIDERS,
      },
      search: {
        providers: settings.SEARCH_PROVIDERS,
        // 'settings' | 'env' | null: where the key a Keenable search sends comes
        // from. The env flag below can't tell a keen_ key from a Tavily one.
        keenableKeySource: keenableKeySource(),
        // The same answer for Firecrawl; null with a key on file means that key
        // is another provider's, and searches refuse it.
        firecrawlKeySource: firecrawlKeySource(),
        // The keyed providers (Tavily, Brave, Firecrawl, Outcrawl, SpecStream) that would refuse the
        // key on file, so the page can warn for whichever one is picked.
        keyRefusedBy: searchKeyRefusedBy(),
      },
      // Which writable keys (SECRET_ENV_KEYS) are present in the environment,
      // as booleans only; the UI keys its "key missing" alerts off this.
      env: Object.fromEntries(SECRET_ENV_KEYS.map(k => [k, !!process.env[k]])),
      skills: { catalog: skillCatalog() },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// The last connection-mode detection for each openai-compatible leg, trimmed
// to what the admin form shows. Cache reads only: a GET never starts a probe.
function compatDetectionView() {
  const view = (cfg: any) => {
    if (cfg?.provider !== 'openai-compatible') return null;
    const d = llmProvider.cachedCompatDetection(cfg);
    return d ? { mode: d.mode, server: d.server, evidence: d.evidence } : null;
  };
  const llm = settings.get().llm;
  return { primary: view(llm), fallback: llm?.fallback?.enabled ? view(llm.fallback) : null };
}

// One booth line per `auto` openai-compatible leg, and per per-call model it
// routes to, naming the mode it resolved to and why. Shared by boot (server.ts) and the save below, so both say it
// the same way. Never throws.
export async function logCompatDetection(): Promise<void> {
  try {
    for (const { leg, model, detection } of await llmProvider.warmCompatDetection()) {
      queue.log('scheduler', `LLM connection mode (${leg}${model ? `, per-call model ${model}` : ''}): auto → ${detection.mode ?? 'local'} · ${detection.server ?? 'undetected'} (${detection.evidence})`);
    }
  } catch { /* detection is advisory */ }
}

// Update values; returns { requiresRestart } for mixer-affecting keys.
// validateSettingsBody() rejects unknown top-level keys HERE and not in
// settings.update(): backup restore hands update() a whole settings.json, and
// a key from a newer version must cost one setting, not the whole restore.
router.post('/settings', requireAdmin, validateSettingsBody(), async (req, res) => {
  // A steer starts and ends through /steer, which serialises the write, works
  // out its opening tracks, clears a takeover and refuses a window that has
  // already run out. Through here it would do none of that.
  if (req.body && typeof req.body === 'object' && 'steer' in req.body) {
    return res.status(400).json({ error: 'start or clear a steer with POST or DELETE /steer' });
  }
  try {
    const artistSpacing = settings.get().llm.artistVarietyWindow;
    // A hosted station's LLM route and voice engine belong to its box agent
    // (setup/hosted.ts): those keys are dropped, the rest of the save applies.
    const { patch: body, dropped } = stripManagedSettings(req.body || {}, {
      defaultEngine: (settings.get() as any)?.tts?.defaultEngine,
    });
    const previous = settings.get();
    const validate = (before: any, next: any) => {
      const target = takeoverShowId(next.scheduleOverride);
      const show = next.shows?.find((item: any) => item.id === target);
      if (show?.generation?.mode !== 'generated') return;
      const oldShow = before.shows?.find((item: any) => item.id === target);
      if (JSON.stringify(before.scheduleOverride) !== JSON.stringify(next.scheduleOverride)
        || JSON.stringify(oldShow) !== JSON.stringify(show)) {
        throw new Error('Prepare a Sub/Show template before starting its takeover.');
      }
    };
    // A takeover saved here ends a running steer, as one pinned through
    // /schedule/override does (broadcast/takeover-steer.ts).
    const result = 'scheduleOverride' in body
      ? (await updateEndingSteer(body, { validate })).result
      : await settings.update(body, { validate });
    const preparationInputs = (s: any) => JSON.stringify([
      s.schedule, s.scheduleOverride, s.shows, s.personas, s.subShows,
      s.timezone, s.locale, s.moods, s.llm.artistVarietyWindow,
    ]);
    if (artistSpacing !== settings.get().llm.artistVarietyWindow || preparationInputs(previous) !== preparationInputs(settings.get())) {
      void prepareUpcomingGeneratedShows()
        .catch(err => queue.log('error', `[shows] generated show preparation failed after Sub/Shows settings change: ${err.message}`));
    }
    // context.ts reads the live settings cache, so the update already applies;
    // the route only owns the operator-facing log.
    if ('weather' in (req.body || {})) {
      queue.log(
        'scheduler',
        `weather location → ${result.saved.weather.locationName} (${result.saved.weather.units}) · on air → ${settings.resolveOnAirLocation(result.saved)}`,
      );
    }
    if (result.requiresRestart) {
      queue.log('scheduler', `mixer settings changed — Liquidsoap restart required`);
    }
    // Re-detect a changed LLM connection in the background: the save must not
    // wait on a probe of a server that may be down.
    if (body?.llm !== undefined) void logCompatDetection();
    // A Last.fm key saved here (Listeners → Last.fm) is asked again, even one
    // Last.fm refused before: its owner may have taken Pro since (lastfm.ts).
    if (body?.scrobble?.lastfm?.apiKey !== undefined) forgetLastfmRefusal();
    // Re-probe now so the admin badge doesn't wait out the 30s probe tick.
    if (body?.tts?.remote?.url !== undefined) {
      await remoteTts.refresh();
    }
    res.json(dropped.length ? { ...result, managed: dropped } : result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// "Swap with primary" (settings/llm-swap.ts owns what moves and what stays).
// The preview and the write both plan from the stored settings here, so what
// the confirm dialog says will be pinned is exactly what the swap pins.
// The embedding leg is planned from the servers it actually REACHES: a blank
// Ollama or locca URL resolves to a built-in default only at call time, and
// pinned as blank it would follow whatever server the incoming primary names.
function planSwap() {
  const embedding = llmProvider.resolveEmbeddingCfg();
  return planLlmSwap(
    settings.get(),
    {
      ...embedding,
      ollamaUrl: llmProvider.embeddingInfoOf(embedding).ollamaUrl || embedding.ollamaUrl,
      baseUrl: llmProvider.embeddingBaseUrl(embedding),
    },
    !!process.env.EMBEDDING_API_KEY,
  );
}

// What the backup may not suit once it is primary, for the swap's confirm
// dialog: the agentic routes are set in Music selection / DJ behaviour, not on
// the LLM page. Read-only, and a warning only — settings/llm-swap-fit.ts. Also
// previews which inherited Library-tagger values the swap would pin.
router.get('/settings/llm/swap/fit', requireAdmin, async (_req, res) => {
  try {
    await settings.load();
    const llm = settings.get().llm;
    const fit = llmSwapFit(llm, recentCalls, {
      backup: llm.fallback ? llmProvider.legLabel(llm.fallback) : undefined,
      primary: llmProvider.legLabel(llm),
    });
    let embedding: { pinned: string[]; keyNotPinned: boolean } = { pinned: [], keyNotPinned: false };
    try {
      const { pinned, keyNotPinned } = planSwap();
      embedding = { pinned, keyNotPinned };
    } catch (err) {
      if (!(err instanceof LlmSwapError)) throw err;
    }
    res.json({ ...fit, embedding });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// The swap itself: the backup leg becomes the primary and vice versa, in one
// save through settings.update(). Built here, not in the browser, because the
// admin UI only ever sees a leg's headers redacted. Answers only the receipt —
// never update()'s raw `saved`, which carries unredacted keys and header values.
router.post('/settings/llm/swap', requireAdmin, async (_req, res) => {
  if (isHosted()) return res.status(403).json({ error: 'The LLM is managed by SUB/WAVE Cloud on this station.' });
  try {
    await settings.load();
    const plan = planSwap();
    const result = await settings.update(plan.patch);
    const llm = result.saved.llm;
    const pinNote = plan.pinned.length ? ` · Library tagger pinned: ${plan.pinned.join(', ')}` : '';
    const keyNote = plan.keyNotPinned ? ' · embedding key NOT pinned (too long for the Library tagger)' : '';
    queue.log(
      'scheduler',
      `LLM legs swapped · primary → ${llm.provider}${llm.model ? ` / ${llm.model}` : ''} · backup → ${llm.fallback.provider}${llm.fallback.model ? ` / ${llm.fallback.model}` : ''}${pinNote}${keyNote}`,
    );
    void logCompatDetection();
    res.json({ requiresRestart: result.requiresRestart, pinned: plan.pinned, keyNotPinned: plan.keyNotPinned });
  } catch (err) {
    res.status(err instanceof LlmSwapError ? 409 : 400).json({ error: err.message });
  }
});

// Writes API keys to state/secrets.env. Only SECRET_ENV_KEYS are accepted and
// a blank value means "keep the existing key". Applies in-process immediately.
router.post('/settings/secrets', requireAdmin, async (req, res) => {
  try {
    const body = req.body || {};
    if (typeof body !== 'object' || Array.isArray(body)) {
      return res.status(400).json({ error: 'Body must be a key-value object' });
    }
    const patch: Record<string, string> = {};
    for (const [key, value] of Object.entries(body)) {
      if (!(SECRET_ENV_KEYS as readonly string[]).includes(key)) continue;
      if (typeof value !== 'string') continue;
      // Stripped before the blank check, so a value of only control characters
      // keeps the stored key rather than clearing it in saveSecrets.
      const trimmed = stripSecretControlChars(value).trim();
      if (!trimmed) continue;
      if (trimmed.length > 4096) continue;
      patch[key] = trimmed;
    }
    // Hosted: the LLM, voice and embedding keys are the box agent's
    // (setup/hosted.ts); the reply names the ones it dropped, as POST /settings does.
    const { patch: allowed, dropped } = stripManagedSecrets(patch);
    const managed = dropped.length ? { managed: dropped } : {};
    if (Object.keys(allowed).length === 0) {
      return res.json({ saved: [], ...managed });
    }
    await saveSecrets(allowed);
    // A saved Discogs token is asked again, even one Discogs refused before.
    if ('DISCOGS_TOKEN' in allowed) forgetDiscogsRefusal();
    // And a saved Last.fm key, even the same one: its owner may have taken Pro.
    if ('LASTFM_API_KEY' in allowed) forgetLastfmRefusal();
    res.json({ saved: Object.keys(allowed), ...managed });
  } catch (err: unknown) {
    console.error('[settings/secrets]', err);
    res.status(400).json({ error: 'Failed to save secrets' });
  }
});

// Persists to state/setup-config.json (not settings.json) and applies live.
// Body { url?, user?, pass? } is validated MERGED over the effective values
// (blank pass = keep), but only submitted fields are persisted, so an
// env-shadowed value is never copied in; env-managed fields are refused.
router.post('/settings/navidrome', requireAdmin, async (req, res) => {
  try {
    const b = req.body || {};
    const submitted: { url?: string; user?: string; pass?: string } = {};
    if (typeof b.url === 'string') submitted.url = b.url.trim().replace(/\/$/, '');
    if (typeof b.user === 'string') submitted.user = b.user.trim();
    if (typeof b.pass === 'string' && b.pass !== '') submitted.pass = b.pass;

    const ENV_LOCKS = [
      ['url', 'NAVIDROME_URL'],
      ['user', 'NAVIDROME_USER'],
      ['pass', 'NAVIDROME_PASS'],
    ] as const;
    const locks = navidromeEnvLocks(NAVIDROME_ENV_ENABLED);
    for (const [field, envVar] of ENV_LOCKS) {
      if (submitted[field] !== undefined && locks[field]) {
        return res.status(400).json({
          ok: false,
          error: `${field} is managed by ${envVar} in the root .env — env always wins on boot; remove it there to manage it here`,
        });
      }
    }

    // The merged connection must stay complete; a blank url/user is a cleared
    // field, not "keep".
    const stored = await storedNavidrome();
    const merged = {
      url: submitted.url ?? stored.url,
      user: submitted.user ?? stored.user,
      pass: submitted.pass ?? stored.password,
    };
    if (!merged.url || !merged.user || !merged.pass) {
      return res.status(400).json({ ok: false, error: 'url, user, and pass are all required' });
    }

    await saveSetupConfig({ navidrome: submitted });
    // In music-router mode the router is the live connection; the Navidrome
    // credentials are kept for switching back and must not hijack it.
    if (currentSelection().mode === 'router') {
      return res.json({ ok: true, live: false });
    }
    applyNavidromeToLiveConfig(submitted);
    // Both caches describe the OLD server; drop them so the picker can't draw
    // song ids that no longer resolve.
    clearNavidromeCache();
    clearPoolCache();
    queue.log('scheduler', `Navidrome connection updated → ${merged.url} (user ${merged.user})`);
    // auto.m3u URIs carry auth tokens derived from the old password; rebuild.
    // Fire-and-forget so the save isn't held up by Navidrome round-trips.
    refreshAutoPlaylist().catch(err =>
      queue.log('error', `Post-save playlist refresh failed: ${err.message}`),
    );
    res.json({ ok: true });
  } catch (err: any) {
    res.status(400).json({ ok: false, error: err.message || 'save failed' });
  }
});

// "Report Real Path" on SUB/WAVE's own Navidrome player rows. GET is what the
// card paints when it opens, so it reads them only with the opt-in
// `musicSource.reportRealPath` on. The two POSTs are the operator's buttons and
// run whatever it says: check reads the rows, real-path switches every one still
// off. Row ids stay server-side.
function realPathView(st: RealPathStatus) {
  return {
    state: st.state,
    reason: st.reason ?? null,
    server: st.server ?? null,
    switched: st.switched.length,
    autoEnable: realPathOptedIn(),
    players: st.players.map(p => ({
      client: p.client,
      userAgent: p.userAgent,
      reportRealPath: p.reportRealPath,
      lastSeen: p.lastSeen,
    })),
  };
}

router.get('/settings/navidrome/players', requireAdmin, async (_req, res) => {
  res.json(realPathView(await passiveRealPathStatus()));
});

router.post('/settings/navidrome/players/check', requireAdmin, async (_req, res) => {
  res.json(realPathView(await realPathStatus()));
});

router.post('/settings/navidrome/players/real-path', requireAdmin, async (_req, res) => {
  const st = await realPathStatus({ enable: true });
  if (st.switched.length) {
    queue.log('scheduler', `Navidrome: Report Real Path switched on for ${st.switched.length} SUB/WAVE player(s) (operator)`);
  }
  res.json(realPathView(st));
});

// Non-mutating test. Merges over the effective values like save does, so Test
// works with the stored password. The wizard's /onboarding/test-navidrome has
// no stored-cred fallback on purpose.
router.post('/settings/navidrome/test', requireAdmin, async (req, res) => {
  const b = req.body || {};
  const stored = await storedNavidrome();
  const url =
    typeof b.url === 'string' && b.url.trim()
      ? b.url.trim().replace(/\/$/, '')
      : stored.url;
  const user = typeof b.user === 'string' && b.user.trim() ? b.user.trim() : stored.user;
  const pass = typeof b.pass === 'string' && b.pass ? b.pass : stored.password;
  if (!url || !user || !pass) {
    return res.json({ ok: false, error: 'url, user, and pass are required' });
  }
  const target = { url, user, pass, client: 'sub-wave-admin' };
  const ping = await subsonic.pingWith(target);
  res.json(ping.ok ? { ...ping, ...(await subsonic.libraryWith(target)) } : ping);
});
