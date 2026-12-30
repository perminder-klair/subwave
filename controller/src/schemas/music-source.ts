// Music-source selection (#692): which backend the station's Subsonic client
// talks to. `router` sends every Subsonic call through the SUB/WAVE music
// router, which answers from music-source plugins; `navidrome` is the direct
// connection to the station's Navidrome, kept as an escape hatch and as the
// automatic failover when the router is down (music/source-failover.ts).
//
// Lives in setup-config.json beside the Navidrome password (per station, 0600),
// because plugin config carries secrets too. Absent → the router serving the
// station's own Navidrome with its raw ids (DEFAULT_MUSIC_SELECTION): every
// track id is what a direct connection published, so an upgrading station
// moves behind the router with nothing to re-link.
//
// The built-in `navidrome` source has no settings of its own: it always plays
// the station's Navidrome connection (setup-config.json's `navidrome` block,
// env applied), injected when the router's config.json is written. One place
// for those credentials, shared with direct mode and the failover.
//
// The router-status shapes mirror router/src/internal/routes.ts; change both
// together. They are parsed leniently (.catch) because the router is a separate
// process that may be a different version from this controller.
import { z } from 'zod';

export const MUSIC_MODES = ['navidrome', 'router'] as const;
export type MusicMode = (typeof MUSIC_MODES)[number];

/** Plugin names, as router/src/host/manifest.ts validates them. */
export const MUSIC_PLUGIN_NAME_RE = /^[a-z][a-z0-9-]{1,31}$/;

/** Most sources a merged set may hold. */
export const MUSIC_SOURCES_MAX = 8;

/** The built-in plugin that plays the station's own Navidrome connection. */
export const STATION_NAVIDROME_PLUGIN = 'navidrome';

export const musicConfigValueSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const musicSourceEntrySchema = z.object({
  plugin: z.string().regex(MUSIC_PLUGIN_NAME_RE, 'unknown plugin name'),
  config: z.record(z.string(), musicConfigValueSchema).default({}),
  /** Publish this source's native ids unprefixed (a Navidrome library keeping its ids). */
  rawIds: z.boolean().optional(),
});

export type MusicSourceEntry = z.infer<typeof musicSourceEntrySchema>;

/** Most deselected sources whose settings are kept on file. */
export const MUSIC_REMEMBERED_MAX = 16;

/**
 * What the station played from before its current selection: enough to offer
 * "switch back" (the sources' settings are in `sources` or `remembered`).
 */
export const musicPreviousSelectionSchema = z.object({
  mode: z.enum(MUSIC_MODES),
  merge: z.boolean().catch(false),
  plugins: z.array(z.string().regex(MUSIC_PLUGIN_NAME_RE)).max(MUSIC_SOURCES_MAX).catch([]),
});

export type MusicPreviousSelection = z.infer<typeof musicPreviousSelectionSchema>;

/** Absent or damaged → the router serving the station's own Navidrome, raw ids. */
export const DEFAULT_MUSIC_SELECTION: MusicSelection = {
  mode: 'router',
  merge: false,
  sources: [{ plugin: STATION_NAVIDROME_PLUGIN, config: {}, rawIds: true }],
};

/** The saved selection, read leniently: a damaged block degrades to the default. */
export const musicSelectionSchema = z
  .object({
    mode: z.enum(MUSIC_MODES).catch('router'),
    merge: z.boolean().catch(false),
    sources: z.array(musicSourceEntrySchema).max(MUSIC_SOURCES_MAX).catch([]),
    // Settings of sources the operator switched away from, so coming back to
    // one needs nothing typed again. Never sent to the router: only `sources`
    // is. Absent on a station that has not switched since this was added.
    remembered: z.array(musicSourceEntrySchema).max(MUSIC_REMEMBERED_MAX).optional().catch(undefined),
    previous: musicPreviousSelectionSchema.optional().catch(undefined),
  })
  .catch(() => ({ ...DEFAULT_MUSIC_SELECTION, sources: DEFAULT_MUSIC_SELECTION.sources.map((s) => ({ ...s, config: {} })) }));

