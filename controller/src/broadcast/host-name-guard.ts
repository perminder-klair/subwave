// Where the off-air-presenter rule (util/host-name-policy.ts) is asked, with
// the station's live scene: every persona, who is on the air, and the names a
// line may carry. Both places that act ask through judgeHostNames(), so the
// free-text writer's one regeneration (llm djText `speaker`) and the speech
// gate's drop (queue.speakable, trimLinkToIntro) can never disagree about a
// line.
//
// The scene comes from the queue, which registers it when it is built: it
// owns the tracks and requesters a line may name, and it already reads the
// roster and the session. The llm layer imports only this module, never the
// queue. Before a queue exists (a test that loads a writer alone) nothing is
// judged: the rule fails open, as it does on any error reading the scene.
//
// The next show's presenter is on the air for a line exactly when the line's
// prompt offered that presenter: the nod is `context.showHandover`, which
// context.ts previewedShowHandover() computes for the moment the prompt's
// context describes. A pick link is written from the look-ahead context of
// the moment its track airs (queue.ts runPickCycle, `showAt`), so its prompt
// may name the next presenter while the wall clock is still outside the final
// quarter hour: judged against the live nod, "coming up next with X" lines
// were dropped 22 and 26 minutes before a show change. So a caller that knows
// the nod its prompt carried passes it (`handover`, null when the prompt
// offered none); the queue's gates recompute it for the item's own moment
// (`selectionShowAt`) with the same function; only a caller that knows
// neither falls back to the live nod, which is what a prompt built now
// carries. There is no second copy of the window anywhere.

import { hostNameVerdict, type HostNameVerdict } from '../util/host-name-policy.js';

/** The nod a prompt carries (context.showHandover); only the presenter is read. */
export type PromptHandover = { nextShow?: { presenter?: unknown } | null } | null;

export interface HostNameScene {
  personas: readonly { id?: unknown; name?: unknown }[];
  /** Persona ids on the air now (roster host and guests, the session's host). */
  onAir: readonly unknown[];
  /** Names a line may carry that are not personas (tracks, requesters, the station, the weather place). */
  names: readonly unknown[];
  /** The live nod (previewedShowHandover() now), for a caller that passes none. */
  handover?: PromptHandover;
}

// The nod a prompt context carried: its `showHandover` when the context has
// one (null included: that prompt offered nobody), else undefined (unknown,
// so the live nod stands in).
export function promptHandover(context: unknown): PromptHandover | undefined {
  if (!context || typeof context !== 'object' || !('showHandover' in context)) return undefined;
  return ((context as { showHandover?: PromptHandover }).showHandover ?? null);
}

// The persona ids a nod offers: every persona whose name is the presenter's.
export function offeredPresenterIds(
  handover: PromptHandover | undefined,
  personas: readonly ({ id?: unknown; name?: unknown } | null | undefined)[],
): unknown[] {
  const presenter = handover?.nextShow?.presenter;
  if (typeof presenter !== 'string' || !presenter.trim()) return [];
  const want = presenter.trim();
  return personas.filter(p => typeof p?.name === 'string' && p.name.trim() === want).map(p => p?.id);
}

let sceneProvider: (() => HostNameScene) | null = null;

export function setHostNameScene(provider: (() => HostNameScene) | null): void {
  sceneProvider = provider;
}

export function judgeHostNames(
  text: string,
  { speaker = null, kind = null, names = [], cast = [], retry = false, handover = undefined }: {
    speaker?: { id?: unknown; name?: unknown } | null;
    kind?: string | null;
    names?: readonly unknown[];
    /** The other voices of the exchange this line belongs to. */
    cast?: readonly ({ id?: unknown } | null | undefined)[];
    retry?: boolean;
    /** The nod the line's prompt carried (null: none); undefined reads the live one. */
    handover?: PromptHandover;
  } = {},
): HostNameVerdict {
  if (!text || !sceneProvider) return { action: 'keep' };
  let scene: HostNameScene;
  try {
    scene = sceneProvider();
  } catch {
    return { action: 'keep' };
  }
  return hostNameVerdict(text, {
    kind,
    speaker,
    personas: scene.personas,
    onAir: [
      ...scene.onAir,
      ...cast.map(p => p?.id),
      ...offeredPresenterIds(handover === undefined ? scene.handover : handover, scene.personas),
    ],
    names: [...names, ...scene.names],
    retry,
  });
}
