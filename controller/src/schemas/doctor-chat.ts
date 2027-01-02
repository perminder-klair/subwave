// DJ Doc's chat (#2792): what the panel sends, and the shape of a conversation
// both sides draw from. The controller stores exactly this shape
// (doctor/chat/store.ts) and streams it (doctor/chat/turn.ts).
import { z } from 'zod';

/** Longest message an operator can send. */
export const DOCTOR_CHAT_TEXT_MAX = 4000;

const doctorChatId = z.string().regex(/^[a-z0-9]{8,32}$/, { message: 'not a conversation id' });

/** An admin page's path, so he knows what the operator is looking at. Never a
 *  query string: a page may keep a search or a token there. */
const doctorChatPage = z.string().max(200).regex(/^\/admin[a-z0-9/_-]*$/i, { message: 'page must be an admin path' });

export const doctorChatSendSchema = z.object({
  /** Absent: a new conversation. */
  chatId: doctorChatId.optional(),
  text: z.string().trim().min(1, { message: 'write a message first' }).max(DOCTOR_CHAT_TEXT_MAX, { message: `keep it under ${DOCTOR_CHAT_TEXT_MAX} characters` }),
  page: doctorChatPage.optional(),
});
export type DoctorChatSend = z.infer<typeof doctorChatSendSchema>;

export const doctorChatDecisionSchema = z.object({ decision: z.enum(['run', 'dismiss']) });

/** `now` runs as he asks for it and leaves a receipt; `confirm` waits for a press. */
export type DoctorChatRisk = 'now' | 'confirm';
export type DoctorChatActionState = 'proposed' | 'running' | 'done' | 'failed' | 'dismissed' | 'expired';

export interface DoctorChatChange { label: string; before: string; after: string }

export interface DoctorChatAction {
  id: string;
  /** Which entry of doctor/chat/actions.ts. */
  name: string;
  title: string;
  /** What it will do to the station, in a sentence. */
  detail: string;
  risk: DoctorChatRisk;
  state: DoctorChatActionState;
  params: Record<string, unknown>;
  changes?: DoctorChatChange[];
  /** What came of it, or why it failed. */
  result?: string;
  at: string;
  /** A proposal nobody pressed by then is void. */
  expiresAt: string;
}

export interface DoctorChatTrack { id: string; title: string; artist: string; album?: string; note?: string }
export interface DoctorChatFinding {
  section: string;
  label: string;
  status: 'warn' | 'fail';
  detail?: string;
  hint?: string;
}

export type DoctorChatCard =
  | { kind: 'tracks'; title: string; tracks: DoctorChatTrack[] }
  | { kind: 'health'; at: string; counts: { ok: number; warn: number; fail: number; skip: number }; findings: DoctorChatFinding[] }
  | { kind: 'on-air'; show: string | null; host: string | null; current: DoctorChatTrack | null; upcoming: DoctorChatTrack[] }
  | { kind: 'picks'; picks: Array<{ at: string; track: string; reason: string }> };

/** What the figure does while a tool runs: a part of the rig, or thinking. */
export type DoctorChatAct = 'brain' | 'crate' | 'mix' | 'voice' | 'extras';

export type DoctorChatPart =
  | { type: 'text'; step: number; text: string }
  | { type: 'look'; step: number; id: string; tool: string; label: string; act: DoctorChatAct; state: 'running' | 'done' | 'failed' }
  | { type: 'card'; step: number; card: DoctorChatCard }
  | { type: 'action'; step: number; action: DoctorChatAction };

export interface DoctorChatMessage {
  id: string;
  role: 'user' | 'assistant';
  at: string;
  status: 'running' | 'done' | 'stopped' | 'failed';
  parts: DoctorChatPart[];
  /** Why it failed, in words for the operator. */
  error?: string;
  /** The DJ has the model, so the answer is on hold. */
  waiting?: boolean;
}

export interface DoctorChat {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: DoctorChatMessage[];
}

export type DoctorChatSummary = Pick<DoctorChat, 'id' | 'title' | 'createdAt' | 'updatedAt'> & { running: boolean };

// ── The notebook ──
export const DOCTOR_NOTE_MAX = 400;
export const DOCTOR_NOTES_MAX = 60;
export const doctorNoteSchema = z.object({
  text: z.string().trim().min(1, { message: 'write the note first' }).max(DOCTOR_NOTE_MAX, { message: `keep a note under ${DOCTOR_NOTE_MAX} characters` }),
  /** Who wrote it. An edit makes it the operator's. */
  by: z.enum(['doc', 'operator']).default('operator'),
});
export interface DoctorNote { id: string; text: string; by: 'doc' | 'operator'; at: string }

/** DJ Doc taps the glass: something broke. Picked by rule, never written by the model. */
export interface DoctorGlassNote {
  /** The same until this trouble ends and comes back, so waving it away lasts. */
  id: string;
  text: string;
  /** What "Look into it" asks him. */
  ask: string;
}
