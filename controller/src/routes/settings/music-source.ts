// Admin → Music source (#692): the SUB/WAVE music router serving the station's
// music, pick and configure its source plugins, test a draft, and rescan
// installed plugins. Direct Navidrome stays as an escape hatch and the failover.
//
// The router owns the plugin inventory (manifests, load errors, health); this
// module validates a draft against those manifests before anything is saved,
// so a save cannot strand the station on a source that is missing settings.

import express from 'express';
import path from 'node:path';
import { currentActor } from '../../access/actor.js';
import { requireAdmin } from '../../middleware/auth.js';
import { queue } from '../../broadcast/queue.js';
import { loadSetupConfig, storedNavidromeView } from '../../setup/config.js';
import { failoverState } from '../../music/source-failover.js';
import {
  ROUTER_DIR,
  ROUTER_URL,
  RouterUnavailableError,
  keepStoredSecrets,
  maskSelection,
  readSelection,
  routerActivity,
  routerReload,
  routerStatus,
  routerTest,
  storedSources,
  withDirectNavidrome,
} from '../../setup/music-source.js';
import { applySelection, directNavidrome, prepareSelection } from '../../setup/music-source-save.js';
import { firstMessage } from '../../util/zod-error.js';
import {
  musicPluginFetchSchema,
  musicPluginInstallSchema,
  musicSourceTestSchema,
  type MusicPluginInstallView,
  type MusicSelection,
  type RouterStatus,
} from '../../schemas/music-source.js';
import {
  PluginInstallError,
  discardPending,
  fetchPlugin,
  installAvailability,
  installPending,
  listPending,
  removePlugin,
  type InstallDeps,
  type RouterPluginView,
} from '../../setup/plugin-install.js';

export const router = express.Router();

// Dev-only plugins (the demo library) are for development and tests; an
// operator sees one only when it is already selected, or with
// SUBWAVE_DEV_PLUGINS=1. Presentation only: a save may still name one.
const SHOW_DEV_PLUGINS = process.env.SUBWAVE_DEV_PLUGINS === '1';

function forOperator(status: RouterStatus | null, sel: MusicSelection): RouterStatus | null {
  if (!status || SHOW_DEV_PLUGINS) return status;
  const selected = new Set(sel.sources.map((s) => s.plugin));
  return { ...status, plugins: status.plugins.filter((p) => !p.devOnly || selected.has(p.name)) };
}

async function statusOrError(): Promise<{ status: RouterStatus | null; error: string | null }> {
  try {
    return { status: await routerStatus(), error: null };
  } catch (err: any) {
    return { status: null, error: err?.message || 'router unreachable' };
  }
}

router.get('/settings/music-source', requireAdmin, async (_req, res) => {
  const sc = await loadSetupConfig();
  const selection = readSelection(sc);
  const { status, error } = await statusOrError();
  res.json({
    ...maskSelection(selection, status?.plugins ?? []),
    routerUrl: ROUTER_URL,
    router: forOperator(status, selection),
    routerError: error,
    // The station's own Navidrome connection: what the navidrome source plays,
    // what direct mode uses, and what the failover falls back to.
    navidrome: await storedNavidromeView(),
    failover: failoverState(),
  });
});

router.post('/settings/music-source', requireAdmin, async (req, res) => {
  try {
    const sc = await loadSetupConfig();
    const prev = readSelection(sc);
    const prepared = await prepareSelection(req.body, prev);
    if (!prepared.ok) return res.status(prepared.code).json({ ok: false, error: prepared.error });
    const plugins = prepared.status?.plugins ?? (await statusOrError()).status?.plugins ?? [];
    const result = await applySelection(prepared.selection, prev, plugins);
    res.json({
      ok: !result.routerError,
      ...(result.routerError ? { error: result.routerError } : {}),
      switched: result.switched,
      reconcile: result.reconcile,
      // A refused save changed nothing, so it reports what is still stored.
      ...maskSelection(result.routerError ? prev : prepared.selection, plugins),
      router: forOperator(result.router, result.routerError ? prev : prepared.selection),
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || 'save failed' });
  }
});

// Test a draft without saving it. Blank secrets fall back to the stored ones
// for the same server, so Test works on a saved source without re-typing its
// API key — and never sends that key to a server it was not stored for. The
// router's Navidrome plugin on the station's own server reuses the direct
// connection's password the same way.
router.post('/settings/music-source/test', requireAdmin, async (req, res) => {
  const parsed = musicSourceTestSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, state: 'error', error: firstMessage(parsed.error) });
  try {
    const prev = readSelection(await loadSetupConfig());
    const status = await routerStatus();
    const nav = await directNavidrome();
    const stored = withDirectNavidrome(storedSources(prev), nav);
    const [entry] = keepStoredSecrets([parsed.data], stored, status.plugins);
    // The built-in navidrome source has no settings of its own: it tests the
    // station's connection.
    const tested = entry!.plugin === 'navidrome'
      ? { ...entry!, config: { url: nav.url, user: nav.user, password: nav.password } }
      : entry!;
    res.json(await routerTest(tested));
  } catch (err: any) {
    const code = err instanceof RouterUnavailableError ? 503 : 500;
    res.status(code).json({ ok: false, state: 'error', error: err?.message || 'test failed' });
  }
});

