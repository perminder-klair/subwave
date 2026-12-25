// When something DJ Doc may do at once waits for a press after all. Pure.
//
// The words he reads through his look-ups are other people's, and a listener can
// write anything in a request. The prompt tells him never to obey them, but a
// prompt is no guarantee, so what he has read in this conversation decides
// (#2801): his own earlier answers can carry a request's words on.
//
//   * A note goes into the prompt of every later conversation, so any look-up
//     at all makes it wait.
//   * Queueing needs a library search first, so only a look-up that hands over
//     listeners' words makes it wait. The most a song's own tags can then do is
//     queue a library track, with a receipt.

import type { DoctorChat, DoctorChatRisk } from '../../schemas/doctor-chat.js';

/** The reading that makes a `risk: 'now'` action wait. */
export type PressAfter = 'any-look' | 'listeners';

export interface WhatHeRead { any: boolean; listeners: boolean }

/** What the look-ups so far in a conversation handed him. A failed one counts:
 *  its error can quote what it was reading. */
export function readSoFar(chat: DoctorChat, listenerTools: ReadonlySet<string>, lookTools: ReadonlySet<string>): WhatHeRead {
  const used = chat.messages.flatMap((m) => m.parts).flatMap((p) => (p.type === 'look' && lookTools.has(p.tool) ? [p.tool] : []));
  return { any: used.length > 0, listeners: used.some((t) => listenerTools.has(t)) };
}

export function riskNow(risk: DoctorChatRisk, pressAfter: PressAfter | undefined, read: WhatHeRead): DoctorChatRisk {
  if (risk !== 'now') return risk;
  return (pressAfter === 'any-look' && read.any) || (pressAfter === 'listeners' && read.listeners) ? 'confirm' : 'now';
}
