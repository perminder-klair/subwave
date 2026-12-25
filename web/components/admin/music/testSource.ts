// Testing one draft source, for the admin Source page and the onboarding
// wizard: both ask before a save, because the save refuses a source that does
// not answer (controller setup/music-source-save.ts unservedSource).

import { adminJson, type AdminFetch } from '../../../lib/admin-query';
import { errorMessage } from '../../../lib/notify';
import type { MusicPluginInfo, RouterTestResult } from '../../../lib/schemas.generated';
import { sentConfig, type DraftSource } from './sourceDraft';

// A source reading its library for the first time (a long playlist, a server
// mid-scan) answers the router's probe with `reading`. That is not a failure:
// ask again until it is ready, for about three minutes.
const READ_WAIT_MS = 4_000;
const READ_TRIES = 12;

/** Test one draft source, waiting out a first read. `onReading` gets the tracks read so far. */
export async function testSource(
  adminFetch: AdminFetch,
  source: DraftSource,
  plugin: MusicPluginInfo | undefined,
  onReading: (count: number | null) => void,
  alive: () => boolean,
  waitMs = READ_WAIT_MS,
): Promise<RouterTestResult> {
  for (let i = 0; ; i++) {
    let r: RouterTestResult;
    try {
      r = await adminJson<RouterTestResult>(adminFetch, '/settings/music-source/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plugin: source.plugin, config: sentConfig(source, plugin) }),
      });
    } catch (err) {
      return { ok: false, state: 'error', error: errorMessage(err) };
    }
    if (!r.reading || !alive()) return r;
    if (i >= READ_TRIES) return { ...r, error: `${r.error ?? 'still reading its library'}. It is taking a while: try again in a minute.` };
    onReading(r.readCount ?? null);
    await new Promise((ok) => setTimeout(ok, waitMs));
  }
}

export const readingText = (count: number | null) =>
  `Reading the library for the first time${count !== null ? ` (${count.toLocaleString('en-GB')} tracks so far)` : ''}. This can take a minute.`;
