// Draft state for the music-source forms (admin Admin → Music source and
// the onboarding wizard). Pure, so the rules the forms enforce — when a draft
// is dirty, when it changes the station's track ids, what is sent — are
// tested without a browser.
//
// Secrets never come back from the controller: a saved source reports which
// secret keys are on file (`secretsSet`), and a blank secret in the draft
// means "keep the stored one".

import { STATION_NAVIDROME_PLUGIN, isStationNavidromeOnly, missingMusicFields, musicSelectionIdentity, type MusicConfigField, type MusicMode, type MusicPluginInfo } from '../../../lib/schemas.generated';

export type ConfigValue = string | number | boolean | null;

export interface DraftSource {
  plugin: string;
  config: Record<string, ConfigValue>;
  rawIds?: boolean;
  /** Secret keys with a stored value (from the controller; never the values). */
  secretsSet: string[];
  /**
   * The server those stored secrets belong to, when they were borrowed from
   * the direct Navidrome connection. The controller reuses them only for that
   * server, so a draft pointed elsewhere needs the password typed again.
   */
  secretsFor?: string;
}

/** What the station played from before its current selection (plugin names; settings are on file). */
export interface PreviousSelectionView {
  mode: MusicMode;
  merge: boolean;
  plugins: string[];
}

export interface SavedSelectionView {
  mode: MusicMode;
  merge: boolean;
  sources: DraftSource[];
  /** Settings kept for sources the station switched away from. */
  remembered?: DraftSource[];
  previous?: PreviousSelectionView | null;
}

export function blankSource(plugin: MusicPluginInfo | undefined): DraftSource {
  const config: Record<string, ConfigValue> = {};
  for (const f of plugin?.config ?? []) {
    if (f.default !== undefined) config[f.key] = f.default;
  }
  return { plugin: plugin?.name ?? '', config, secretsSet: [] };
}

/**
 * The saved sources to seed a draft with, or null to wait for a better answer.
 * They are only readable against the router's manifests: without them the
 * controller cannot tell a URL from a secret and shows no settings at all. A
 * draft seeded from that answer, saved once the router was back, dropped every
 * optional setting (a Plex section, a Jellyfin user).
 */
export function seedableSources(view: SavedSelectionView & { router: unknown }): DraftSource[] | null {
  return view.router || view.sources.length === 0 ? view.sources : null;
}

/** The station's direct Navidrome connection, as Settings reports it (never its password). */
export interface DirectNavidrome {
  url?: string;
  user?: string;
  passSet?: boolean;
}

/**
 * The router's Navidrome plugin seeded from the station's direct connection:
 * the same server, so the same track ids, and its stored password reused (the
 * controller falls back to it for this server only). Typing the server again
 * by hand risked a different spelling of it, which reads as another library
 * and re-links every track.
 */
export function navidromeFromDirect(plugin: MusicPluginInfo | undefined, direct: DirectNavidrome | null | undefined): DraftSource {
  const source = blankSource(plugin);
  if (!plugin || !direct?.url) return source;
  const fields = plugin.config;
  const urlField = fields.find((f) => f.type === 'url');
  if (urlField) source.config[urlField.key] = direct.url;
  if (direct.user && fields.some((f) => f.key === 'user')) source.config.user = direct.user;
  if (direct.passSet) {
    source.secretsSet = fields.filter((f) => f.type === 'secret').map((f) => f.key);
    source.secretsFor = direct.url;
  }
  return source;
}

/** Plugins an operator can pick: loaded without errors. */
export function selectablePlugins(plugins: readonly MusicPluginInfo[]): MusicPluginInfo[] {
  return plugins.filter((p) => !p.error);
}

function isBlank(v: ConfigValue | undefined): boolean {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
}

/**
 * Secret keys a blank field in this draft would keep from storage. A secret
 * borrowed from the direct Navidrome connection counts only while the draft
 * still points at that server, as the controller's fallback does.
 */
export function storedSecretKeys(source: DraftSource, plugin: MusicPluginInfo | undefined): string[] {
  if (!plugin) return [];
  const urlKey = plugin.config.find((f) => f.type === 'url')?.key;
  if (source.secretsFor !== undefined && urlKey !== undefined && String(source.config[urlKey] ?? '').trim() !== source.secretsFor.trim()) return [];
  return source.secretsSet.filter((k) => plugin.config.some((f) => f.key === k && f.type === 'secret'));
}

/**
 * Required fields the draft still lacks (env-locked and stored secrets count
 * as set). The controller's own rule (missingMusicFields, shared through the
 * schema mirror), returned as fields so the form can name them.
 */
export function missingFields(source: DraftSource, plugin: MusicPluginInfo | undefined): MusicConfigField[] {
  // The Navidrome source plays the station's Navidrome connection, which is
  // checked as a whole (it has its own card), never through the draft.
  if (!plugin || source.plugin === STATION_NAVIDROME_PLUGIN) return [];
  const stored = storedSecretKeys(source, plugin);
  const missing = missingMusicFields(source, plugin, stored);
  return plugin.config.filter((f) => missing.includes(f.key));
}