export type MusicSelection = z.infer<typeof musicSelectionSchema>;

/** The station's Navidrome alone, behind the router, publishing its own ids: the default. */
export function isStationNavidromeOnly(sel: { mode: MusicMode; sources: readonly { plugin: string; rawIds?: boolean }[] }): boolean {
  return sel.mode === 'router' && sel.sources.length === 1 && sel.sources[0]!.plugin === STATION_NAVIDROME_PLUGIN && sel.sources[0]!.rawIds !== false;
}

/** Whether the station's Navidrome connection is part of what it plays (direct, or as a router source). */
export function usesStationNavidrome(sel: { mode: MusicMode; sources: readonly { plugin: string }[] }): boolean {
  return sel.mode === 'navidrome' || sel.sources.some((s) => s.plugin === STATION_NAVIDROME_PLUGIN);
}

/**
 * POST /settings/music-source and the onboarding `music` block. A secret left
 * blank keeps the stored value, so the browser never needs the secret back.
 * Strict: a body that would save something unusable is refused.
 */
export const musicSelectionPatchSchema = z
  .object({
    mode: z.enum(MUSIC_MODES),
    merge: z.boolean().default(false),
    sources: z.array(musicSourceEntrySchema).max(MUSIC_SOURCES_MAX).default([]),
  })
  .superRefine((v, ctx) => {
    if (v.mode === 'router' && v.sources.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['sources'], message: 'choose a music source' });
    }
    if (!v.merge && v.sources.length > 1) {
      ctx.addIssue({ code: 'custom', path: ['sources'], message: 'turn on merging to serve more than one source' });
    }
    if (v.sources.filter((s) => s.rawIds).length > 1) {
      ctx.addIssue({ code: 'custom', path: ['sources'], message: 'only one source can keep its own ids' });
    }
    const names = v.sources.map((s) => s.plugin);
    if (new Set(names).size !== names.length) {
      ctx.addIssue({ code: 'custom', path: ['sources'], message: 'each source can only be added once' });
    }
  });

export type MusicSelectionPatch = z.infer<typeof musicSelectionPatchSchema>;

/** POST /settings/music-source/test — one draft source. */
export const musicSourceTestSchema = musicSourceEntrySchema;

// --- router status (GET /internal/status on the router) -------------------------

export const musicConfigFieldSchema = z.object({
  key: z.string(),
  label: z.string(),
  type: z.enum(['url', 'string', 'secret', 'number', 'boolean', 'select']).catch('string'),
  required: z.boolean().optional(),
  default: z.union([z.string(), z.number(), z.boolean()]).optional(),
  options: z.array(z.object({ value: z.string(), label: z.string() })).optional(),
  help: z.string().optional(),
  placeholder: z.string().optional(),
  env: z.string().optional(),
  // Whether a change re-keys the source's track ids (router sdk/types.ts ConfigField).
  affectsIds: z.boolean().optional(),
});

export type MusicConfigField = z.infer<typeof musicConfigFieldSchema>;

export const musicCapabilitiesSchema = z.object({
  sonicSimilarity: z.boolean().catch(false),
  artists: z.boolean().catch(false),
  artistInfo: z.boolean().catch(false),
  similarSongs: z.boolean().catch(false),
  topSongs: z.boolean().catch(false),
  lyrics: z.boolean().catch(false),
  stars: z.boolean().catch(false),
  playlists: z.boolean().catch(false),
  scrobble: z.boolean().catch(false),
  scanStatus: z.boolean().catch(false),
  stats: z.boolean().catch(false),
});

export type MusicCapabilities = z.infer<typeof musicCapabilitiesSchema>;

export const musicHealthSchema = z.object({
  state: z.enum(['healthy', 'unreachable', 'not-configured', 'error']).catch('error'),
  error: z.string().optional(),
  stats: z.object({ artists: z.number(), albums: z.number(), songs: z.number(), genres: z.number() }).optional(),
  ms: z.number().optional(),
  // The probe timed out while the source says it is scanning (router host/health.ts).
  reading: z.boolean().optional(),
  readCount: z.number().optional(),
});

