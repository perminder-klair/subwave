// How DJ Doc acts out his own work in the chat: the face he pulls, what he
// looks at, and what he offers to start with. Pure, picked by rule from the
// message, never by the model.

import type { BuddyMood } from '../../BoothBuddy';
import type { DoctorChatAct, DoctorChatMessage } from '../../../lib/schemas.generated';

const ACT_MOOD: Record<DoctorChatAct, BuddyMood> = {
  brain: 'thinking',
  crate: 'curious',
  mix: 'listening',
  voice: 'listening',
  extras: 'curious',
};

export interface DocActing {
  mood: BuddyMood;
  /** A selector for the thing he turns to, or null for the pointer. */
  lookAt: string | null;
  /** What he is doing, for a screen reader and the header. */
  doing: string;
}

export const lookSelector = (id: string) => `[data-doc-look="${id}"]`;

export function docActing(last: DoctorChatMessage | null, resting: { mood: BuddyMood; line: string }): DocActing {
  if (!last || last.role === 'user') return { mood: resting.mood, lookAt: null, doing: resting.line };
  if (last.status === 'running') {
    if (last.waiting) return { mood: 'sleepy', lookAt: null, doing: 'waiting for the DJ to finish with the model' };
    const work = [...last.parts].reverse().find((p) => p.type === 'look' && p.state === 'running');
    if (work?.type === 'look') return { mood: ACT_MOOD[work.act], lookAt: lookSelector(work.id), doing: work.label.toLowerCase() };
    const latest = last.parts.at(-1);
    return latest?.type === 'text'
      ? { mood: 'onair', lookAt: null, doing: 'answering' }
      : { mood: 'thinking', lookAt: null, doing: 'thinking' };
  }
  if (last.status === 'failed') return { mood: 'dizzy', lookAt: null, doing: 'couldn’t answer' };
  const cards = last.parts.flatMap((p) => (p.type === 'action' ? [p.action] : []));
  const busy = cards.find((a) => a.state === 'running');
  if (busy) return { mood: 'listening', lookAt: lookSelector(busy.id), doing: busy.title.toLowerCase() };
  const waiting = cards.find((a) => a.state === 'proposed');
  if (waiting) return { mood: 'curious', lookAt: lookSelector(waiting.id), doing: 'waiting for your call' };
  if (cards.some((a) => a.state === 'failed')) return { mood: 'worried', lookAt: null, doing: 'that didn’t work' };
  if (cards.some((a) => a.state === 'done')) return { mood: 'happy', lookAt: null, doing: 'done' };
  return { mood: resting.mood, lookAt: null, doing: resting.line };
}

const OPENERS: ReadonlyArray<{ page: string; asks: readonly string[] }> = [
  { page: '/admin/dash', asks: ['What’s on air, and what’s next?', 'Why did it play this track?', 'Is the station healthy?'] },
  { page: '/admin/stats', asks: ['Is the DJ’s model quick enough?', 'How have requests been going?', 'What did it pick lately, and why?'] },
  { page: '/admin/library', asks: ['Have any tracks failed to play?', 'Is my library tagged well enough?', 'How does tagging work?'] },
  { page: '/admin/shows', asks: ['What’s on tonight?', 'Which hours have no show?', 'How do show filters work?'] },
  { page: '/admin/personas', asks: ['Who’s hosting today?', 'Which voice engine suits this machine?'] },
  { page: '/admin/imaging', asks: ['How often do jingles play?', 'When does the DJ talk over a bed?'] },
  { page: '/admin/settings', asks: ['Which settings should I look at first?', 'How do I make the DJ repeat artists less?', 'What does the token budget do?'] },
  { page: '/admin/debug', asks: ['What went wrong lately?', 'Which model calls failed?'] },
];
const ANYWHERE = ['Is the station healthy?', 'What’s on air, and what’s next?', 'Why did it play this track?'];

/** Questions worth asking from this page. */
export function openersFor(page: string | null): readonly string[] {
  return OPENERS.find((o) => page?.startsWith(o.page))?.asks ?? ANYWHERE;
}
