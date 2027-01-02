'use client';

import type { QueryClient } from '@tanstack/react-query';
import { adminJson, useAdminMutation, useAdminQuery, type AdminFetch } from '../../../lib/admin-query';
import type { DoctorChat, DoctorChatAction, DoctorChatMessage, DoctorChatSummary, DoctorGlassNote, DoctorNote } from '../../../lib/schemas.generated';
import { doctorKeys } from '../doctor-queries';

export interface ChatRead { chat: DoctorChat; running: boolean }

export const docChatKeys = {
  all: ['doctor-chat'] as const,
  list: () => ['doctor-chat', 'list'] as const,
  one: (id: string) => ['doctor-chat', 'one', id] as const,
};

const path = (id: string) => `/doctor/chats/${encodeURIComponent(id)}`;

export function useDocChatList(adminFetch: AdminFetch, enabled: boolean) {
  return useAdminQuery<DoctorChatSummary[]>({
    key: docChatKeys.list(),
    adminFetch,
    enabled,
    request: async (fetcher, signal) => (await adminJson<{ chats: DoctorChatSummary[] }>(fetcher, '/doctor/chats', undefined, signal)).chats,
  });
}

export function useDocChat(adminFetch: AdminFetch, id: string | null, enabled: boolean) {
  return useAdminQuery<ChatRead>({
    key: docChatKeys.one(id ?? 'none'),
    adminFetch,
    enabled: enabled && !!id,
    request: (fetcher, signal) => adminJson<ChatRead>(fetcher, path(id ?? ''), undefined, signal),
  });
}

export function useDeleteDocChat(adminFetch: AdminFetch) {
  return useAdminMutation<void, string>({
    adminFetch,
    request: async (id, fetcher) => { await adminJson(fetcher, path(id), { method: 'DELETE' }); },
    onDone: async (_d, id, client) => {
      client.removeQueries({ queryKey: docChatKeys.one(id), exact: true });
      await client.invalidateQueries({ queryKey: docChatKeys.list(), exact: true });
    },
  });
}

export interface Decision { chatId: string; actionId: string; decision: 'run' | 'dismiss' }

export function useDecideDocAction(adminFetch: AdminFetch) {
  return useAdminMutation<DoctorChatAction, Decision>({
    adminFetch,
    request: async ({ chatId, actionId, decision }, fetcher) => (await adminJson<{ action: DoctorChatAction }>(
      fetcher, `${path(chatId)}/actions/${encodeURIComponent(actionId)}`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision }) },
    )).action,
    onDone: (action, { chatId }, client) => {
      patchChat(client, chatId, (messages) => messages.map((m) => withAction(m, action)));
      // A pressed note is in the notebook now.
      void client.invalidateQueries({ queryKey: docNotebookKey, exact: true });
      // A fix changes what the next check says.
      void client.invalidateQueries({ queryKey: doctorKeys.all });
    },
  });
}

export const withAction = (m: DoctorChatMessage, action: DoctorChatAction): DoctorChatMessage => (
  m.parts.some((p) => p.type === 'action' && p.action.id === action.id)
    ? { ...m, parts: m.parts.map((p) => (p.type === 'action' && p.action.id === action.id ? { ...p, action } : p)) }
    : m
);

export function patchChat(client: QueryClient, id: string, change: (messages: DoctorChatMessage[]) => DoctorChatMessage[]): void {
  client.setQueryData<ChatRead>(docChatKeys.one(id), (old) => (old ? { ...old, chat: { ...old.chat, messages: change(old.chat.messages) } } : old));
}

// ── The notebook, and the tap on the glass ──
export const docNotebookKey = ['doctor-notebook'] as const;

export function useDocNotebook(adminFetch: AdminFetch) {
  return useAdminQuery<DoctorNote[]>({
    key: docNotebookKey,
    adminFetch,
    request: async (fetcher, signal) => (await adminJson<{ notes: DoctorNote[] }>(fetcher, '/doctor/notebook', undefined, signal)).notes,
  });
}

/** `id` absent adds a note, `text` null deletes one. */
export interface NoteChange { id?: string; text: string | null }

export function useChangeDocNote(adminFetch: AdminFetch) {
  return useAdminMutation<void, NoteChange>({
    adminFetch,
    toastOnError: true,
    request: async ({ id, text }, fetcher) => {
      const at = id ? `/doctor/notebook/${encodeURIComponent(id)}` : '/doctor/notebook';
      await adminJson(fetcher, at, text === null ? { method: 'DELETE' } : {
        method: id ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
    },
    onDone: async (_d, _v, client) => { await client.invalidateQueries({ queryKey: docNotebookKey, exact: true }); },
  });
}

const GLASS_EVERY_MS = 60_000;

/** Is something wrong enough for him to speak up? */
export function useDocGlass(adminFetch: AdminFetch) {
  return useAdminQuery<DoctorGlassNote | null>({
    key: ['doctor-glass'],
    adminFetch,
    refetchInterval: GLASS_EVERY_MS,
    request: async (fetcher, signal) => (await adminJson<{ note: DoctorGlassNote | null }>(fetcher, '/doctor/glass', undefined, signal)).note,
  });
}
