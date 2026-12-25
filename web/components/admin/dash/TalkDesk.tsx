'use client';

// Manual voice DJ, as a talk desk: a script sheet under a studio mic, a strip
// that draws the mix the line will make, and the prompts dealt as cue cards.
//
// The strip is drawn from the words themselves (talk-desk.ts): a raw line's
// voice grows a word at a time and the music dips under it, by less for Over
// than for Solo. A styled line isn't written yet, so its place is dashed.
// The lamp says only what this page knows: "sending" lasts until the station
// answers, and the booth log beside it says when the line aired.

import { useRef, useState } from 'react';
import type { ChatStatus } from 'ai';
import { ChevronDown, RefreshCw } from 'lucide-react';
import { useFold } from '../../../lib/adminView';
import { cn } from '../../../lib/cn';
import {
  PromptInput,
  PromptInputBody,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
  type PromptInputMessage,
} from '../../ai-elements/prompt-input';
import { Card, Seg } from '../ui';
import { mixCaption, mixStrip, STRIP_BARS } from './talk-desk';
import { SAY_KINDS, SAY_MODES } from './types';
import styles from './TalkDesk.module.css';

/** The route's own cap (SAY_TEXT_MAX). */
const TEXT_MAX = 500;

export interface SayLine {
  text: string;
  mode: string;
  kind: string;
}

type LampState = 'standby' | 'cued' | 'sending' | 'failed';
const LAMP: Record<LampState, string> = {
  standby: 'Standby',
  cued: 'Cued',
  sending: 'Sending',
  failed: 'Not sent',
};

export function TalkDesk({
  suggestions,
  refreshing,
  onRefresh,
  busy,
  onSend,
}: {
  suggestions: string[];
  refreshing: boolean;
  onRefresh: () => void;
  /** Another Dash action is running, so nothing can be sent. */
  busy: boolean;
  /** True once the station took the line. */
  onSend: (line: SayLine) => Promise<boolean>;
}) {
  const [text, setText] = useState('');
  const [mode, setMode] = useState('raw');
  const [kind, setKind] = useState('dj-speak');
  // ready → submitted → error flash → ready.
  const [status, setStatus] = useState<ChatStatus>('ready');
  const deskRef = useRef<HTMLDivElement>(null);

  const written = mode === 'raw';
  const lamp: LampState = status === 'submitted' ? 'sending'
    : status === 'error' ? 'failed'
      : text.trim() ? 'cued' : 'standby';

  // Guards empty text and double-submits (Enter while a send is in flight).
  const onSubmit = async (message: PromptInputMessage) => {
    const line = message.text.trim();
    if (!line || busy) return;
    setStatus('submitted');
    if (await onSend({ text: line, mode, kind })) {
      setText('');
      setStatus('ready');
    } else {
      // The Dash already said why; the text stays for a retry.
      setStatus('error');
      window.setTimeout(() => setStatus('ready'), 1500);
    }
  };

  const [cuesShut, toggleCues] = useFold('dash-cues', true);

  // A cue is an instruction, so it goes to the DJ to write.
  const pull = (cue: string) => {
    setText(cue);
    setMode('styled');
    deskRef.current?.querySelector('textarea')?.focus();
  };

  return (
    <Card
      title="Manual voice DJ"
      foldKey="dash-voice"
      sub={<span className="max-sm:hidden">speak now</span>}
      right={(
        <span
          role="status"
          data-state={lamp}
          className={cn(styles.lamp, '-my-1 block px-2 py-[3px] text-[9px] font-bold tracking-[0.2em] uppercase')}
        >
          {LAMP[lamp]}
        </span>
      )}
      className="flex flex-col"
      bodyClass="@container flex flex-1 flex-col gap-3.5"
    >
      <div ref={deskRef} className="flex flex-1 flex-col">
        <PromptInput
          onSubmit={onSubmit}
          className="flex flex-1 flex-col [&>[data-slot=input-group]]:flex-1"
        >
          <PromptInputBody>
            <PromptInputTextarea
              aria-label="What the DJ says"
              className={cn(styles.sheet, 'max-h-none min-h-[152px] px-3.5 pt-3 text-[17px] leading-[28px] md:text-[17px]')}
              value={text}
              onChange={e => setText(e.target.value)}
              maxLength={TEXT_MAX}
              placeholder={written
                ? 'Exact words the DJ will speak, verbatim…'
                : 'An instruction or topic. The DJ writes it in persona…'}
            />
          </PromptInputBody>
          <Mic state={lamp} />
          <MixStrip text={text} kind={kind} written={written} />
          <PromptInputFooter className="flex-wrap items-end gap-x-4 gap-y-2.5 border-t border-separator-strong pt-2.5">
            <PromptInputTools className="flex-wrap items-end gap-x-4 gap-y-2">
              <div className="grid gap-1.5">
                <span className="caption">mode</span>
                <Seg aria-label="Voice mode" value={mode} options={SAY_MODES} onChange={setMode} />
              </div>
              <div className="grid gap-1.5">
                <span className="caption">duck</span>
                <Seg aria-label="Voice ducking" value={kind} options={SAY_KINDS} onChange={setKind} />
              </div>
            </PromptInputTools>
            <PromptInputSubmit
              status={status}
              variant="accent"
              size="sm"
              disabled={busy || !text.trim()}
              className="h-[34px] min-w-[180px] flex-1 rounded-none px-3"
            >
              {status === 'ready' ? 'Send to air →' : undefined}
            </PromptInputSubmit>
          </PromptInputFooter>
        </PromptInput>
      </div>

      <div className="grid gap-2">
        <div className="flex items-center justify-between gap-3">
          <span className="caption max-sm:hidden">cue cards</span>
          <button
            type="button"
            aria-expanded={!cuesShut}
            onClick={toggleCues}
            className="caption inline-flex min-h-9 cursor-pointer items-center gap-1.5 sm:hidden"
          >
            cue cards · {suggestions.length}
            <ChevronDown size={14} aria-hidden className={cn('transition-transform', !cuesShut && 'rotate-180')} />
          </button>
          <button
            type="button"
            onClick={onRefresh}
            disabled={refreshing}
            title="New prompts, written by the station LLM for right now"
            className={cn(
              'flex min-h-9 items-center gap-1.5 border border-separator-strong px-2 py-1 text-[9px] font-bold tracking-[0.16em] text-muted uppercase transition-colors hover:bg-[var(--overlay)] hover:text-ink disabled:pointer-events-none disabled:opacity-60 sm:min-h-0',
              cuesShut && 'max-sm:hidden',
            )}
          >
            <RefreshCw className={cn('h-3 w-3', refreshing && 'animate-spin')} aria-hidden />
            {refreshing ? 'dealing…' : 'deal new cards'}
          </button>
        </div>
        <div className={cn('grid grid-cols-2 gap-2.5 @min-[560px]:grid-cols-3', cuesShut && 'max-sm:hidden')}>
          {suggestions.map((cue, i) => (
            <button
              key={cue}
              type="button"
              aria-pressed={text === cue}
              onClick={() => pull(cue)}
              className={cn(styles.card, 'grid content-start gap-1 px-2.5 pt-1.5 pb-2.5 text-left')}
            >
              <span className="mono-num text-[9px] font-bold tracking-[0.16em] text-vermilion uppercase" aria-hidden>
                {text === cue ? 'on the desk' : `cue ${i + 1}`}
              </span>
              <span className="text-[11.5px] leading-snug text-ink">{cue}</span>
            </button>
          ))}
        </div>
      </div>
    </Card>
  );
}