// Pick up plugins dropped into state/router/plugins/ (or edited) without a restart.
router.post('/settings/music-source/rescan', requireAdmin, async (_req, res) => {
  try {
    const status = await routerReload();
    res.json({ ok: true, router: forOperator(status, readSelection(await loadSetupConfig())) });
  } catch (err: any) {
    res.status(503).json({ ok: false, error: err?.message || 'the music router is not reachable' });
  }
});

// Admin → Music router's Signal path monitor: the router's recent Subsonic
// requests and which source answered each. Polled only while that page is open.
router.get('/settings/music-source/activity', requireAdmin, async (_req, res) => {
  try {
    res.set('cache-control', 'no-store').json(await routerActivity());
  } catch (err) {
    const code = err instanceof RouterUnavailableError ? 503 : 500;
    res.status(code).json({ error: (err instanceof Error && err.message) || 'the music router is not reachable' });
  }
});

// --- installing a plugin from the admin page ------------------------------------
// Fetch a plugin from GitHub into quarantine, review it, then install or
// discard it (setup/plugin-install.ts holds the reasoning). These start code
// running in the router, so they take the admin password itself, never an
// operator token, and answer 403 where installs are off.

const pluginViews = (status: RouterStatus): RouterPluginView[] =>
  status.plugins.map((p) => ({ name: p.name, label: p.label, version: p.version, builtin: p.builtin, error: p.error }));

const installDeps: InstallDeps = {
  pluginsDir: path.join(ROUTER_DIR, 'plugins'),
  fetch: (...args) => fetch(...args),
  plugins: async () => pluginViews(await routerStatus()),
  rescan: async () => pluginViews(await routerReload()),
  onAir: async () => {
    const sel = readSelection(await loadSetupConfig());
    return sel.mode === 'router' ? sel.sources.map((s) => s.plugin) : [];
  },
};

function pluginInstallGate(_req: express.Request, res: express.Response, next: express.NextFunction) {
  if (currentActor()?.kind === 'token') {
    return res.status(403).json({ ok: false, error: 'only the admin password can install or remove plugins', code: 'password-only' });
  }
  const { enabled, reason } = installAvailability();
  if (!enabled) return res.status(403).json({ ok: false, error: reason, code: 'plugin-install-off' });
  next();
}

function installFailure(res: express.Response, err: unknown) {
  if (err instanceof PluginInstallError) return res.status(err.status).json({ ok: false, error: err.message });
  const code = err instanceof RouterUnavailableError ? 503 : 500;
  res.status(code).json({ ok: false, error: (err instanceof Error && err.message) || 'the plugin could not be installed' });
}

async function installView(): Promise<MusicPluginInstallView> {
  const { enabled, reason } = installAvailability();
  const { status } = await statusOrError();
  const onAir = await installDeps.onAir();
  return {
    enabled,
    reason,
    pending: enabled ? await listPending(installDeps) : [],
    installed: (status?.plugins ?? [])
      .filter((p) => !p.builtin)
      .map((p) => ({ name: p.name, label: p.label, version: p.version, error: p.error, onAir: onAir.includes(p.name) })),
  };
}

router.get('/settings/music-source/plugins', requireAdmin, async (_req, res) => {
  try {
    res.json(await installView());
  } catch (err) {
    installFailure(res, err);
  }
});

router.post('/settings/music-source/plugins/fetch', requireAdmin, pluginInstallGate, async (req, res) => {
  const parsed = musicPluginFetchSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, error: firstMessage(parsed.error) });
  try {
    const pending = await fetchPlugin(parsed.data.url, installDeps);
    res.json({ ok: true, fetched: pending, ...(await installView()) });
  } catch (err) {
    installFailure(res, err);
  }
});

router.post('/settings/music-source/plugins/:name/install', requireAdmin, pluginInstallGate, async (req, res) => {
  const parsed = musicPluginInstallSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, error: firstMessage(parsed.error) });
  try {
    const name = String(req.params.name);
    const done = await installPending(name, parsed.data.sha256, installDeps);
    queue.log('scheduler', `Music-source plugin ${done.plugin.label ?? name} ${done.plugin.version ?? ''} installed from the admin page${done.replaced ? ` (replacing ${done.replaced})` : ''}`);
    res.json({ ok: true, plugin: done.plugin, replaced: done.replaced, ...(await installView()) });
  } catch (err) {
    installFailure(res, err);
  }
});

router.delete('/settings/music-source/plugins/:name/pending', requireAdmin, pluginInstallGate, async (req, res) => {
  try {
    if (!(await discardPending(String(req.params.name), installDeps))) {
      return res.status(404).json({ ok: false, error: 'no plugin of that name is waiting to be installed' });
    }
    res.json({ ok: true, ...(await installView()) });
  } catch (err) {
    installFailure(res, err);
  }
});

router.delete('/settings/music-source/plugins/:name', requireAdmin, pluginInstallGate, async (req, res) => {
  try {
    const name = String(req.params.name);
    await removePlugin(name, installDeps);
    queue.log('scheduler', `Music-source plugin ${name} removed from the admin page`);
    res.json({ ok: true, ...(await installView()) });
  } catch (err) {
    installFailure(res, err);
  }
});