function comparable(sources: DraftSource[]): string {
  return JSON.stringify(
    sources.map((s) => ({
      plugin: s.plugin,
      rawIds: s.rawIds ?? null,
      config: Object.fromEntries(
        Object.entries(s.config)
          .filter(([, v]) => !isBlank(v))
          .sort(([a], [b]) => a.localeCompare(b)),
      ),
    })),
  );
}

/** Has the operator changed anything worth saving? A typed secret always counts. */
export function draftDirty(saved: SavedSelectionView, mode: MusicMode, merge: boolean, sources: DraftSource[]): boolean {
  if (saved.mode !== mode) return true;
  if (mode !== 'router') return false;
  if (saved.merge !== merge) return true;
  return comparable(saved.sources) !== comparable(sources);
}

/**
 * Will saving this draft change the station's track ids? The controller's own
 * rule (musicSelectionIdentity, shared through the schema mirror), so the
 * warning appears exactly when the save will re-link the library.
 */
export function changesTrackIds(
  saved: SavedSelectionView,
  mode: MusicMode,
  sources: DraftSource[],
  plugins: readonly MusicPluginInfo[],
  /** The stored direct Navidrome URL, so its id-keeping plugin twin reads as the same library. */
  directNavidromeUrl?: string | null,
): boolean {
  return musicSelectionIdentity(saved, plugins, directNavidromeUrl) !== musicSelectionIdentity({ mode, sources }, plugins, directNavidromeUrl);
}

/**
 * A source's settings as they are sent: a pasted link keeps no stray spaces.
 * Only text the manifest calls a `url` or `string` is trimmed, never a secret
 * (a password may end in a space), and nothing without the manifest.
 */
export function sentConfig(source: DraftSource, plugin: MusicPluginInfo | undefined): Record<string, ConfigValue> {
  const text = new Set((plugin?.config ?? []).filter((f) => f.type === 'url' || f.type === 'string').map((f) => f.key));
  return Object.fromEntries(
    Object.entries(source.config)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => [k, typeof v === 'string' && text.has(k) ? v.trim() : v]),
  );
}

/** The body for POST /settings/music-source (and the wizard's `music` block). */
export function selectionPayload(mode: MusicMode, merge: boolean, sources: DraftSource[], plugins: readonly MusicPluginInfo[] = []) {
  if (mode !== 'router') return { mode };
  return {
    mode,
    merge,
    sources: sources.map((s) => ({
      plugin: s.plugin,
      config: sentConfig(s, plugins.find((p) => p.name === s.plugin)),
      ...(s.rawIds !== undefined ? { rawIds: s.rawIds } : {}),
    })),
  };
}

// ── The source picker (admin Music source page and the onboarding wizard) ──
//
// People choose where their music lives, not a "mode": Navidrome is one card
// among Jellyfin, Plex and the rest, and the router behind the others is an
// implementation detail. Navidrome is ONE card whether the station reaches it
// directly or through the router's Navidrome plugin (the same server and the
// same track ids): which of the two is a setting on that card, never a second
// card that appears and disappears with what is on air. Several libraries
// served as one station are the Combined card.

/** A card's id: `navidrome` (direct or routed alone), a router plugin's name, or `advanced` (combined). */
export type SourceChoice = string;
export const DIRECT_NAVIDROME = 'navidrome';
export const ADVANCED = 'advanced';
const DEMO = 'mock';

export interface SourceOption {
  id: SourceChoice;
  label: string;
  blurb: string;
  /** A short tag on the card. */
  tag?: 'recommended' | 'no setup' | 'installed';
  /** Unpickable, and why. */
  disabled?: string;
}

const BLURBS: Record<string, string> = {
  navidrome: 'Your Navidrome, or any Subsonic-compatible server.',
  jellyfin: 'A Jellyfin music library, with its favourites and playlists.',
  plex: 'A Plex Media Server music library, with its playlists.',
  mock: 'Generated tones, ready at once. Try SUB/WAVE now, connect your library later.',
};
// Built-ins in a fixed order; installed plugins follow, alphabetically; the demo last.
const ORDER = ['jellyfin', 'plex'];

/**
 * The cards, in order. Router sources are listed while the router is down too,
 * disabled with the reason, so a newcomer still sees that they exist.
 */
export function sourceOptions(plugins: readonly MusicPluginInfo[] | null, routerError: string | null): SourceOption[] {
  const down = plugins ? undefined : `the music router is not answering${routerError ? ` (${routerError})` : ''}`;
  const known: MusicPluginInfo[] = plugins
    ? selectablePlugins(plugins).filter((p) => p.name !== DIRECT_NAVIDROME && !p.devOnly)
    : (['jellyfin', 'plex', DEMO].map((name) => ({ name, label: name === DEMO ? 'Demo library' : name[0]!.toUpperCase() + name.slice(1), builtin: true }) as MusicPluginInfo));
  const rank = (p: MusicPluginInfo) => (p.name === DEMO ? 3 : ORDER.includes(p.name) ? 0 : p.builtin ? 1 : 2);
  const sorted = [...known].sort((a, b) => rank(a) - rank(b) || ORDER.indexOf(a.name) - ORDER.indexOf(b.name) || a.label.localeCompare(b.label));
  return [
    { id: DIRECT_NAVIDROME, label: 'Navidrome', blurb: BLURBS.navidrome!, tag: 'recommended' },
    ...sorted.map((p): SourceOption => ({
      id: p.name,
      label: p.name === DEMO ? 'Demo library' : p.label,
      blurb: BLURBS[p.name] ?? (p.description || 'An installed source plugin.'),
      ...(p.name === DEMO ? { tag: 'no setup' as const } : !p.builtin ? { tag: 'installed' as const } : {}),
      ...(down ? { disabled: down } : {}),
    })),
  ];
}

