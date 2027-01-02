// One answer from DJ Doc: runs the model with his tools, keeps the message it
// is writing, and tells whoever is watching (#2792).
//
//   * One answer at a time for the whole station, so a chat never puts more than
//     one request on the model the DJ uses.
//   * An answer runs on its own, not inside the request that asked for it: a
//     reload or a closed panel does not stop it, and opening the chat again picks
//     it up. Stop does.
//   * An action never happens twice. The model call may start again on the backup
//     provider, or a step may be written again after the DJ needed the model
//     (llm/sdk djChat), and both run its tools again. So each action is keyed by
//     what it does in this answer, and a second ask gets the first one's card.
//   * A card runs once: a press marks it running before anything is awaited.
//   * Nothing starts once an answer is over, by Stop or otherwise, and one that
//     had already started is waited for, so what is saved is what happened.

import { tool } from 'ai';
import type { ToolSet } from 'ai';
import * as settings from '../../settings.js';
import { getStationTimezone } from '../../time.js';
import { queue } from '../../broadcast/queue.js';
import { djChat, OnAirBusyError } from '../../llm/sdk.js';
import { primaryLeg } from '../../llm/provider.js';
import type { DoctorChat, DoctorChatAction, DoctorChatMessage, DoctorChatPart, DoctorChatRisk } from '../../schemas/doctor-chat.js';
import { CHAT_ACTIONS, chatAction } from './actions.js';
import type { ChatAction } from './actions.js';
import { LOOK_TOOLS, stationClock } from './look-tools.js';
import { listNotes } from './notebook.js';
import { readSoFar, riskNow } from './press-policy.js';
import { historyFor, systemPrompt } from './prompt.js';
import { redact, redactText } from './redact.js';
import type { StationApi } from './station.js';
import { addMessage, newId, saveChat } from './store.js';
import { isCompactModel, planChat } from './tool-choice-policy.js';

const CHAT_KIND = 'doctor:chat';
/** Past this an answer is given up: nobody is still waiting for it. */
const TURN_LIMIT_MS = 10 * 60_000;
/** A card nobody pressed by then describes a station that has moved on. */
export const PROPOSAL_TTL_MS = 60 * 60_000;
const MAX_ACTIONS_PER_TURN = 4;
const LOOK_NAMES: ReadonlySet<string> = new Set(LOOK_TOOLS.map((l) => l.hint.name));
const LISTENER_TOOLS: ReadonlySet<string> = new Set(LOOK_TOOLS.filter((l) => l.listenerWords).map((l) => l.hint.name));

export type ChatEvent =
  | { type: 'message'; message: DoctorChatMessage }
  | { type: 'text'; messageId: string; step: number; append: string }
  | { type: 'end' };
type Watcher = (event: ChatEvent) => void;

interface Turn {
  chat: DoctorChat;
  message: DoctorChatMessage;
  stop: AbortController;
  /** Aborted when the answer is over, however it ended: no action starts after. */
  over: AbortController;
  /** Actions asked for in this answer, until each has settled. */
  acting: Set<Promise<unknown>>;
  watchers: Set<Watcher>;
  finished: Promise<void>;
}
let turn: Turn | null = null;

export const runningChatId = (): string | null => turn?.chat.id ?? null;

export class ChatBusyError extends Error {
  constructor() {
    super('DJ Doc is still answering. Wait for him to finish, or stop him.');
    this.name = 'ChatBusyError';
  }
}

const tell = (t: Turn, event: ChatEvent) => { for (const w of [...t.watchers]) w(event); };
const show = (t: Turn) => tell(t, { type: 'message', message: t.message });

/** Follow the answer being written. False when there is none in this chat. The
 *  first event is the message so far. */
export function watchTurn(chatId: string, watcher: Watcher): (() => void) | null {
  if (turn?.chat.id !== chatId) return null;
  const t = turn;
  t.watchers.add(watcher);
  watcher({ type: 'message', message: t.message });
  return () => { t.watchers.delete(watcher); };
}

