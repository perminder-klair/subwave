// Which station this process is, for whatever names it to the outside: GET /state,
// the outbound webhooks and the Alexa setup.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { STATE_ROOT } from '../config.js';
import * as settings from '../settings.js';
import { activeStationId } from './resolve.js';

// Boot-frozen: these must report the station this process is running, not the
// pointer file's current value (the pointer flips first during a switch, and the
// admin UI reads "station.id === target" as "the new controller is up").
export const BOOT_STATION_ID = activeStationId(STATE_ROOT);
export const BOOT_MULTI_STATION = existsSync(join(STATE_ROOT, 'stations'));

/** The name listeners see. It can be edited, so read it each time. */
export function stationName(): string {
  return settings.get()?.station || 'SUB/WAVE';
}

// The operator's public address without a trailing slash, '' when unset.
export function configuredSiteUrl(): string {
  return (process.env.SITE_URL || '').trim().replace(/\/+$/, '');
}
