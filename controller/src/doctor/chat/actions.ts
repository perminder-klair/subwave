// Everything DJ Doc can do to the station. One entry each.
//
// The model never runs a risky one. Its tool makes a proposal: the entry checks
// the request, writes what will happen in fixed words, and the card waits for
// the operator to press it (turn.ts decideAction). Only `risk: 'now'` runs
// without a press, only for something small the operator can undo, and not once
// he has read words that could have asked for it (press-policy.ts).
//
// Every entry goes through the admin route its button uses (station.ts), never
// around it.

import { z } from 'zod';
import type { DoctorChatAct, DoctorChatChange, DoctorChatRisk } from '../../schemas/doctor-chat.js';
import type { FixId } from '../types.js';
import { DESK_ACTIONS } from './desk-actions.js';
import { takeNote } from './note-action.js';
import { changePresenter } from './presenter-action.js';
import { changeSetting } from './settings-action.js';
import type { PressAfter } from './press-policy.js';
import type { StationApi } from './station.js';
import type { ToolHint } from './tool-choice-policy.js';

export interface Proposal {
  title: string;
  /** What will happen, listeners included, in the station's words. */
  detail: string;
  /** What run() is given: resolved, so a press does what the card says. */
  params: Record<string, unknown>;
  changes?: DoctorChatChange[];
}

export interface ChatAction<A = any> {
  hint: ToolHint;
  label: string;
  act: DoctorChatAct;
  risk: DoctorChatRisk;
  /** For `risk: 'now'`: the reading that makes it wait for a press after all. */
  pressAfter?: PressAfter;
  description: string;
  input: z.ZodType<A>;
  /** Throws, with a reason for the model, when it can't be done. */
  propose(args: A, station: StationApi): Promise<Proposal>;
  /** Answers what came of it, for the receipt. */
  run(params: any, station: StationApi): Promise<string>;
}

const action = <A>(entry: ChatAction<A>): ChatAction<A> => entry;

interface Fix { title: string; detail: string; path: string; done: string }

const FIXES: Record<FixId, Fix> = {
  'refresh-playlist': {
    title: 'Rebuild the coast playlist',
    detail: 'Writes a fresh backup playlist for this hour. Nothing on air changes.',
    path: '/dj/refresh-playlist',
    done: 'The coast playlist is fresh.',
  },
  'restart-mixer': {
    title: 'Restart the mixer',
    detail: 'The stream drops for a few seconds and every listener reconnects.',
    path: '/restart-mixer',
    done: 'The mixer is restarting. Give it a few seconds to come back on air.',
  },
  'generate-jingles': {
    title: 'Generate the starter jingles',
    detail: 'Renders the default jingles in the station voice. It can take a minute, and they join the rotation.',
    path: '/onboarding/generate-jingles',
    done: 'The jingles are in the rotation.',
  },
  'tag-library': {
    title: 'Start tagging the library',
    detail: 'Runs in the background and calls the language model for each batch, so it uses tokens. The station keeps playing.',
    path: '/tag-library',
    done: 'Tagging has started. The Library page shows how far it is.',
  },
  'subsonic-reset': {
    title: 'Reset the music server error count',
    detail: 'Clears the error statistics so new errors stand out. It repairs nothing.',
    path: '/debug/subsonic/reset',
    done: 'The error count starts from zero.',
  },
};
const FIX_IDS = Object.keys(FIXES) as [FixId, ...FixId[]];

const fix = action({
  hint: { name: 'propose_fix', core: true, words: ['fix', 'repair', 'restart', 'jingle', 'tag', 'reset', 'refresh', 'sort'], pages: ['doctor'] },
  label: 'Getting a fix ready',
  act: 'mix',
  risk: 'confirm',
  description: 'Offer one of the one-click fixes as a card the operator can press. Use the fixId a health problem carries, or when the operator asks for one: refresh-playlist rebuilds the coast playlist, restart-mixer restarts the stream (listeners drop for a few seconds), generate-jingles, tag-library, subsonic-reset clears the music server error count.',
  input: z.object({ fix: z.enum(FIX_IDS) }),
  async propose({ fix: id }) {
    const { title, detail } = FIXES[id];
    return { title, detail, params: { fix: id } };
  },
  async run({ fix: id }: { fix: FixId }, station) {
    await station.send('POST', FIXES[id].path);
    return FIXES[id].done;
  },
});

export const CHAT_ACTIONS: readonly ChatAction[] = [fix, ...DESK_ACTIONS, changeSetting, changePresenter, takeNote];

/** By the name stored on a card. */
export const chatAction = (name: string): ChatAction | undefined => CHAT_ACTIONS.find((a) => a.hint.name === name);
