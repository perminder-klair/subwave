'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AdminResponseError, adminResponse, type AdminFetch } from '../../../lib/admin-query';
import { errorMessage } from '../../../lib/notify';
import type { DoctorChatMessage, DoctorChatSummary, DoctorGlassNote } from '../../../lib/schemas.generated';
import { appendText, chatStreamReader } from './chat-events';
import { docChatKeys, docNotebookKey, patchChat, useDecideDocAction, useDeleteDocChat, useDocChat, useDocChatList, useDocGlass, withAction, type ChatRead } from './queries';

// One conversation with DJ Doc for the whole admin. It lives in the shell, so
// the side panel and the doctor page show the same one, and it carries on
// through page changes. The answer runs on the controller: a reload picks it up
// again from GET /doctor/chats/:id/stream.

/** The station's own words when it refused, without the path and status. */
const refusal = (e: unknown) => (e instanceof AdminResponseError && typeof e.body.error === 'string' ? e.body.error : errorMessage(e));

const OPEN_KEY = 'subwave_doc_open';
const CHAT_KEY = 'subwave_doc_chat';
/** The last tap on the glass the operator dealt with, on this browser. */
const GLASS_KEY = 'subwave_doc_glass';
const recall = (key: string) => { try { return sessionStorage.getItem(key); } catch { return null; } };
const keep = (key: string, value: string | null) => {
  try { if (value) sessionStorage.setItem(key, value); else sessionStorage.removeItem(key); } catch { /* private mode */ }
};

/** What the shell's banners found, for the face he pulls at rest. */
export interface ShellSignals { navidromeOk: boolean; musicStarved: boolean }

interface DocChatValue {
  signals: ShellSignals;
  open: boolean;
  setOpen: (open: boolean) => void;
  /** The operator just opened or closed him here, so he slides. After a reload
   *  or a page change he is simply there. */
  moved: boolean;
  chatId: string | null;
  title: string | null;
  messages: DoctorChatMessage[];
  chats: DoctorChatSummary[];
  loading: boolean;
  /** An answer is being written in this conversation. */
  running: boolean;
  error: string | null;
  /** Resolves false when the question was not taken, so the box keeps it. */
  send: (text: string) => Promise<boolean>;
  stop: () => void;
  decide: (actionId: string, decision: 'run' | 'dismiss') => void;
  deciding: string | null;
  pick: (id: string | null) => void;
  remove: (id: string) => void;
  /** Something broke and nobody has waved it away yet. */
  glass: DoctorGlassNote | null;
  /** Asks him about it, in a new conversation. */
  lookInto: () => void;
  waveAway: () => void;
}

const Ctx = createContext<DocChatValue | null>(null);

export function useDocChatState(): DocChatValue {
  const value = useContext(Ctx);
  if (!value) throw new Error('useDocChatState needs DocChatProvider');
  return value;
}

