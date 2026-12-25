// The desk: queue a track, skip, speak, run a skill. Queueing runs at once,
// because one press on the Dash takes it back out, unless he has been reading
// listeners' words (press-policy.ts); the rest is heard, so it waits for the
// operator. Registered in actions.ts.

import { z } from 'zod';
import type { ChatAction } from './actions.js';
import { StationRefused } from './station.js';
import type { StationApi } from './station.js';

const action = <A>(entry: ChatAction<A>): ChatAction<A> => entry;
const line = (t: { title?: string; artist?: string | null }) => `“${t.title ?? 'Untitled'}”${t.artist ? ` by ${t.artist}` : ''}`;

const bare = (s: unknown) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
/** He was shown a long title cut short, so the start of it is enough. */
const sameTitle = (given: string, real: unknown) => (bare(given) ? bare(real).startsWith(bare(given)) : given.trim() === String(real ?? '').trim());

/** The library's own row for a track he was shown, or a refusal he can act on.
 *  Read by id, never searched for: a common title has more hits than a page. The
 *  title has to agree, so an id he mixed up or made up is never queued. */
async function rowFor(station: StationApi, id: string, title: string): Promise<any> {
  const { track } = await station.get(`/dj/track/${encodeURIComponent(id)}`).catch((err) => {
    if (err instanceof StationRefused && err.status === 404) return { track: null };
    throw err;
  });
  if (!track || !sameTitle(title, track.title)) throw new Error('No library track has that id and title. Search the library again and use a result exactly as it is given.');
  return track;
}

const queueTrack = action({
  hint: { name: 'queue_track', needs: 'search_library', words: ['queue', 'play', 'add', 'put', 'next', 'request'], pages: ['library'] },
  label: 'Putting it in the queue',
  act: 'crate',
  risk: 'now',
  pressAfter: 'listeners',
  description: 'Add one track to the station queue, now. Only when the operator asked for it. Give the id and title exactly as search_library returned them.',
  input: z.object({ id: z.string().min(1).max(200), title: z.string().min(1).max(300) }),
  async propose({ id, title }, station) {
    const row = await rowFor(station, id, title);
    if (row.blockedBy) throw new Error('That track is on the never-play list, so the station will not queue it.');
    return { title: `Queue ${line(row)}`, detail: 'It plays after what is already lined up.', params: { id, title } };
  },
  async run({ id, title }, station) {
    const { track, queuePosition } = await station.send('POST', '/dj/queue-track', await rowFor(station, id, title));
    if (queuePosition < 0) throw new Error('The queue did not take it.');
    return `${line(track)} is in the queue. You can take it out again on the Dash.`;
  },
});

const skipTrack = action({
  hint: { name: 'skip_track', words: ['skip', 'next', 'stop', 'change'], pages: ['dash'] },
  label: 'Lining up a skip',
  act: 'mix',
  risk: 'confirm',
  description: 'Offer to skip the track on air. A card asks the operator first.',
  input: z.object({}),
  async propose(_args, station) {
    const { current } = await station.get('/state');
    if (!current?.subsonic_id) throw new Error('No track from the DJ queue is on air, so there is nothing to skip by name.');
    return {
      title: `Skip ${line(current)}`,
      detail: 'Every listener hears it end and the next track start.',
      params: { expectId: current.subsonic_id },
    };
  },
  // The station refuses when another track has started since: the card names one.
  async run({ expectId }, station) {
    await station.send('POST', '/dj/skip', { expectId });
    return 'Skipped.';
  },
});

const sayOnAir = action({
  hint: { name: 'say_on_air', words: ['say', 'tell', 'announce', 'speak', 'shout', 'message', 'mention'], pages: ['dash'] },
  label: 'Writing a line for the DJ',
  act: 'voice',
  risk: 'confirm',
  description: 'Offer a line for the DJ to speak on air. mode "exact" airs your words as they stand; mode "own-words" gives the DJ an instruction and they write it themselves. A card shows it to the operator first.',
  input: z.object({ text: z.string().trim().min(1).max(500), mode: z.enum(['exact', 'own-words']) }),
  async propose({ text, mode }) {
    return {
      title: mode === 'exact' ? 'Say this on air' : 'Have the DJ say this in their own words',
      detail: `“${text}”`,
      params: { text, mode },
    };
  },
  async run({ text, mode }, station) {
    await station.send('POST', '/dj/say', { text, mode: mode === 'exact' ? 'raw' : 'styled' });
    return 'Handed to the DJ.';
  },
});

const runSkill = action({
  hint: { name: 'run_skill', words: ['skill', 'news', 'weather', 'segment', 'run', 'fact', 'dig'], pages: ['skills'] },
  label: 'Setting up a skill',
  act: 'extras',
  risk: 'confirm',
  description: 'Offer to run one of the DJ skills on air now (news, weather and so on). Leave `skill` out to get the list of names. A card asks the operator first.',
  input: z.object({ skill: z.string().max(80).optional() }),
  async propose({ skill }, station) {
    const { skills = [] } = await station.get('/dj/skills');
    const ready = skills.filter((s: any) => s.ready && !s.toolPending);
    const wanted = skill?.trim().toLowerCase();
    const found = wanted && ready.find((s: any) => [s.name, s.label, s.kind].some((n) => String(n ?? '').toLowerCase() === wanted));
    if (!found) throw new Error(`Name one of these skills: ${ready.map((s: any) => s.name).join(', ') || 'none is ready'}.`);
    return {
      title: `Run ${found.label}`,
      detail: 'The DJ writes a segment and speaks it on air.',
      params: { skill: found.name },
    };
  },
  async run({ skill }, station) {
    const r = await station.send('POST', '/dj/skill', { name: skill });
    if (r.aired === false) throw new Error(r.reason || 'It had nothing worth saying, so nothing aired.');
    return r.deferred ? 'Written. It airs at the next change of track.' : 'Handed to the DJ.';
  },
});

export const DESK_ACTIONS: readonly ChatAction[] = [queueTrack, skipTrack, sayOnAir, runSkill];
