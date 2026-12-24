// The live booth feed two reads share: GET /session for listeners and
// GET /dj/session for the console. Same header and same bounded tail; they
// differ only in what util/public-feed.ts lets each see.

import * as session from './session.js';
import * as settings from '../settings.js';
import { composeBoothFeed } from './booth-carry.js';
import { clockDisplay, zonedParts } from '../time.js';
import { listenerBoothFeed, operatorBoothFeed } from '../util/public-feed.js';

const BOOTH_FEED_TURNS = 120;

export function readBoothFeed(audience: 'listener' | 'operator') {
  const s = session.getSession();
  if (!s) return { session: null, messages: [] };
  const turns = composeBoothFeed(s, Date.now(), (at) => {
    const p = zonedParts(new Date(at));
    return clockDisplay(p.hour, p.minute, settings.get().locale === 'en-US');
  }).slice(-BOOTH_FEED_TURNS);
  return {
    session: {
      id: s.id,
      kind: s.kind,
      key: s.key,
      startedAt: s.startedAt,
      show: s.show?.name || null,
    },
    messages: audience === 'operator' ? operatorBoothFeed(turns) : listenerBoothFeed(turns),
  };
}
