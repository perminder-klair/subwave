// DJ Doc's chat (#2792). Admin only: the answers read logs, requests and
// settings, and a card changes the station. The service is doctor/chat/.
import express from 'express';
import type { Request, Response } from 'express';
import { requireAdmin } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { clientIp } from '../middleware/ratelimit.js';
import { doctorChatDecisionSchema, doctorChatSendSchema, doctorNoteSchema } from '../schemas/doctor-chat.js';
import type { DoctorChatSend } from '../schemas/doctor-chat.js';
import { currentGlassNote } from '../doctor/chat/glass.js';
import { addNote, deleteNote, editNote, listNotes } from '../doctor/chat/notebook.js';
import { createChat, deleteChat, getChat, listChats } from '../doctor/chat/store.js';
import { loopbackStation } from '../doctor/chat/station.js';
import { ActionGoneError, ChatBusyError, decideAction, runningChatId, startTurn, stopTurn, watchTurn } from '../doctor/chat/turn.js';

export const router = express.Router();

const stationFor = (req: Request) => loopbackStation({
  authorization: typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined,
  ip: clientIp(req),
});

// A proxy that sees nothing for a while may close the stream, and an answer can
// wait minutes for the DJ.
const KEEPALIVE_MS = 15_000;

/** Stream the answer being written in this chat until it ends. */
function stream(res: Response, chatId: string, first?: { event: string; data: unknown }): void {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  const send = (event: string, data: unknown) => { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
  if (first) send(first.event, first.data);
  const beat = setInterval(() => { res.write(': still here\n\n'); }, KEEPALIVE_MS);
  const done = () => { clearInterval(beat); if (!res.writableEnded) res.end(); };
  const unwatch = watchTurn(chatId, (event) => {
    if (event.type === 'end') { send('end', {}); done(); }
    else send(event.type, event);
  });
  if (!unwatch) { send('end', {}); done(); return; }
  // The panel closing leaves the answer running.
  res.on('close', () => { clearInterval(beat); unwatch(); });
}

const fail = (res: Response, err: unknown) => {
  const status = err instanceof ChatBusyError || err instanceof ActionGoneError ? 409 : 500;
  res.status(status).json({ error: (err as Error)?.message || 'chat failed' });
};

router.get('/doctor/chats', requireAdmin, async (_req, res) => {
  try {
    res.json({ chats: await listChats(runningChatId()) });
  } catch (err) { fail(res, err); }
});

router.post('/doctor/chats', requireAdmin, validateBody(doctorChatSendSchema), async (req, res) => {
  const { chatId, text, page } = req.body as DoctorChatSend;
  try {
    if (runningChatId()) throw new ChatBusyError();
    const chat = chatId ? await getChat(chatId) : await createChat(text);
    if (!chat) return res.status(404).json({ error: 'That conversation is gone.' });
    const { asked } = startTurn({ chat, text, page, station: stationFor(req) });
    stream(res, chat.id, { event: 'start', data: { chatId: chat.id, title: chat.title, asked } });
  } catch (err) { fail(res, err); }
});

router.get('/doctor/chats/:id', requireAdmin, async (req, res) => {
  try {
    const chat = await getChat(String(req.params.id));
    if (!chat) return res.status(404).json({ error: 'That conversation is gone.' });
    res.json({ chat, running: runningChatId() === chat.id });
  } catch (err) { fail(res, err); }
});

router.get('/doctor/chats/:id/stream', requireAdmin, (req, res) => {
  stream(res, String(req.params.id));
});

router.post('/doctor/chats/:id/stop', requireAdmin, (req, res) => {
  res.json({ stopped: stopTurn(String(req.params.id)) });
});

router.delete('/doctor/chats/:id', requireAdmin, async (req, res) => {
  try {
    const id = String(req.params.id);
    stopTurn(id);
    if (!(await deleteChat(id))) return res.status(404).json({ error: 'That conversation is gone.' });
    res.json({ ok: true });
  } catch (err) { fail(res, err); }
});

router.post('/doctor/chats/:id/actions/:actionId', requireAdmin, validateBody(doctorChatDecisionSchema), async (req, res) => {
  try {
    const chat = await getChat(String(req.params.id));
    if (!chat) return res.status(404).json({ error: 'That conversation is gone.' });
    const action = await decideAction({ chat, actionId: String(req.params.actionId), decision: req.body.decision, station: stationFor(req) });
    res.json({ action });
  } catch (err) { fail(res, err); }
});

// ── The notebook ──
const NO_NOTE = { error: 'That note is gone.' };

router.get('/doctor/notebook', requireAdmin, async (_req, res) => {
  try {
    res.json({ notes: await listNotes() });
  } catch (err) { fail(res, err); }
});

router.post('/doctor/notebook', requireAdmin, validateBody(doctorNoteSchema), async (req, res) => {
  try {
    res.json({ note: await addNote(req.body) });
  } catch (err) { fail(res, err); }
});

router.put('/doctor/notebook/:id', requireAdmin, validateBody(doctorNoteSchema), async (req, res) => {
  try {
    const note = await editNote(String(req.params.id), req.body);
    if (!note) return res.status(404).json(NO_NOTE);
    res.json({ note });
  } catch (err) { fail(res, err); }
});

router.delete('/doctor/notebook/:id', requireAdmin, async (req, res) => {
  try {
    if (!(await deleteNote(String(req.params.id)))) return res.status(404).json(NO_NOTE);
    res.json({ ok: true });
  } catch (err) { fail(res, err); }
});

/** Is something wrong enough to tap the glass for? Polled by the admin. */
router.get('/doctor/glass', requireAdmin, async (_req, res) => {
  try {
    res.json({ note: await currentGlassNote() });
  } catch (err) { fail(res, err); }
});
