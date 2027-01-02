// The API-key boxes on the settings sections (LLM, Voice, Library tagger).
// A key typed there never rides the settings payload: it is posted on its own
// to POST /settings/secrets, which writes state/secrets.env (0600), and
// POST /settings/secrets/test asks the provider whether it accepts a key.
// Both are credential writes and tests, so they stay imperative
// (lib/admin-query.ts): nothing cached reads them.

import { notify, errorMessage } from '../../../lib/notify';
import { adminResponse } from '../../../lib/admin-query';

type AdminFetch = (path: string, init?: RequestInit) => Promise<Response>;

/** POST /settings/secrets/test's answer, and the shape KeyTestResult shows. */
export interface KeyTestReply {
  ok: boolean;
  message: string;
  latencyMs: number;
}

/** Save one key to state/secrets.env. A blank box saves nothing and counts as
 *  done; a refusal is toasted here, so the caller only reads the boolean. */
export async function saveSecret(adminFetch: AdminFetch, envVar: string, value: string): Promise<boolean> {
  if (!value.trim()) return true;
  try {
    const r = await adminResponse(adminFetch, '/settings/secrets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ [envVar]: value.trim() }),
    });
    if (!r.ok) {
      const j = await r.json().catch(() => ({})) as { error?: string };
      notify.err(j.error || `Key save failed (${r.status})`);
      return false;
    }
    return true;
  } catch (e) {
    notify.err(errorMessage(e));
    return false;
  }
}

/** A key box's Test button: test the typed key, or the one on file when the
 *  box is blank, and save a typed key the provider accepted. With nothing
 *  typed and nothing on file it does nothing. `onSaved` runs only after a
 *  typed key passed and was saved, to clear the box and read settings again. */
export async function testSecret(adminFetch: AdminFetch, {
  envVar, value, onFile, setTesting, setResult, onSaved,
}: {
  envVar: string;
  value: string;
  onFile: boolean;
  setTesting: (v: boolean) => void;
  setResult: (r: KeyTestReply | null) => void;
  onSaved?: () => void;
}): Promise<void> {
  const hasTyped = !!value.trim();
  if (!hasTyped && !onFile) return;
  setTesting(true);
  setResult(null);
  try {
    const r = await adminResponse(adminFetch, '/settings/secrets/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: envVar, value: value.trim() }),
    });
    const j = await r.json() as KeyTestReply;
    setResult(j);
    if (j.ok && hasTyped) {
      const saved = await saveSecret(adminFetch, envVar, value);
      if (saved) { notify.ok('Key verified and saved'); onSaved?.(); }
    } else if (j.ok) {
      notify.ok('Key verified (on file)');
    }
  } catch (e) {
    setResult({ ok: false, message: errorMessage(e), latencyMs: 0 });
  } finally {
    setTesting(false);
  }
}