export const musicPluginInfoSchema = z.object({
  name: z.string(),
  label: z.string(),
  description: z.string().catch(''),
  version: z.string().catch(''),
  apiVersion: z.number().catch(0),
  idPrefix: z.string().catch(''),
  builtin: z.boolean().catch(false),
  homepage: z.string().nullable().catch(null),
  config: z.array(musicConfigFieldSchema).catch([]),
  envLocked: z.array(z.string()).catch([]),
  error: z.string().nullable().catch(null),
  // What the plugin supported the last time the router built it (active or
  // tested); null when it has not been built since the router started.
  capabilities: musicCapabilitiesSchema.nullable().catch(null),
  // For development and tests only (the demo library): hidden from operators
  // unless already selected or SUBWAVE_DEV_PLUGINS=1.
  devOnly: z.boolean().catch(false),
});

export type MusicPluginInfo = z.infer<typeof musicPluginInfoSchema>;

export const musicActiveSourceSchema = z.object({
  plugin: z.string(),
  label: z.string(),
  idPrefix: z.string().catch(''),
  rawIds: z.boolean().catch(false),
  envLocked: z.array(z.string()).catch([]),
  capabilities: musicCapabilitiesSchema,
  health: musicHealthSchema,
});

// Which optional op each Subsonic endpoint leans on (router subsonic/coverage.ts),
// for the admin service matrix.
export const musicEndpointCoverageSchema = z.object({
  endpoint: z.string(),
  group: z.string().catch('Other'),
  needs: musicCapabilitiesSchema.keyof().nullable().catch(null),
  whenMissing: z.enum(['degraded', 'unsupported']).nullable().catch(null),
  feature: z.string().optional(),
});

export type MusicEndpointCoverage = z.infer<typeof musicEndpointCoverageSchema>;

export const routerStatusSchema = z.object({
  router: z.object({ version: z.string(), apiVersion: z.number() }),
  configured: z.boolean().catch(false),
  merge: z.boolean().catch(false),
  configError: z.string().nullable().catch(null),
  plugins: z.array(musicPluginInfoSchema).catch([]),
  active: z.array(musicActiveSourceSchema).catch([]),
  // What the handlers see: the one active source, or the merged set (union of capabilities).
  serving: z.object({ name: z.string(), label: z.string(), capabilities: musicCapabilitiesSchema }).nullable().catch(null),
  endpoints: z.array(musicEndpointCoverageSchema).catch([]),
});

export type RouterStatus = z.infer<typeof routerStatusSchema>;

/** GET /internal/serving: what the router serves now, with no health probe. */
export const routerServingSchema = z.object({
  /** How many sources the served library is made of. */
  sources: z.number(),
  playlists: z.boolean(),
});

export type RouterServing = z.infer<typeof routerServingSchema>;

export const routerTestResultSchema = z.object({
  ok: z.boolean().catch(false),
  state: z.enum(['healthy', 'unreachable', 'not-configured', 'error']).catch('error'),
  error: z.string().optional(),
  missing: z.array(z.string()).optional(),
  stats: z.object({ artists: z.number(), albums: z.number(), songs: z.number(), genres: z.number() }).optional(),
  capabilities: musicCapabilitiesSchema.optional(),
  envLocked: z.array(z.string()).optional(),
  // Still reading its library for the first time: not a failure, ask again.
  reading: z.boolean().optional(),
  readCount: z.number().optional(),
});

export type RouterTestResult = z.infer<typeof routerTestResultSchema>;

// --- installing a plugin from the admin page (setup/plugin-install.ts) -----------

/** POST /settings/music-source/plugins/fetch — a GitHub repository or folder link. */
export const musicPluginFetchSchema = z.object({ url: z.string().trim().min(1, 'paste a GitHub link to the plugin').max(500) });

