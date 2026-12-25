'use client';

import { ArrowDown, ArrowUp, Check, LoaderCircle, Square, X } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { Components } from 'streamdown';
import { useStickToBottomContext } from 'use-stick-to-bottom';
import { useStationFeed } from '../../../hooks/useStationFeed';
import { cn } from '../../../lib/cn';
import { DOCTOR_CHAT_TEXT_MAX, type DoctorChatMessage, type DoctorChatPart } from '../../../lib/schemas.generated';
import { Conversation, ConversationContent } from '../../ai-elements/conversation';
import { markdownComponents } from '../../ai-elements/markdown';
import { MessageResponse } from '../../ai-elements/message';
import OnAirBuddy from '../OnAirBuddy';
import { docActing, openersFor } from './acting';
import { ActionCard, DataCard } from './cards';
import { DocGlass } from './DocGlass';
import { useDocChatState } from './DocChatProvider';
import { useStationBuddy } from './useStationBuddy';

// The conversation itself, the same in the side panel and on the doctor page.

// An image in an answer would make the browser fetch whatever address a song
// title or a listener's request talked the model into writing.
const components: Components = { ...markdownComponents, img: () => null };

function Look({ part }: { part: Extract<DoctorChatPart, { type: 'look' }> }) {
  return (
    <p data-doc-look={part.id} className="flex items-center gap-1.5 text-[12px] text-muted">
      {part.state === 'running' && <LoaderCircle size={12} aria-hidden className="animate-spin motion-reduce:animate-none" />}
      {part.state === 'done' && <Check size={12} aria-hidden />}
      {part.state === 'failed' && <X size={12} aria-hidden />}
      {part.label}
      {part.state === 'failed' && <span>(didn’t work)</span>}
    </p>
  );
}

function Answer({ message }: { message: DoctorChatMessage }) {
  const { decide, deciding, running } = useDocChatState();
  const writing = message.status === 'running';
  // What waits for a press goes last, where the conversation is read to.
  const parts = [...message.parts.filter((p) => p.type !== 'action'), ...message.parts.filter((p) => p.type === 'action')];
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <span className="sr-only">DJ Doc</span>
      {parts.map((p, i) => {
        if (p.type === 'text') {
          return (
            <MessageResponse key={i} components={components} isAnimating={writing} className="text-[14px] leading-[1.6] break-words [&_ol]:pl-5 [&_ul]:pl-5">
              {p.text}
            </MessageResponse>
          );
        }
        if (p.type === 'look') return <Look key={p.id} part={p} />;
        if (p.type === 'card') return <DataCard key={i} card={p.card} />;
        return (
          <ActionCard
            key={p.action.id}
            action={p.action}
            busy={deciding === p.action.id}
            disabled={running || deciding !== null}
            onDecide={(choice) => decide(p.action.id, choice)}
          />
        );
      })}
      {message.waiting && <p role="status" className="text-[13px] text-muted">The DJ has the model for a moment. I’ll carry on after.</p>}
      {writing && !message.waiting && message.parts.length === 0 && <p role="status" className="text-[13px] text-muted">Thinking…</p>}
      {message.status === 'stopped' && <p className="text-[12px] text-muted">Stopped.</p>}
      {message.error && <p role="alert" className="border-l-2 border-[var(--accent)] pl-2.5 text-[13px] leading-[1.5]">{message.error}</p>}
    </div>
  );
}

function Asked({ message }: { message: DoctorChatMessage }) {
  return (
    <div className="ml-auto max-w-[88%] border border-[color:var(--separator-strong)] bg-[var(--overlay)] px-3 py-2">
      <span className="sr-only">You</span>
      <p className="text-[14px] leading-[1.5] break-words whitespace-pre-wrap">
        {message.parts.map((p) => (p.type === 'text' ? p.text : '')).join('')}
      </p>
    </div>
  );
}

function BackToEnd() {
  const { isAtBottom, scrollToBottom } = useStickToBottomContext();
  if (isAtBottom) return null;
  return (
    <button
      type="button"
      onClick={() => void scrollToBottom()}
      aria-label="Jump to the latest"
      className="v3-focus absolute right-3 bottom-3 grid size-9 cursor-pointer place-items-center border border-ink bg-[var(--card-bg)] text-ink"
    >
      <ArrowDown size={15} aria-hidden />
    </button>
  );
}