export function stopTurn(chatId: string): boolean {
  if (turn?.chat.id !== chatId) return false;
  turn.stop.abort(new Error('stopped by the operator'));
  return true;
}

/** Test seam. */
export const turnFinished = (): Promise<void> => turn?.finished ?? Promise.resolve();

export function startTurn({ chat, text, page, station }: {
  chat: DoctorChat; text: string; page?: string; station: StationApi;
}): { asked: DoctorChatMessage; message: DoctorChatMessage } {
  if (turn) throw new ChatBusyError();
  const at = new Date().toISOString();
  const asked: DoctorChatMessage = { id: newId(), role: 'user', at, status: 'done', parts: [{ type: 'text', step: 0, text }] };
  const message: DoctorChatMessage = { id: newId(), role: 'assistant', at, status: 'running', parts: [] };
  addMessage(chat, asked);
  const messages = [...chat.messages];
  addMessage(chat, message);
  const t: Turn = { chat, message, stop: new AbortController(), over: new AbortController(), acting: new Set(), watchers: new Set(), finished: Promise.resolve() };
  turn = t;
  t.finished = answer(t, { ...chat, messages }, text, page, station)
    .catch((err) => { queue.log('error', `DJ Doc's chat failed: ${redactText(String((err as Error)?.message || err))}`); })
    .finally(async () => {
      if (turn === t) turn = null;
      tell(t, { type: 'end' });
      t.watchers.clear();
      await saveChat(chat);
    });
  return { asked, message };
}

async function answer(t: Turn, sofar: DoctorChat, question: string, page: string | undefined, station: StationApi): Promise<void> {
  const { chat, message } = t;
  void saveChat(chat);
  const limit = AbortSignal.timeout(TURN_LIMIT_MS);
  const signal = AbortSignal.any([t.stop.signal, limit]);
  try {
    const s = settings.get();
    const leg = primaryLeg(CHAT_KIND);
    const plan = planChat({
      compact: isCompactModel(leg.label, leg.cfg.provider, leg.cfg.numCtx),
      hints: [...CHAT_ACTIONS.map((a) => a.hint), ...LOOK_TOOLS.map((l) => l.hint)],
      question,
      page,
    });
    const timezone = getStationTimezone();
    let step = 0;
    const out = await djChat({
      system: systemPrompt({
        station: s?.station || 'SUB/WAVE', clock: stationClock(new Date(), timezone) ?? '', timezone, page, compact: plan.compact, model: leg.label,
      }, sofar, await listNotes()),
      messages: historyFor(sofar, plan.historyChars),
      tools: toolsFor(t, plan.tools, plan.resultChars, station, () => step),
      maxSteps: plan.maxSteps,
      kind: 'doctor:chat',
      signal,
      events: {
        onStep: (n) => { step = n; },
        onText: (n, text) => writeText(t, n, text),
        onReset: (n) => {
          message.parts = message.parts.filter((p) => p.type === 'action' || p.step < n);
          show(t);
        },
        onWaiting: (waiting) => {
          if (waiting) message.waiting = true;
          else delete message.waiting;
          show(t);
        },
      },
    });
    if (!out.text && !message.parts.some((p) => p.type === 'text' && p.text)) {
      throw new Error('the model finished without writing anything');
    }
    message.status = 'done';
  } catch (err) {
    if (t.stop.signal.aborted) {
      message.status = 'stopped';
    } else {
      message.status = 'failed';
      message.error = limit.aborted
        ? 'That took longer than ten minutes, so I stopped. Try a smaller question.'
        : explain(err);
    }
  }
  t.over.abort(new Error('the answer is over'));
  await Promise.allSettled([...t.acting]);
  delete message.waiting;
  for (const p of message.parts) if (p.type === 'look' && p.state === 'running') p.state = 'failed';
  show(t);
}

