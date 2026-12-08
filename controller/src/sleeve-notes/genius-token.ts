import * as settings from '../settings.js';
import { researchWriterContext } from './db.js';

/** Settings is the operator-managed source; the environment fallback keeps
 * existing development installs working while they move the token in Config. */
export function geniusAccessToken(): string {
  return settings.get().sleeveNotes.providers.genius.accessToken
    || process.env.GENIUS_ACCESS_TOKEN
    || '';
}

export function geniusProviderEnabled(): boolean {
  return researchWriterContext()?.geniusEnabled ?? settings.get().sleeveNotes.providers.genius.enabled;
}

export function geniusProviderConfigured(): boolean {
  return researchWriterContext()?.geniusConfigured ?? (geniusProviderEnabled() && !!geniusAccessToken());
}
