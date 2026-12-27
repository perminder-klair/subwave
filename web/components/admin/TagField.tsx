'use client';

// Tag rules come from each caller because show, persona, and skill limits can differ.

import type { ChangeEvent } from 'react';
import { useState } from 'react';
import { cn } from '../../lib/cn';
import { X } from 'lucide-react';
import FoldChips from './FoldChips';

export interface TagFieldProps {
  /** Current tags, already lowercase. */
  value: string[];
  onChange: (next: string[]) => void;
  /** Shape rule for one tag — the caller's own schema constant. */
  pattern: RegExp;
  /** Max tags, and max characters in one tag — the caller's own constants. */
  max: number;
  charMax: number;
  /** Tags already in use elsewhere in this list, offered as one-click adds. */
  suggestions?: string[];
  /** What a tag is being attached to, for the messages ("show", "DJ"). */
  noun: string;
  /** A malformed, uncommitted draft must reach the parent editor's save gate,
   *  or Save submits the old array and drops the draft. */
  onDraftBlockedChange?: (blocked: boolean) => void;
  disabled?: boolean;
  className?: string;
}

export function tagDraftBlocksSave(draft: string, pattern: RegExp): boolean {
  const tag = draft.trim().toLowerCase();
  return tag !== '' && !pattern.test(tag);
}

export function TagField({
  value, onChange, pattern, max, charMax, suggestions, noun,
  onDraftBlockedChange, disabled, className,
}: TagFieldProps) {
  const [draft, setDraft] = useState('');
  // Inline rather than a toast: the offending input is on screen.
  const [err, setErr] = useState<string | null>(null);

  const add = (raw: string) => {
    const tag = raw.trim().toLowerCase();
    if (!tag) { setErr(null); onDraftBlockedChange?.(false); return; }
    if (!pattern.test(tag)) {
      setErr(`“${tag}” isn’t a valid tag. Use lowercase letters, digits and hyphens, up to ${charMax} characters.`);
      onDraftBlockedChange?.(true);
      return;
    }
    // Re-typing an existing tag is a no-op, not an error.
    if (value.includes(tag)) {
      setDraft(''); setErr(null); onDraftBlockedChange?.(false); return;
    }
    if (value.length >= max) {
      setErr(`At most ${max} tags per ${noun}`);
      return;
    }
    onChange([...value, tag]);
    setDraft('');
    setErr(null);
    onDraftBlockedChange?.(false);
  };

  const unused = (suggestions || []).filter(t => !value.includes(t));

  const full = value.length >= max;

  return (
    <div className={cn('grid gap-2', className)}>
      {/* One box: the tags and the place to type the next one. Clicking
          anywhere in it lands in the input. */}
      <label
        className={cn(
          'flex min-h-10 cursor-text flex-wrap items-center gap-1.5 border border-input bg-field px-2 py-1.5 transition-colors hover:border-ink',
          'focus-within:border-ring',
          err && 'border-vermilion',
          disabled && 'cursor-default opacity-60',
        )}
      >
        {value.map(t => (
          <span
            key={t}
            className="inline-flex items-stretch border border-ink bg-ink text-[11px] font-bold tracking-[0.04em] text-bg"
          >
            <span className="flex items-center px-2 py-[3px]"><span className="font-medium opacity-60">#</span>{t}</span>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onChange(value.filter(x => x !== t))}
              title={`Remove tag “${t}”`}
              aria-label={`Remove tag ${t}`}
              className="flex items-center border-l border-bg/25 px-1.5 text-bg/70 transition-colors hover:bg-vermilion hover:text-white disabled:pointer-events-none max-sm:min-h-8 max-sm:px-2.5"
            >
              <X className="size-3" strokeWidth={2.5} aria-hidden />
            </button>
          </span>
        ))}
        {!full && (
          <input
            className="min-w-[9ch] flex-1 bg-transparent py-[3px] text-[12px] text-ink outline-none placeholder:text-muted"
            type="text"
            maxLength={charMax}
            value={draft}
            disabled={disabled}
            onChange={(e: ChangeEvent<HTMLInputElement>) => {
              const next = e.target.value;
              setDraft(next);
              setErr(null);
              onDraftBlockedChange?.(tagDraftBlocksSave(next, pattern));
            }}
            onKeyDown={e => {
              if (e.key === 'Enter' || e.key === ',') {
                // Enter inside an editor form would otherwise submit it.
                e.preventDefault();
                add(draft);
              } else if (e.key === 'Backspace' && !draft && value.length) {
                // Backspace in an empty box takes the last tag back.
                onChange(value.slice(0, -1));
              }
            }}
            // Commit on blur so a typed-but-not-Entered tag survives a Save click.
            onBlur={() => add(draft)}
            placeholder={value.length ? 'add another…' : 'late-night, weekend…'}
            aria-label={`Add ${noun} tag`}
          />
        )}
        <span className={cn('mono-num ml-auto shrink-0 text-[10px]', full ? 'font-bold text-ink' : 'text-muted')}>
          {value.length} / {max}
        </span>
      </label>
      {err && <div role="alert" className="text-[11px] text-vermilion">{err}</div>}
      {unused.length > 0 && !full && (
        <FoldChips
          className="gap-1.5"
          noun="tags"
          lead={<span className="text-[9px] font-bold tracking-[0.18em] text-muted uppercase max-sm:w-full">already in use</span>}
        >
          {unused.map(t => (
            <button
              key={t}
              type="button"
              disabled={disabled}
              onClick={() => add(t)}
              title={`Add tag “${t}”`}
              className="border border-dashed border-ink/40 px-1.5 py-[2px] text-[11px] text-muted transition-colors hover:border-solid hover:border-ink hover:text-ink disabled:pointer-events-none max-sm:min-h-9 max-sm:px-2.5 max-sm:text-[12px]"
            >
              + {t}
            </button>
          ))}
        </FoldChips>
      )}
    </div>
  );
}

export default TagField;