/** Why there is no answer, in words that help. The station's own checks and
 *  fixes on the Doctor page need no model, so it says so. */
function explain(err: unknown): string {
  if (err instanceof OnAirBusyError) return 'The DJ needed the model for the whole wait, so I stood aside. Ask me again in a minute.';
  const why = redactText(String((err as Error)?.message || err)).replace(/\s+/g, ' ').slice(0, 300);
  return `I couldn't get an answer from the language model: ${why}. The health checks and fixes on the Doctor page still work without it.`;
}

function writeText(t: Turn, step: number, text: string): void {
  if (!text) return;
  const { message } = t;
  const part = message.parts.find((p): p is Extract<DoctorChatPart, { type: 'text' }> => p.type === 'text' && p.step === step);
  if (part && text.startsWith(part.text)) {
    const append = text.slice(part.text.length);
    if (!append) return;
    part.text = text;
    tell(t, { type: 'text', messageId: message.id, step, append });
    return;
  }
  if (part) part.text = text;
  else message.parts.push({ type: 'text', step, text });
  show(t);
}

function toolsFor(t: Turn, names: readonly string[], maxChars: number, station: StationApi, stepNow: () => number): ToolSet {
  const { message } = t;
  const made = new Map<string, Promise<DoctorChatAction>>();
  // Kept here for this answer: the look-ups of an abandoned run leave the
  // message, but not what they read.
  const read = readSoFar(t.chat, LISTENER_TOOLS, LOOK_NAMES);
  const tools: ToolSet = {};

  // What the model reads back: chosen fields, secrets hidden, cut to size.
  const forModel = (value: unknown): string => {
    const json = JSON.stringify(redact(value)) ?? 'null';
    return json.length > maxChars ? `${json.slice(0, maxChars)}… (cut short: ask for less)` : json;
  };

  async function looking<R>(name: string, label: string, act: Extract<DoctorChatPart, { type: 'look' }>['act'], work: () => Promise<R>): Promise<R> {
    const part: Extract<DoctorChatPart, { type: 'look' }> = { type: 'look', step: stepNow(), id: newId(), tool: name, label, act, state: 'running' };
    message.parts.push(part);
    show(t);
    try {
      const value = await work();
      part.state = 'done';
      return value;
    } catch (err) {
      part.state = 'failed';
      throw err;
    } finally {
      show(t);
    }
  }
  const failed = (err: unknown) => forModel({ error: String((err as Error)?.message || err).slice(0, 400) });

  for (const l of LOOK_TOOLS) {
    if (!names.includes(l.hint.name)) continue;
    tools[l.hint.name] = tool({
      description: l.description,
      inputSchema: l.input,
      execute: async (args: any) => {
        try {
          return await looking(l.hint.name, l.label, l.act, async () => {
            const step = stepNow();
            read.any = true;
            if (l.listenerWords) read.listeners = true;
            const { data, card } = await l.run(args, station);
            // The same card twice says nothing new.
            if (card && !t.over.signal.aborted && !message.parts.some((p) => p.type === 'card' && JSON.stringify(p.card) === JSON.stringify(redact(card)))) {
              message.parts.push({ type: 'card', step, card: redact(card) });
            }
            return forModel(data);
          });
        } catch (err) {
          return failed(err);
        }
      },
    } as any) as any;
  }

  for (const a of CHAT_ACTIONS) {
    if (!names.includes(a.hint.name)) continue;
    tools[a.hint.name] = tool({
      description: a.description,
      inputSchema: a.input,
      execute: async (args: any) => {
        const key = `${a.hint.name} ${JSON.stringify(args)}`;
        try {
          let ready = made.get(key);
          if (!ready) {
            if (made.size >= MAX_ACTIONS_PER_TURN) throw new Error('That is enough cards for one answer. Let the operator press these first.');
            const work = looking(a.hint.name, a.label, a.act, () => makeAction(t, a, riskNow(a.risk, a.pressAfter, read), args, station, stepNow()));
            ready = work;
            made.set(key, work);
            t.acting.add(work);
            const settled = () => { t.acting.delete(work); };
            work.then(settled, settled);
          }
          const card = await ready;
          return forModel(card.risk === 'now'
            ? { state: card.state, title: card.title, result: card.result }
            // Said this bluntly because a small model reads "waiting" and still reports it done.
            : { state: 'NOT DONE. Nothing has changed yet: the card is waiting for the operator to press it. Tell them to press it.', title: card.title, detail: card.detail, ...(card.changes ? { pressingItChanges: card.changes } : {}) });
        } catch (err) {
          made.delete(key);
          return failed(err);
        }
      },
    } as any) as any;
  }
  return tools;
}

