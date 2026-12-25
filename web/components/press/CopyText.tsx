'use client';

import { useEffect, useState } from 'react';
import s from './press.module.css';

// Copies one of the descriptions. The words are on the page and selectable, so
// a browser that refuses the clipboard (plain http) only says so.
export default function CopyText({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'refused'>('idle');

  useEffect(() => {
    if (state === 'idle') return;
    const t = setTimeout(() => setState('idle'), 2500);
    return () => clearTimeout(t);
  }, [state]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState('copied');
    } catch {
      setState('refused');
    }
  };

  return (
    <button type="button" className={s.copy} onClick={copy} aria-label={`Copy: ${label}`}>
      <span aria-live="polite">
        {state === 'copied' ? 'Copied' : state === 'refused' ? 'Select it to copy' : 'Copy'}
      </span>
    </button>
  );
}
