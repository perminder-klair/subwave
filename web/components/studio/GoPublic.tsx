'use client';

import { useState } from 'react';
import { cn } from '@/lib/cn';
import d from './studio.module.css';

// Chapter 7, "Put it on the internet": the Go public control on the app's
// station sheet (getsubwave/apps, apps/desktop/app/src/own/Own.tsx). The app opens a
// temporary Cloudflare address with nothing to set up; the words on each side
// of the switch are the app's. The address shown is an example of the shape
// such an address has, not a real one.

const SAMPLE = 'quiet-harbour-late-signal.trycloudflare.com';

export default function GoPublic() {
  const [open, setOpen] = useState(false);
  return (
    <div className={d.public}>
      <div className={d.publicCard} data-open={open || undefined}>
        <p className={d.plate}>{open ? 'Public address · anyone can tune in' : 'On this computer'}</p>
        <p className={d.publicUrl} aria-live="polite">
          {open ? SAMPLE : 'localhost:7700'}
        </p>
        <p className={d.small}>
          {open
            ? 'Temporary: it changes each time it opens.'
            : 'Only this computer and its network can tune in.'}
        </p>
        <button type="button" className={d.make} aria-pressed={open} onClick={() => setOpen(!open)}>
          {open ? 'Make private' : 'Go public'}
        </button>
      </div>
      <ul className={d.reach} aria-hidden="true">
        {['This computer', 'Your network', 'Anyone, anywhere'].map((who, i) => (
          <li key={who} className={cn(i < 2 || open ? d.reachOn : undefined)}>
            <span />
            {who}
          </li>
        ))}
      </ul>
      <p className={d.demoNote}>A walk-through. The address is an example and nothing is opened from this page.</p>
    </div>
  );
}