/** POST /settings/music-source/plugins/:name/install — the digest the operator reviewed. */
export const musicPluginInstallSchema = z.object({ sha256: z.string().trim().toLowerCase().regex(/^[0-9a-f]{64}$/, 'the digest of the reviewed plugin is required') });

/** A plugin fetched into quarantine, as the operator reviews it. */
export const pendingMusicPluginSchema = z.object({
  name: z.string().regex(MUSIC_PLUGIN_NAME_RE),
  label: z.string(),
  version: z.string(),
  apiVersion: z.number(),
  description: z.string(),
  source: z.object({
    owner: z.string(),
    repo: z.string(),
    ref: z.string().nullable(),
    subdir: z.string().nullable(),
    /** The commit that was fetched; null when GitHub would not say. */
    commit: z.string().nullable(),
    /** The page on GitHub to read it at. */
    url: z.string(),
  }),
  files: z.array(z.object({ rel: z.string(), size: z.number() })),
  bytes: z.number(),
  /** One digest of every file's path and bytes; an install repeats it. */
  sha256: z.string(),
  fetchedAt: z.string(),
  /** The installed version this would replace; null for a new plugin. */
  replaces: z.string().nullable(),
});

export type PendingMusicPlugin = z.infer<typeof pendingMusicPluginSchema>;

/** GET /settings/music-source/plugins. */
export const musicPluginInstallViewSchema = z.object({
  enabled: z.boolean(),
  /** Why installs are not offered here, when they are not. */
  reason: z.string().nullable(),
  pending: z.array(pendingMusicPluginSchema),
  installed: z.array(z.object({ name: z.string(), label: z.string(), version: z.string(), error: z.string().nullable(), onAir: z.boolean() })),
});

export type MusicPluginInstallView = z.infer<typeof musicPluginInstallViewSchema>;

// --- router activity (GET /internal/activity on the router) -----------------------
// The admin Music source page's Signal path monitor: recent Subsonic requests
// and the source calls each made. Mirrors router/src/host/activity.ts, which
// never records a query string, id or credential.

export const routerActivityCallSchema = z.object({
  source: z.string(),
  op: z.string(),
  ms: z.number().nullable().catch(null),
  // `unsupported`: the source lacks the op and the handler degraded around it.
  state: z.enum(['pending', 'ok', 'error', 'unsupported']).catch('error'),
});

export type RouterActivityCall = z.infer<typeof routerActivityCallSchema>;

export const routerActivityRequestSchema = z.object({
  id: z.string(),
  endpoint: z.string(),
  /** controller | liquidsoap | analyzer, or the caller's user-agent product name. */
  client: z.string().catch('unknown'),
  at: z.number(),
  ms: z.number().nullable().catch(null),
  state: z.enum(['pending', 'ok', 'error']).catch('error'),
  error: z.string().optional(),
  calls: z.array(routerActivityCallSchema).catch([]),
});

export type RouterActivityRequest = z.infer<typeof routerActivityRequestSchema>;

export const routerActivitySchema = z.object({
  /** Changes when the router restarts. */
  session: z.string(),
  now: z.number(),
  since: z.number().catch(0),
  capacity: z.number().catch(60),
  totals: z.object({ requests: z.number(), failed: z.number() }).catch({ requests: 0, failed: 0 }),
  requests: z.array(routerActivityRequestSchema).catch([]),
});

export type RouterActivity = z.infer<typeof routerActivitySchema>;

/**
 * Required fields a draft source still lacks, given its plugin's manifest.
 * `keptSecrets` are secret keys with a stored value the draft left blank;
 * env-locked keys are satisfied by the environment.
 */
export function missingMusicFields(
  entry: MusicSourceEntry,
  plugin: Pick<MusicPluginInfo, 'config' | 'envLocked'>,
  keptSecrets: readonly string[] = [],
): string[] {
  return plugin.config
    .filter((f) => f.required)
    .filter((f) => {
      if (plugin.envLocked.includes(f.key) || keptSecrets.includes(f.key)) return false;
      const v = entry.config[f.key];
      return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
    })
    .map((f) => f.key);
}