/** What listeners will hear: ink is the music, vermilion the voice. */
function MixStrip({ text, kind, written }: { text: string; kind: string; written: boolean }) {
  const { span, voice, music, speech } = mixStrip(text, kind, written);
  const H = 44;
  const bar = (v: number) => {
    const h = Math.max(1, Math.min(1, v) * H);
    return { y: (H - h) / 2, height: h };
  };
  return (
    <div className="w-full border-t border-separator-strong px-3.5 pt-2.5 pb-2">
      <svg viewBox={`0 0 ${STRIP_BARS} ${H}`} preserveAspectRatio="none" className="block h-11 w-full" aria-hidden="true">
        {voice && (
          <rect
            x={voice.from * STRIP_BARS}
            y={0.5}
            width={(voice.to - voice.from) * STRIP_BARS}
            height={H - 1}
            className={written ? styles.slot : styles.unwritten}
          />
        )}
        {music.map((v, i) => <rect key={i} x={i + 0.2} width={0.6} {...bar(v)} className={styles.music} />)}
        {written && speech.map((v, i) => (
          v > 0 ? <rect key={i} x={i + 0.2} width={0.6} {...bar(v)} className={styles.speech} /> : null
        ))}
      </svg>
      <div className="mt-1.5 flex items-baseline justify-between gap-3 text-[10px] text-muted">
        <span>{mixCaption(text, kind, written)}</span>
        <span className="mono-num whitespace-nowrap">
          {text.length > 0 ? `${text.length}/${TEXT_MAX}` : `${span} s shown`}
        </span>
      </div>
    </div>
  );
}

/** A side-address studio mic on a boom arm. Decoration: the lamp has the words. */
function Mic({ state }: { state: LampState }) {
  return (
    <svg
      viewBox="0 0 120 150"
      data-state={state}
      aria-hidden="true"
      className={cn(styles.mic, 'pointer-events-none absolute top-0 right-0 h-[150px] w-[120px]')}
    >
      <path className={styles.arm} d="M120 14 L84 22 L62 44" />
      <path className={styles.spring} d="M116 21 l-4 -1 l-3 4 l-5 -2 l-3 4 l-5 -2 l-3 4 l-5 -1" />
      <circle className={styles.joint} cx="84" cy="22" r="5" />
      <circle className={styles.joint} cx="62" cy="46" r="4" />
      {/* The cradle, then the capsule: a rounded grille over a banded body. */}
      <path className={styles.arm} d="M62 50 V56 M38 74 V68 Q38 56 50 56 H74 Q86 56 86 68 V74" />
      <rect className={styles.body} x="44" y="62" width="36" height="44" rx="17" />
      <rect className={styles.glow} x="44" y="62" width="36" height="44" rx="17" />
      <path className={styles.mesh} d="M46 74 H78 M44.5 81 H79.5 M44.5 88 H79.5 M46 95 H78 M53 64 V104 M62 62 V106 M71 64 V104" />
      <path className={styles.body} d="M47 106 H77 V126 Q77 136 67 136 H57 Q47 136 47 126 Z" />
      <rect className={styles.badge} x="57" y="115" width="10" height="4" />
      <path className={styles.wave} d="M35 74 Q29 84 35 94" />
      <path className={styles.wave} d="M27 68 Q18 84 27 100" />
    </svg>
  );
}
