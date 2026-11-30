// Shared source availability policy: whether a discovery source may run for the
// current show. Each rule is reached from the pool picker, the auto.m3u coast,
// the discovery tools and the Shortlist planner, so it lives here once.

// A prepared episode, a strict playlist or a sonic journey already decides
// where the pick goes. The Shortlist planner keeps those lanes first and
// #1907's named genre run stays silent. The genre-run guard reads the narrower
// ownsGenreDirection below.
export function ownsPickDirection(scope: {
  episodeSource?: unknown; playlistLock?: unknown; audioWaypoint?: readonly unknown[] | null;
}): boolean {
  return !!(scope.episodeSource || scope.playlistLock || scope.audioWaypoint?.length);
}

// Whether the pick's genre is already decided, so the genre-run guard (#1897)
// stands down. A prepared episode and a sonic journey decide it. A strict
// playlist lock does not (#2426): it limits which tracks may play, not their
// genre, so a run inside a mixed playlist is still a run, and every candidate
// the guard offers is already intersected with the lock by the picker tools.
export function ownsGenreDirection(scope: {
  episodeSource?: unknown; audioWaypoint?: readonly unknown[] | null;
}): boolean {
  return !!(scope.episodeSource || scope.audioWaypoint?.length);
}

// #642: configured or resolved show playlists own the curated-playlist lane,
// including stale pins.
export function allowsMoodPlaylistDiscovery({ hasPlaylistAnchor = false, playlistTracks, playlistLock }: {
  hasPlaylistAnchor?: boolean; playlistTracks?: readonly unknown[] | null; playlistLock?: ReadonlySet<string> | null;
}): boolean {
  return !hasPlaylistAnchor && !playlistTracks?.length && !playlistLock;
}

// Soft show moods count as pinned too; strict locks are only one way an
// operator can own the mood direction.
export function allowsMoodWildcardDiscovery(scope: {
  hasPinnedMoods?: boolean;
  moodLock?: readonly unknown[] | null;
  episodeSource?: unknown;
  audioWaypoint?: readonly unknown[] | null;
  playlistLock?: unknown;
}): boolean {
  return !scope.hasPinnedMoods && !scope.moodLock?.length
    && !scope.episodeSource && !scope.audioWaypoint?.length && !scope.playlistLock;
}