/** What `work` answers, or a throw as soon as the answer is stopped or over. */
async function whileAnswering<R>(t: Turn, work: () => Promise<R>): Promise<R> {
  const ended = AbortSignal.any([t.stop.signal, t.over.signal]);
  ended.throwIfAborted();
  let onEnd: (() => void) | undefined;
  try {
    const result = await Promise.race([work(), new Promise<never>((_, reject) => {
      onEnd = () => reject(ended.reason);
      ended.addEventListener('abort', onEnd, { once: true });
    })]);
    // Ended in the same moment: the result must not be acted on.
    ended.throwIfAborted();
    return result;
  } finally {
    if (onEnd) ended.removeEventListener('abort', onEnd);
  }
}

async function makeAction(t: Turn, entry: ChatAction, risk: DoctorChatRisk, args: unknown, station: StationApi, step: number): Promise<DoctorChatAction> {
  const p = await whileAnswering(t, () => entry.propose(args, station));
  const now = Date.now();
  const card: DoctorChatAction = {
    id: newId(),
    name: entry.hint.name,
    title: p.title,
    detail: p.detail,
    risk,
    state: 'proposed',
    params: p.params,
    ...(p.changes ? { changes: p.changes } : {}),
    at: new Date(now).toISOString(),
    expiresAt: new Date(now + PROPOSAL_TTL_MS).toISOString(),
  };
  t.message.parts.push({ type: 'action', step, action: card });
  if (risk === 'now') await runAction(entry, card, station);
  return card;
}

async function runAction(entry: ChatAction, card: DoctorChatAction, station: StationApi): Promise<void> {
  card.state = 'running';
  try {
    card.result = await entry.run(card.params, station);
    card.state = 'done';
  } catch (err) {
    card.state = 'failed';
    card.result = redactText(String((err as Error)?.message || err)).slice(0, 300);
  }
}

export class ActionGoneError extends Error {}

/** The operator pressed a card, or waved it away. */
export async function decideAction({ chat, actionId, decision, station }: {
  chat: DoctorChat; actionId: string; decision: 'run' | 'dismiss'; station: StationApi;
}): Promise<DoctorChatAction> {
  const card = chat.messages.flatMap((m) => m.parts).flatMap((p) => (p.type === 'action' ? [p.action] : [])).find((a) => a.id === actionId);
  if (!card) throw new ActionGoneError('That card is not in this conversation.');
  if (card.state !== 'proposed') throw new ActionGoneError(`That one is already ${card.state}.`);
  const entry = chatAction(card.name);
  const live = () => { if (turn?.chat === chat) show(turn); };
  if (decision === 'dismiss') {
    card.state = 'dismissed';
  } else if (!entry || Date.now() > Date.parse(card.expiresAt)) {
    card.state = 'expired';
    card.result = 'This card is over an hour old, so ask again for a fresh one.';
  } else {
    const work = runAction(entry, card, station);
    live();
    await work;
    const outcome: string = card.state;
    queue.log('scheduler', `DJ Doc: ${card.title} — ${outcome === 'done' ? 'done' : `failed: ${card.result}`}`);
  }
  live();
  await saveChat(chat);
  return card;
}