export function DocChatProvider({ adminFetch, pathname, signals: { navidromeOk, musicStarved }, children }: {
  adminFetch: AdminFetch; pathname: string | null; signals: ShellSignals; children: ReactNode;
}) {
  const client = useQueryClient();
  const [open, setOpenState] = useState(false);
  const [movedOn, setMovedOn] = useState<string | null>(null);
  const [chatId, setChatId] = useState<string | null>(null);
  const [live, setLive] = useState<{ chatId: string; message: DoctorChatMessage } | null>(null);
  const [asking, setAsking] = useState<DoctorChatMessage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reading = useRef<AbortController | null>(null);

  const onDoctorPage = !!pathname?.startsWith('/admin/doctor');
  const active = open || onDoctorPage;
  const list = useDocChatList(adminFetch, active);
  const one = useDocChat(adminFetch, chatId, active);
  const decision = useDecideDocAction(adminFetch);
  const deletion = useDeleteDocChat(adminFetch);
  const tap = useDocGlass(adminFetch).data ?? null;
  // Unread until hydration, so a tap already waved away never flashes up.
  const [waved, setWaved] = useState<string | null | undefined>(undefined);

  // After hydration, so the server's first paint has no panel to disagree with.
  useEffect(() => {
    setOpenState(recall(OPEN_KEY) === '1');
    setChatId(recall(CHAT_KEY));
    try { setWaved(localStorage.getItem(GLASS_KEY)); } catch { setWaved(null); }
  }, []);
  useEffect(() => () => reading.current?.abort(), []);

  const setOpen = useCallback((next: boolean) => {
    setOpenState(next);
    setMovedOn(pathname);
    keep(OPEN_KEY, next ? '1' : null);
  }, [pathname]);
  const pick = useCallback((id: string | null) => {
    reading.current?.abort();
    reading.current = null;
    setLive(null);
    setAsking(null);
    setError(null);
    setChatId(id);
    keep(CHAT_KEY, id);
  }, []);

  /** Reads one stream to its end. Answers whether the question was taken. */
  const follow = useCallback(async (request: (signal: AbortSignal) => Promise<Response>, onTaken?: () => void): Promise<void> => {
    reading.current?.abort();
    const stop = new AbortController();
    reading.current = stop;
    let id = chatId;
    try {
      const response = await request(stop.signal);
      const reader = response.body?.getReader();
      if (!reader) throw new Error('This browser can’t read the answer as it is written.');
      const decoder = new TextDecoder();
      const read = chatStreamReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        for (const e of read(decoder.decode(value, { stream: true }))) {
          if (stop.signal.aborted) return;
          if (e.event === 'start') {
            id = e.data.chatId;
            const { asked, title } = e.data;
            const at = asked.at;
            client.setQueryData<ChatRead>(docChatKeys.one(id), (old) => ({
              running: true,
              chat: old?.chat
                ? { ...old.chat, messages: [...old.chat.messages, asked] }
                : { id: e.data.chatId, title, createdAt: at, updatedAt: at, messages: [asked] },
            }));
            setAsking(null);
            setChatId(id);
            keep(CHAT_KEY, id);
            onTaken?.();
          } else if (e.event === 'message' && id) {
            const following = id;
            setLive({ chatId: following, message: e.data.message });
          } else if (e.event === 'text') {
            setLive((old) => {
              const message = appendText(old?.message ?? null, e.data);
              return old && message ? { ...old, message } : old;
            });
          }
        }
      }
    } finally {
      if (reading.current === stop) {
        reading.current = null;
        if (id) {
          // The saved conversation replaces the live copy in one step.
          await client.invalidateQueries({ queryKey: docChatKeys.one(id), exact: true });
          void client.invalidateQueries({ queryKey: docChatKeys.list(), exact: true });
          // He may have written something down.
          void client.invalidateQueries({ queryKey: docNotebookKey, exact: true });
        }
        if (reading.current === null) setLive(null);
      }
    }
  }, [chatId, client]);

  const ask = useCallback(async (text: string, into: string | null) => {
    setError(null);
    setAsking({ id: 'asking', role: 'user', at: new Date().toISOString(), status: 'done', parts: [{ type: 'text', step: 0, text }] });
    let taken = false;
    const page = pathname && /^\/admin[a-z0-9/_-]*$/i.test(pathname) ? pathname : undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        follow((signal) => (
          // admin-query-imperative: doc-chat-send
          adminResponse(adminFetch, '/doctor/chats', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text, ...(into ? { chatId: into } : {}), ...(page ? { page } : {}) }),
            signal,
          })
        ), () => { taken = true; resolve(); }).then(resolve, reject);
      });
    } catch (e) {
      if (!taken) setError(refusal(e));
    } finally {
      setAsking(null);
    }
    return taken;
  }, [adminFetch, follow, pathname]);
  const send = useCallback((text: string) => ask(text, chatId), [ask, chatId]);

  const glass = tap && waved !== undefined && tap.id !== waved ? tap : null;
  const waveAway = useCallback(() => {
    if (!tap) return;
    setWaved(tap.id);
    try { localStorage.setItem(GLASS_KEY, tap.id); } catch { /* private mode */ }
  }, [tap]);
  const lookInto = useCallback(() => {
    if (!tap) return;
    pick(null);
    if (!onDoctorPage) setOpen(true);
    void ask(tap.ask, null).then((taken) => { if (taken) waveAway(); });
  }, [ask, onDoctorPage, pick, setOpen, tap, waveAway]);

  // An answer someone else started, or one a reload or a dropped line lost.
  const orphaned = !!chatId && one.data?.running === true && one.data.chat.id === chatId;
  useEffect(() => {
    if (!orphaned || reading.current || !chatId) return;
    const t = window.setTimeout(() => {
      if (reading.current) return;
      void follow((signal) => (
        // admin-query-imperative: doc-chat-attach
        adminResponse(adminFetch, `/doctor/chats/${encodeURIComponent(chatId)}/stream`, { signal })
      )).catch(() => {});
    }, 300);
    return () => window.clearTimeout(t);
  }, [adminFetch, chatId, follow, orphaned, one.dataUpdatedAt]);

  // A conversation deleted elsewhere: start a new one.
  useEffect(() => {
    if (one.error && 'status' in one.error && one.error.status === 404) pick(null);
  }, [one.error, pick]);

  const saved = one.data?.chat.id === chatId ? one.data?.chat : undefined;
  const messages = useMemo(() => {
    const base = saved?.messages ?? [];
    const now = live && live.chatId === chatId ? live.message : null;
    const merged = now
      ? (base.some((m) => m.id === now.id) ? base.map((m) => (m.id === now.id ? now : m)) : [...base, now])
      : base;
    return asking ? [...merged, asking] : merged;
  }, [asking, chatId, live, saved]);

  const stop = useCallback(() => {
    if (!chatId) return;
    // admin-query-imperative: doc-chat-stop
    void adminResponse(adminFetch, `/doctor/chats/${encodeURIComponent(chatId)}/stop`, { method: 'POST' }).catch(() => {});
  }, [adminFetch, chatId]);

  const { mutate: decideNow } = decision;
  const decide = useCallback((actionId: string, choice: 'run' | 'dismiss') => {
    if (!chatId) return;
    if (choice === 'run') {
      const running = (m: DoctorChatMessage) => {
        const part = m.parts.find((p) => p.type === 'action' && p.action.id === actionId);
        return part?.type === 'action' ? withAction(m, { ...part.action, state: 'running' }) : m;
      };
      patchChat(client, chatId, (all) => all.map(running));
    }
    decideNow({ chatId, actionId, decision: choice }, {
      onError: () => { void client.invalidateQueries({ queryKey: docChatKeys.one(chatId), exact: true }); },
    });
  }, [chatId, client, decideNow]);

  const { mutate: removeNow } = deletion;
  const remove = useCallback((id: string) => {
    if (id === chatId) pick(null);
    removeNow(id);
  }, [chatId, pick, removeNow]);

  const last = messages.at(-1);
  const value = useMemo<DocChatValue>(() => ({
    signals: { navidromeOk, musicStarved },
    open, setOpen, moved: movedOn !== null && movedOn === pathname, chatId, title: saved?.title ?? null, messages,
    chats: list.data ?? [],
    loading: !!chatId && one.isPending && active,
    running: !!asking || (last?.role === 'assistant' && last.status === 'running'),
    error, send, stop, decide,
    deciding: decision.isPending ? decision.variables.actionId : null,
    pick, remove, glass, lookInto, waveAway,
  }), [active, asking, chatId, decide, decision.isPending, decision.variables, error, glass, last, list.data, lookInto, messages, movedOn, musicStarved, navidromeOk, one.isPending, open, pathname, pick, remove, saved?.title, send, setOpen, stop, waveAway]);

  return <Ctx value={value}>{children}</Ctx>;
}
