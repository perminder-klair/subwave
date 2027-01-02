// Saved conversations with DJ Doc, one JSON file each under
// state/doctor-chats/. Admin-only, per station, and never read by anything that
// writes for the air.
//
// A conversation is one object while it is open: a turn still writing and a
// press on one of its cards both change the same one, so neither can save over
// the other. Files are written through one serial writer each.
//
// Kept out of the backup zip on purpose, as the DJ's own sessions are: they are
// a record of what was said, not configuration.

import { mkdir, readFile, readdir, unlink } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { STATE_DIR } from '../../config.js';
import { createSerialFileWriter } from '../../util/atomic-file.js';
import { setAsideUnreadable } from '../../util/set-aside.js';
import type { DoctorChat, DoctorChatMessage, DoctorChatSummary } from '../../schemas/doctor-chat.js';

const DIR = `${STATE_DIR}/doctor-chats`;
/** Conversations kept; the oldest go first. */
export const MAX_CHATS = 60;
/** Messages kept in one; its oldest go first. */
const MAX_MESSAGES = 200;
const TITLE_MAX = 70;
const FILE_RE = /^([a-z0-9]{8,32})\.json$/;

interface Entry { chat: DoctorChat; write: ReturnType<typeof createSerialFileWriter> }
const open = new Map<string, Entry>();
let ready: Promise<void> | null = null;

export const newId = () => randomBytes(8).toString('hex');

// Whatever was in flight when the controller stopped can't still be: an answer
// is cut short, and an action's outcome is not known.
function settle(chat: DoctorChat): DoctorChat {
  for (const m of chat.messages) {
    if (m.status === 'running') { m.status = 'stopped'; delete m.waiting; }
    for (const p of m.parts) {
      if (p.type === 'look' && p.state === 'running') p.state = 'failed';
      if (p.type === 'action' && p.action.state === 'running') {
        p.action.state = 'failed';
        p.action.result = 'The controller restarted before this finished, so check whether it happened.';
      }
    }
  }
  return chat;
}

function isChat(v: unknown): v is DoctorChat {
  const c = v as DoctorChat | null;
  return !!c && typeof c.id === 'string' && Array.isArray(c.messages) && c.messages.every((m) => Array.isArray(m?.parts));
}

function loadAll(): Promise<void> {
  ready ??= (async () => {
    let names: string[] = [];
    try {
      await mkdir(DIR, { recursive: true });
      names = await readdir(DIR);
    } catch (err) {
      console.warn(`[doctor-chat] ${DIR} could not be opened: ${(err as Error).message}`);
    }
    for (const name of names) {
      const id = FILE_RE.exec(name)?.[1];
      if (!id) continue;
      const path = `${DIR}/${name}`;
      try {
        const chat = JSON.parse(await readFile(path, 'utf8'));
        if (!isChat(chat) || chat.id !== id) throw new Error('not a conversation');
        open.set(id, { chat: settle(chat), write: createSerialFileWriter(path) });
      } catch (err) {
        await setAsideUnreadable(path, '[doctor-chat]', err);
      }
    }
  })();
  return ready;
}

export async function getChat(id: string): Promise<DoctorChat | null> {
  await loadAll();
  return open.get(id)?.chat ?? null;
}

export async function listChats(runningId: string | null): Promise<DoctorChatSummary[]> {
  await loadAll();
  return [...open.values()]
    .map(({ chat: { id, title, createdAt, updatedAt } }) => ({ id, title, createdAt, updatedAt, running: id === runningId }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function createChat(firstText: string): Promise<DoctorChat> {
  await loadAll();
  const at = new Date().toISOString();
  const line = firstText.replace(/\s+/g, ' ').trim();
  const chat: DoctorChat = {
    id: newId(),
    title: line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1).trimEnd()}…` : line,
    createdAt: at,
    updatedAt: at,
    messages: [],
  };
  open.set(chat.id, { chat, write: createSerialFileWriter(`${DIR}/${chat.id}.json`) });
  const oldest = [...open.values()].map((e) => e.chat).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  for (const old of oldest.slice(0, Math.max(0, open.size - MAX_CHATS))) {
    if (old.id !== chat.id) await deleteChat(old.id);
  }
  return chat;
}

export function addMessage(chat: DoctorChat, message: DoctorChatMessage): void {
  chat.messages.push(message);
  if (chat.messages.length > MAX_MESSAGES) chat.messages.splice(0, chat.messages.length - MAX_MESSAGES);
}

/** Best-effort: a full disk must not lose the answer on screen. */
export async function saveChat(chat: DoctorChat): Promise<void> {
  const entry = open.get(chat.id);
  if (!entry || entry.chat !== chat) return; // deleted meanwhile
  chat.updatedAt = new Date().toISOString();
  try {
    await entry.write(JSON.stringify(chat));
    // Deleted while the write was under way: it must not come back.
    if (!open.has(chat.id)) await unlink(`${DIR}/${chat.id}.json`).catch(() => {});
  } catch (err) {
    console.warn(`[doctor-chat] ${chat.id} could not be saved: ${(err as Error).message}`);
  }
}

export async function deleteChat(id: string): Promise<boolean> {
  await loadAll();
  if (!open.delete(id)) return false;
  await unlink(`${DIR}/${id}.json`).catch(() => {});
  return true;
}

/** Test seam: read the folder again, as a restart would. */
export function reloadChatsForTest(): void {
  open.clear();
  ready = null;
}
