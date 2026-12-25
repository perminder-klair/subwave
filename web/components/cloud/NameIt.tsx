'use client';

import { useId, useRef, useState } from 'react';
import { useDynamicStyle } from '@/hooks/useDynamicStyle';
import { toAddress } from './stops';
import c from './cloud.module.css';

// Type a name, see the address. Nothing is looked up or held: the portal
// checks a name when someone signs up, and the note says so.

const SAMPLE = 'night-bus';
const DOMAIN = '.subw.app';

export default function NameIt() {
  const [typed, setTyped] = useState('');
  const id = useId();
  const sign = useRef<HTMLParagraphElement>(null);
  const name = toAddress(typed) || SAMPLE;
  // The sign is sized so the whole address stays on one line.
  useDynamicStyle(sign, { '--len': name.length + DOMAIN.length });

  return (
    <div className={c.name}>
      <label htmlFor={id}>What would you call it?</label>
      <input
        id={id}
        type="text"
        value={typed}
        placeholder="Night Bus"
        maxLength={40}
        autoComplete="off"
        spellCheck={false}
        aria-describedby={`${id}-note`}
        onChange={(e) => setTyped(e.target.value)}
      />
      <div className={c.sign}>
        <p ref={sign} className={c.address} aria-live="polite">
          {name}
          <span>{DOMAIN}</span>
        </p>
      </div>
      <p id={`${id}-note`} className={c.note}>
        Just to see how it looks. Whether a name is free is checked when you sign up.
      </p>
    </div>
  );
}