/**
 * Which card a selection is. One router source is its own card, and the
 * router's Navidrome plugin alone is the Navidrome card; a merge is Combined.
 */
export function choiceOf(sel: { mode: MusicMode; merge: boolean; sources: readonly DraftSource[] }): SourceChoice {
  if (sel.mode !== 'router') return DIRECT_NAVIDROME;
  if (!sel.merge && sel.sources.length === 1 && sel.sources[0]!.plugin) return sel.sources[0]!.plugin;
  return ADVANCED;
}

/** The station's own Navidrome alone behind the router, raw ids: the default, and what the Navidrome card edits. */
export function isDefaultNavidrome(sel: { mode: MusicMode; merge?: boolean; sources: readonly DraftSource[] }): boolean {
  return isStationNavidromeOnly(sel) && !sel.merge;
}

/** Navidrome alone, served through the router: same server, same ids, one extra hop. */
export function isRoutedNavidrome(sel: { mode: MusicMode; sources: readonly DraftSource[] }): boolean {
  return sel.mode === 'router' && sel.sources.length === 1 && sel.sources[0]!.plugin === DIRECT_NAVIDROME;
}

/**
 * A display name for a selection: "Navidrome", "Navidrome via router",
 * "Jellyfin", "Jellyfin + Plex". Routed Navidrome is named apart from the
 * direct connection, or a switch between them reads "Switch to Navidrome"
 * while Navidrome is already on air.
 */
export function selectionLabel(sel: { mode: MusicMode; sources: readonly DraftSource[] }, plugins: readonly MusicPluginInfo[] | null): string {
  if (sel.mode !== 'router') return 'Navidrome';
  if (isRoutedNavidrome(sel)) return 'Navidrome via router';
  const names = sel.sources.map((s) => (s.plugin === DEMO ? 'Demo library' : plugins?.find((p) => p.name === s.plugin)?.label ?? s.plugin));
  return names.join(' + ') || 'nothing';
}

// ── Settings on file, the way back, and adding a library ──

/** A source's settings on file: live, or kept from before a switch. */
export function storedSource(view: SavedSelectionView, plugin: string): DraftSource | undefined {
  return view.sources.find((s) => s.plugin === plugin) ?? view.remembered?.find((s) => s.plugin === plugin);
}

/**
 * The library on air as router sources, which is what a combined set starts
 * from: the router's own sources, or the direct Navidrome connection as the
 * router's Navidrome plugin (same server, same ids). Empty when the station
 * has neither yet.
 */
export function onAirSources(
  view: SavedSelectionView,
  plugins: readonly MusicPluginInfo[],
  direct: DirectNavidrome | null | undefined,
): DraftSource[] {
  if (view.mode === 'router') return view.sources.filter((s) => s.plugin);
  const navidrome = plugins.find((p) => p.name === DIRECT_NAVIDROME && !p.error);
  return navidrome && direct?.url ? [navidromeFromDirect(navidrome, direct)] : [];
}

/** The library on air plus one more source, for "add to my library". */
export function withAddedSource(onAir: readonly DraftSource[], added: DraftSource): DraftSource[] {
  return [...onAir.filter((s) => s.plugin !== added.plugin), added];
}

export interface PreviousDraft {
  mode: MusicMode;
  merge: boolean;
  sources: DraftSource[];
  label: string;
}

/**
 * The selection the station left, as a draft to switch back to, or null when
 * there is none or it cannot be rebuilt: a plugin since uninstalled or broken,
 * or settings no longer on file. Never offered when it is what is on air.
 */
export function previousDraft(view: SavedSelectionView, plugins: readonly MusicPluginInfo[] | null): PreviousDraft | null {
  const prev = view.previous;
  if (!prev) return null;
  if (prev.mode !== 'router') {
    return view.mode === 'navidrome' ? null : { mode: 'navidrome', merge: false, sources: view.sources, label: 'Navidrome' };
  }
  if (!plugins || !prev.plugins.length) return null;
  const sources: DraftSource[] = [];
  for (const name of prev.plugins) {
    const stored = storedSource(view, name);
    if (!stored || !plugins.some((p) => p.name === name && !p.error)) return null;
    sources.push(stored);
  }
  const merge = prev.merge && sources.length > 1;
  const same = view.mode === 'router' && view.merge === merge && view.sources.map((s) => s.plugin).join(',') === prev.plugins.join(',');
  return same ? null : { mode: 'router', merge, sources, label: selectionLabel({ mode: 'router', sources }, plugins) };
}
