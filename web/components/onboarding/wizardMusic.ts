// The wizard's music step against what the station plays from NOW (#692,
// #1827 review). It used to open on Navidrome whatever the station played
// from, and its save sent only Navidrome credentials — which a router station
// keeps on file without switching back — while Review said "Navidrome".
//
// The save sends only what changed. A re-run that re-sent the rest switched a
// combined station to Navidrome alone, because the wizard has no form for a
// combination. Pure, so the rules are tested without a browser.

import { STATION_NAVIDROME_PLUGIN, type MusicMode, type MusicPluginInfo } from '@/lib/schemas.generated';
import {
  ADVANCED, choiceOf, draftDirty, isDefaultNavidrome, selectionLabel, selectionPayload, type DraftSource, type SavedSelectionView,
} from '../admin/music/sourceDraft';

export interface WizardMusic {
  mode: MusicMode;
  /** Several router sources served as one station. */
  merge: boolean;
  sources: DraftSource[];
  label: string;
  /** Which source settings are passwords or keys, for the draft a reload keeps. */
  secretKeys: string[];
  /** What the station plays from now; null until known (or if it could not be read). */
  saved: (SavedSelectionView & { label: string }) | null;
}

export interface NavidromeLogin {
  url: string;
  user: string;
  pass: string;
}

/**
 * The wizard opens on what the station plays from. The station's own Navidrome
 * (behind the router by default, or direct) is the Navidrome card: its form
 * edits the station connection.
 */
export function musicFromSaved(saved: SavedSelectionView, plugins: readonly MusicPluginInfo[] | null): WizardMusic {
  if (saved.mode === 'router' && isDefaultNavidrome(saved)) {
    const label = selectionLabel(saved, plugins);
    return { mode: 'navidrome', merge: false, sources: [], label: '', secretKeys: [], saved: { ...saved, label } };
  }
  const label = saved.mode === 'router' ? selectionLabel(saved, plugins) : '';
  return { mode: saved.mode, merge: saved.merge, sources: saved.sources, label, secretKeys: [], saved: { ...saved, label } };
}

/**
 * The station plays from something no card here stands for: several sources
 * combined. It gets a card of its own, so Next can keep it.
 */
export function hasOwnCard(saved: WizardMusic['saved']): boolean {
  if (saved?.mode !== 'router' || saved.sources.length === 0) return false;
  return choiceOf(saved) === ADVANCED;
}

/** Whether the station will have a library to play once this is saved. A blank
 * password counts when the station has one on file. */
export function hasMusic(music: WizardMusic, navidrome: NavidromeLogin, onFile: Omit<NavidromeLogin, 'pass'> | null): boolean {
  if (music.mode === 'router') return music.sources.length > 0;
  return !!navidrome.url.trim() && !!navidrome.user.trim() && (!!navidrome.pass || !!onFile);
}

/** The music half of POST /onboarding/save: nothing for what did not change. */
export function musicSaveBody(music: WizardMusic, navidrome: NavidromeLogin, onFile: Omit<NavidromeLogin, 'pass'> | null) {
  if (music.mode === 'router') {
    if (music.saved && !draftDirty(music.saved, 'router', music.merge, music.sources)) return {};
    return { music: selectionPayload('router', music.merge, music.sources) };
  }
  const sameLogin = !!onFile && !navidrome.pass && navidrome.url === onFile.url && navidrome.user === onFile.user;
  // A station already on its own Navidrome keeps its mode (routed default or
  // direct): credentials alone are enough, and they apply live. A station on
  // another source choosing Navidrome goes back to the default — its
  // Navidrome through the music router — never the direct escape hatch.
  const otherSource = music.saved?.mode === 'router' && !isDefaultNavidrome(music.saved);
  return {
    ...(sameLogin ? {} : { navidrome }),
    ...(otherSource
      ? { music: { mode: 'router' as const, merge: false, sources: [{ plugin: STATION_NAVIDROME_PLUGIN, config: {} }] } }
      : {}),
  };
}

/** Nothing in the music step changed, so there is nothing to save or test. */
export function musicUnchanged(music: WizardMusic, navidrome: NavidromeLogin, onFile: Omit<NavidromeLogin, 'pass'> | null): boolean {
  return Object.keys(musicSaveBody(music, navidrome, onFile)).length === 0;
}

/** Why the station will have nothing to play, or null when it will: nothing
 * connected, a connection that failed its test, or one with no music in it. */
export type NoMusic = 'none' | 'failed' | 'empty';
export function noMusic(
  music: WizardMusic, navidrome: NavidromeLogin, onFile: Omit<NavidromeLogin, 'pass'> | null, test: { ok: boolean | null; empty?: boolean },
): NoMusic | null {
  if (!hasMusic(music, navidrome, onFile)) return 'none';
  if (test.ok !== false) return null;
  return test.empty ? 'empty' : 'failed';
}

/** A source's test counted no music. Both counts, because a plugin that does
 * not count its songs may answer 0 for them. */
export function countedEmpty(stats: { songs: number; albums: number } | undefined): boolean {
  return !!stats && stats.songs === 0 && stats.albums === 0;
}
