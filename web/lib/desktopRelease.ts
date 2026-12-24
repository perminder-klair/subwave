// The desktop app's latest release, read from GitHub for /download. Server-side
// only. 30-minute ISR revalidate, like the community catalog, so a new release
// shows without a web redeploy and one install asks GitHub at most twice an
// hour (the unauthenticated API allows 60). Degrades to null on any failure:
// the page then links the releases page and never shows a dead button.
// DESKTOP_RELEASE_URL overrides the source.
import { DESKTOP_REPO, parseRelease, type DesktopRelease } from './desktopDownloads';

const RELEASE_URL =
  process.env.DESKTOP_RELEASE_URL || `https://api.github.com/repos/${DESKTOP_REPO}/releases/latest`;

export async function fetchDesktopRelease(): Promise<DesktopRelease | null> {
  try {
    const res = await fetch(RELEASE_URL, {
      headers: { Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(8000),
      next: { revalidate: 1800 },
    });
    if (!res.ok) throw new Error(`desktop release HTTP ${res.status}`);
    return parseRelease(await res.json());
  } catch {
    return null;
  }
}