function Composer({ autoFocus }: { autoFocus: boolean }) {
  const { send, stop, running } = useDocChatState();
  const [text, setText] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    // Not on touch: it would throw the keyboard over the conversation.
    if (autoFocus && window.matchMedia('(hover: hover)').matches) box.current?.focus({ preventScroll: true });
  }, [autoFocus]);

  const ask = async () => {
    const question = text.trim();
    if (!question || running) return;
    setText('');
    if (!(await send(question))) setText((now) => now || question);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    void ask();
  };
  const button = 'v3-focus grid size-10 shrink-0 cursor-pointer place-items-center border border-ink bg-[var(--accent)] text-white disabled:cursor-default disabled:opacity-40';
  return (
    <form
      onSubmit={(e) => { e.preventDefault(); void ask(); }}
      className="flex items-end gap-2 border-t border-ink bg-[var(--card-bg)] p-3 pb-[calc(env(safe-area-inset-bottom)_+_0.75rem)]"
    >
      <textarea
        ref={box}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
        rows={1}
        maxLength={DOCTOR_CHAT_TEXT_MAX}
        aria-label="Message DJ Doc"
        placeholder="Ask DJ Doc"
        /* 16px on touch, or iOS zooms the page to it. */
        className="v3-focus field-sizing-content max-h-40 min-h-10 min-w-0 flex-1 resize-none border border-ink bg-[var(--bg)] px-3 py-2 text-[14px] leading-[1.5] text-ink placeholder:text-muted [@media(hover:none)]:text-[16px]"
      />
      {running
        ? <button type="button" onClick={stop} aria-label="Stop" className={button}><Square size={14} fill="currentColor" aria-hidden /></button>
        : <button type="submit" disabled={!text.trim()} aria-label="Send" className={button}><ArrowUp size={17} aria-hidden /></button>}
    </form>
  );
}

export default function DocChat({ page, large, autoFocus = false, className }: {
  page: string | null;
  large?: boolean;
  autoFocus?: boolean;
  className?: string;
}) {
  const { messages, loading, error, send, running, chatId } = useDocChatState();
  const { nowPlaying } = useStationFeed();
  const buddy = useStationBuddy();
  const acting = docActing(messages.at(-1) ?? null, buddy);
  const empty = messages.length === 0 && !loading;
  return (
    <div className={cn('flex min-h-0 flex-1 flex-col', className)}>
      <div className="flex items-center gap-3 border-b border-[color:var(--separator-strong)] px-4 py-2">
        <OnAirBuddy track={nowPlaying} mood={acting.mood} size={large ? 60 : 50} full playful restYaw={18} lookAt={acting.lookAt} />
        <p className="min-w-0 flex-1 text-[13px] leading-[1.45] first-letter:uppercase" aria-live="polite">{acting.doing}</p>
      </div>
      <DocGlass className="border-b" />
      {empty ? (
        <div className="flex min-h-0 flex-1 flex-col justify-end gap-3 overflow-y-auto p-4">
          <p className="text-[14px] leading-[1.6]">
            I can look anything up on this station and explain it. I can queue a track, too. Anything listeners would notice, and any setting, waits on a card for you to press.
          </p>
          <ul className="flex flex-col items-start gap-1.5">
            {openersFor(page).map((q) => (
              <li key={q}>
                <button
                  type="button"
                  disabled={running}
                  onClick={() => void send(q)}
                  className="v3-focus cursor-pointer border border-[color:var(--separator-strong)] bg-transparent px-3 py-2 text-left text-[13px] text-ink hover:border-ink"
                >
                  {q}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <Conversation key={chatId ?? 'new'} className="min-h-0" initial="instant">
          <ConversationContent className="gap-5 p-4">
            {loading && <p className="text-[13px] text-muted">Opening the conversation…</p>}
            {messages.map((m) => (m.role === 'user' ? <Asked key={m.id} message={m} /> : <Answer key={m.id} message={m} />))}
          </ConversationContent>
          <BackToEnd />
        </Conversation>
      )}
      {error && <p role="alert" className="border-t border-[var(--accent)] px-4 py-2 text-[13px]">{error}</p>}
      <Composer autoFocus={autoFocus} />
    </div>
  );
}