// --- what decides a station's track ids ------------------------------------------
// Shared by the controller's save (a changed identity writes the switch marker
// and starts the re-link walk) and the admin form's "this changes every track
// id" warning, so the two cannot disagree.

export interface MusicIdentitySource {
  plugin: string;
  config: Record<string, unknown>;
  rawIds?: boolean;
}

/**
 * Whether a source publishes its server's own ids. A Navidrome library moving
 * behind the router keeps the ids the station already stores unless the
 * operator chose otherwise; every other source is prefixed unless told. The
 * save applies it and the identity reads it, so the admin form's draft (which
 * never sets the flag) cannot warn of a re-link the save will not run.
 */
export function musicSourceRawIds(source: Pick<MusicIdentitySource, 'plugin' | 'rawIds'>): boolean | undefined {
  return source.rawIds ?? (source.plugin === 'navidrome' ? true : undefined);
}

/** Keys a plugin's manifest marks as secret. */
export function musicSecretKeys(plugin: Pick<MusicPluginInfo, 'config'> | undefined): string[] {
  return (plugin?.config ?? []).filter((f) => f.type === 'secret').map((f) => f.key);
}

// The settings that decide a source's ids. A manifest marks them with
// `affectsIds` (a server address or library section does; a display toggle
// does not); one that marks no field either way is read as "every non-secret
// field", which is what any plugin got before the mark existed. Without the
// manifest every key counts, so an unknown plugin errs towards re-linking.
function musicIdentityKeys(source: MusicIdentitySource, plugin: Pick<MusicPluginInfo, 'config'> | undefined): string[] {
  if (!plugin) return Object.keys(source.config);
  const secrets = musicSecretKeys(plugin);
  if (!plugin.config.some((f) => f.affectsIds !== undefined)) return Object.keys(source.config).filter((k) => !secrets.includes(k));
  return plugin.config.filter((f) => f.affectsIds === true && !secrets.includes(f.key)).map((f) => f.key);
}

/**
 * What decides the station's track ids: the mode and, in router mode, which
 * sources answer, how their ids are published, and the settings that say
 * where they point. Secrets never count — a new password reaches the same
 * library — and a blank value is the same as an absent one.
 *
 * Direct Navidrome serves the same ids as the router's Navidrome plugin on the
 * same server keeping its ids, so when the stored Navidrome URL is known the
 * two read as one identity and moving between them re-links nothing. Without
 * it, direct mode is just 'navidrome'.
 */
export function musicSelectionIdentity(
  sel: { mode: MusicMode; merge?: boolean; sources: readonly MusicIdentitySource[] },
  plugins: readonly Pick<MusicPluginInfo, 'name' | 'config'>[] = [],
  directNavidromeUrl?: string | null,
): string {
  // The station's Navidrome behind the router with raw ids publishes exactly
  // the ids a direct connection does, so moving between the two (the default,
  // the escape hatch, the failover) is never a switch.
  if (sel.mode !== 'router' || isStationNavidromeOnly(sel)) return 'navidrome';
  const sources: readonly MusicIdentitySource[] | null =
    sel.mode === 'router' ? sel.sources
    : directNavidromeUrl ? [{ plugin: 'navidrome', rawIds: true, config: { url: directNavidromeUrl } }]
    : null;
  if (!sources) return 'navidrome';
  return JSON.stringify(
    sources.map((s) => {
      const keys = musicIdentityKeys(s, plugins.find((p) => p.name === s.plugin))
        .filter((k) => s.config[k] !== undefined && s.config[k] !== null && s.config[k] !== '')
        .sort((a, b) => a.localeCompare(b));
      const value = (k: string) => {
        const v = s.config[k];
        // http://nd:4533/ and http://nd:4533 are one server.
        return k === 'url' && typeof v === 'string' ? v.trim().replace(/\/+$/, '') : v;
      };
      return { plugin: s.plugin, rawIds: musicSourceRawIds(s) === true, config: Object.fromEntries(keys.map((k) => [k, value(k)])) };
    }),
  );
}
