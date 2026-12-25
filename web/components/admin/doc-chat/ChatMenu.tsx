'use client';

import Link from 'next/link';
import { History, NotebookPen, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { relTime } from '../../../lib/format';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../../ui/dropdown-menu';
import { V3AlertDialog } from '../../ui/alert-dialog';
import { useDocChatState } from './DocChatProvider';

export const HEAD_BTN = 'v3-focus grid size-9 shrink-0 cursor-pointer place-items-center border-0 bg-transparent text-ink hover:text-[var(--accent)]';

/** New conversation, the saved ones, and deleting the open one. */
export function ChatMenu() {
  const { chats, chatId, title, pick, remove } = useDocChatState();
  const [deleting, setDeleting] = useState(false);
  return (
    <>
      <button type="button" className={HEAD_BTN} aria-label="New conversation" title="New conversation" onClick={() => pick(null)}>
        <Plus size={16} aria-hidden />
      </button>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <button type="button" className={HEAD_BTN} aria-label="Saved conversations" title="Saved conversations">
            <History size={15} aria-hidden />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-h-[60vh] w-[19rem] max-w-[calc(100vw-1.5rem)] overflow-y-auto">
          {chats.length === 0 && <p className="px-2 py-1.5 text-[13px] text-muted">No conversations yet.</p>}
          {chats.map((c) => (
            <DropdownMenuItem key={c.id} onSelect={() => pick(c.id)} className="flex items-baseline gap-2">
              <span className={c.id === chatId ? 'min-w-0 flex-1 truncate font-bold' : 'min-w-0 flex-1 truncate'}>{c.title}</span>
              <span className="shrink-0 text-[11px] text-muted">{relTime(c.updatedAt)}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <Link href="/admin/doctor?tab=notebook" className={HEAD_BTN} aria-label="Notebook" title="Notebook">
        <NotebookPen size={15} aria-hidden />
      </Link>
      {chatId && (
        <button type="button" className={HEAD_BTN} aria-label="Delete this conversation" title="Delete this conversation" onClick={() => setDeleting(true)}>
          <Trash2 size={15} aria-hidden />
        </button>
      )}
      <V3AlertDialog
        open={deleting}
        onOpenChange={setDeleting}
        title="Delete this conversation"
        description={`“${title ?? 'This conversation'}” will be gone for good. What it changed on the station stays.`}
        confirmLabel="delete"
        danger
        onConfirm={() => { if (chatId) remove(chatId); }}
      />
    </>
  );
}
