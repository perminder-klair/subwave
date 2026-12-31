// Saving a music-source selection (#692), shared by Admin → Settings → Music
// source and the onboarding wizard so both refuse the same drafts and apply a
// saved one the same way.

import { config, NAVIDROME_ENV_ENABLED } from '../config.js';
import { firstMessage } from '../util/zod-error.js';
import { clearNavidromeCache } from '../doctor.js';
import { clearPoolCache } from '../music/picker.js';
import { clearServerCaches } from '../music/subsonic.js';
import { refreshAutoPlaylist } from '../broadcast/scheduler.js';
import { queue } from '../broadcast/queue.js';
import { startReconcile, tagger } from '../broadcast/tagger.js';
import { loadSetupConfig, saveSetupConfig } from './config.js';
import { resolveNavidrome } from './navidrome-policy.js';
import {
  keepStoredSecrets,
  keptAcrossSwitch,
  keptSecretKeys,
  markSourceSwitch,
  readRouterAuth,
  routerConnection,
  routerReload,
  routerStatus,
  selectionIdentity,
  setCurrentSelection,
  storedSources,
  withDirectNavidrome,
  writeRouterConfig,
} from './music-source.js';
import {
  missingMusicFields,
  musicSelectionPatchSchema,
  musicSourceRawIds,
  type MusicSelection,
  type RouterStatus,
} from '../schemas/music-source.js';

/**
 * Validate a draft selection against the router's plugin manifests. Shared by
 * save (and the onboarding save) so both refuse the same things.
 */
export async function prepareSelection(
  body: unknown,
  prev: MusicSelection,
): Promise<{ ok: true; selection: MusicSelection; status: RouterStatus | null } | { ok: false; code: number; error: string }> {
  const parsed = musicSelectionPatchSchema.safeParse(body);
  if (!parsed.success) return { ok: false, code: 400, error: firstMessage(parsed.error) };
  const draft = parsed.data;
  if (draft.mode === 'navidrome') {
    // Switching back keeps the router sources on file for next time.
    const next = { mode: 'navidrome' as const, merge: prev.merge, sources: prev.sources };
    return { ok: true, selection: { ...next, ...keptAcrossSwitch(next, prev) }, status: null };
  }
  let status: RouterStatus;
  try {
    status = await routerStatus();
  } catch (err: any) {
    return { ok: false, code: 503, error: err?.message || 'the music router is not reachable' };
  }
  const sources = draft.sources.map((s) => ({ ...s, rawIds: musicSourceRawIds(s) }));
  // A source the station switched away from keeps its settings on file, so
  // its blank secrets fall back to them like a live source's do.
  const stored = withDirectNavidrome(storedSources(prev), await directNavidrome());
  for (const entry of sources) {
    const plugin = status.plugins.find((p) => p.name === entry.plugin);
    if (!plugin) return { ok: false, code: 400, error: `no music-source plugin named '${entry.plugin}' is installed in the router` };
    if (plugin.error) return { ok: false, code: 400, error: `${plugin.label} cannot load: ${plugin.error}` };
    const missing = missingMusicFields(entry, plugin, keptSecretKeys(entry, stored, plugin));
    if (missing.length) {
      const labels = missing.map((k) => plugin.config.find((f) => f.key === k)?.label ?? k);
      return { ok: false, code: 400, error: `${plugin.label} needs: ${labels.join(', ')}` };
    }
  }
  const next = { mode: 'router' as const, merge: draft.merge, sources: keepStoredSecrets(sources, stored, status.plugins) };
  return { ok: true, selection: { ...next, ...keptAcrossSwitch(next, prev) }, status };
}

/**
 * The station's stored direct Navidrome connection (env applied), whichever
 * mode is live: the one place its password may come from when the router's
 * Navidrome plugin points at the same server.
 */
export async function directNavidrome(): Promise<{ url: string; user: string; password: string }> {
  return resolveNavidrome((await loadSetupConfig()).navidrome, NAVIDROME_ENV_ENABLED);
}

