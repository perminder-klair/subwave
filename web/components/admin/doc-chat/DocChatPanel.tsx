'use client';

import Link from 'next/link';
import dynamic from 'next/dynamic';
import { Maximize2, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { cn } from '../../../lib/cn';
import { ChatMenu, HEAD_BTN } from './ChatMenu';
import { DocGlass } from './DocGlass';
import { useDocChatState } from './DocChatProvider';

// DJ Doc beside whatever page is open. He stands in the shell, so changing page
// doesn't close him. The frame is always mounted, because it is named for page
// turns and a named element that unmounts mid-turn drops the turn.

const DocChat = dynamic(() => import('./DocChat'), { ssr: false });

export default function DocChatPanel({ pathname }: { pathname: string | null }) {
  const { open, setOpen } = useDocChatState();
  // The doctor page has the conversation in full.
  const shown = open && !pathname?.startsWith('/admin/doctor');
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!shown) return;
    const node = panel.current;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) setOpen(false);
    };
    node?.addEventListener('keydown', onKey);
    return () => node?.removeEventListener('keydown', onKey);
  }, [setOpen, shown]);
  return (
    <>
    {!open && !pathname?.startsWith('/admin/doctor') && (
      <DocGlass className="fixed top-14 right-3 z-40 w-[19rem] max-w-[calc(100vw_-_1.5rem)] border" />
    )}
    <aside
      ref={panel}
      aria-label="DJ Doc"
      data-doc-panel={shown ? 'open' : 'shut'}
      className={cn('screen-edges fixed inset-y-0 right-0 z-40 w-full flex-col border-l border-ink bg-[var(--bg)] text-ink sm:w-[25rem]', shown ? 'flex' : 'hidden')}
    >
      {shown && (
        <>
          <header className="flex items-center gap-0.5 border-b border-ink bg-[var(--card-bg)] pt-[env(safe-area-inset-top)] pr-1.5 pl-4">
            <h2 className="min-w-0 flex-1 truncate text-[13px] font-bold tracking-[0.1em] uppercase">DJ Doc</h2>
            <ChatMenu />
            <Link href="/admin/doctor?tab=chat" className={HEAD_BTN} aria-label="Open the full page" title="Open the full page">
              <Maximize2 size={14} aria-hidden />
            </Link>
            <button type="button" className={HEAD_BTN} aria-label="Close" title="Close" onClick={() => setOpen(false)}>
              <X size={17} aria-hidden />
            </button>
          </header>
          <DocChat page={pathname} autoFocus />
        </>
      )}
    </aside>
    </>
  );
}