/**
 * Persist a prepared selection and make it live: the router's config.json,
 * setup-config.json, the live Subsonic connection, and every cache that
 * described the previous library. Returns the router's view afterwards.
 *
 * The router goes first because it is the one step that can still refuse the
 * selection (a plugin that throws on start-up, a merge it rejects). A refusal
 * restores the router's previous config and returns before anything else is
 * touched, so the station keeps playing what it played and no switch marker
 * is left for a library that never went live.
 */
export async function applySelection(selection: MusicSelection, prev: MusicSelection, plugins: RouterStatus['plugins']): Promise<{
  router: RouterStatus | null;
  routerError: string | null;
  switched: boolean;
  /** started: the carry-across walk is running now; pending: it waits for the running tagger. */
  reconcile: 'started' | 'pending' | null;
}> {
  const auth = await writeRouterConfig(selection);

  let router: RouterStatus | null = null;
  let routerError: string | null = null;
  try {
    router = await routerReload();
    if (selection.mode === 'router') routerError = router.configError ?? unservedSource(router);
  } catch (err: any) {
    // In navidrome mode the router is optional; its absence is not an error.
    if (selection.mode === 'router') routerError = err?.message || 'router unreachable';
  }
  if (routerError) {
    await writeRouterConfig(prev);
    // Best effort: the router also re-reads config.json on its own poll.
    router = await routerReload().catch(() => router);
    return { router, routerError, switched: false, reconcile: null };
  }

  await saveSetupConfig({ music: selection });
  setCurrentSelection(selection);

  // The stored direct connection, whichever mode is live: it is what direct
  // mode serves, so it lets the identity see that the Navidrome plugin keeping
  // its ids on the same server is the same library.
  const direct = await directNavidrome();
  if (selection.mode === 'router') {
    Object.assign(config.navidrome, routerConnection(auth ?? readRouterAuth()));
  } else {
    Object.assign(config.navidrome, direct);
  }

  const from = selectionIdentity(prev, plugins, direct.url);
  const to = selectionIdentity(selection, plugins, direct.url);
  const switched = from !== to;
  if (switched) await markSourceSwitch(from, to);

  // Everything below described the previous library.
  clearServerCaches();
  clearNavidromeCache();
  clearPoolCache();
  queue.log('scheduler', `Music source → ${describe(selection, plugins)}`);
  // auto.m3u holds the previous backend's signed URLs; rebuild it now rather
  // than at the hourly refresh. Fire-and-forget so the save is not held up.
  refreshAutoPlaylist().catch((err) => queue.log('error', `Post-save playlist refresh failed: ${err.message}`));

  // Every track id just changed. A reconcile walk (no LLM) adopts library rows
  // by metadata under the switch marker, so tags, analysis, likes and the
  // blocklist follow the music now rather than whenever someone remembers to
  // press the button. Busy tagger: it walked the old library, so the reconcile
  // follows when it exits (broadcast/tagger.ts resumeSourceSwitch).
  let reconcile: 'started' | 'pending' | null = null;
  if (switched) {
    if (tagger.running) reconcile = 'pending';
    else {
      startReconcile();
      reconcile = 'started';
    }
  }
  return { router, routerError: null, switched, reconcile };
}

/**
 * Why the freshly built selection cannot serve the station, or null when every
 * source answered. The manifest check only proves the form is filled in: a
 * wrong API key or an unreachable server passes it, and going live with one
 * starves the station at the next track. So a source that does not answer is
 * refused like a plugin that fails to build, and the running source stays.
 */
export function unservedSource(router: RouterStatus): string | null {
  if (!router.active.length) return 'the music router is serving no source';
  const down = router.active.find((a) => a.health.state !== 'healthy');
  if (!down) return null;
  const why = down.health.error || down.health.state.replace('-', ' ');
  return `${down.label} is not answering, so the station stays on its current source: ${why}`;
}

function describe(sel: MusicSelection, plugins: RouterStatus['plugins']): string {
  if (sel.mode !== 'router') return 'Navidrome (direct)';
  const names = sel.sources.map((s) => plugins.find((p) => p.name === s.plugin)?.label ?? s.plugin);
  return `music router (${names.join(' + ')})`;
}

