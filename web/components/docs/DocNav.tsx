'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useId, useState } from 'react';

export interface DocNavPage {
  href: string;
  label: string;
}

export interface DocNavProps {
  pages: DocNavPage[];
  eyebrow: string;
  ariaLabel: string;
}

// Sticky sidebar table of contents shared by the /setup and /manual doc
// sections. Everything that differs between the two — the page list, the
// eyebrow heading, and the nav's accessible name — comes in as props.
//
// Below 860px there is no sidebar, and the whole list came before the page. There
// it is one button that opens the list, and globals.css decides which of the two
// shows, so the server's markup is right at either width.
export default function DocNav({ pages, eyebrow, ariaLabel }: DocNavProps) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const listId = useId();

  return (
    <nav className="bs-manual-nav" aria-label={ariaLabel} data-open={open || undefined}>
      <p className="bs-eyebrow">{eyebrow}</p>
      <button
        type="button"
        className="bs-manual-nav-toggle"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((v) => !v)}
      >
        <span>{eyebrow}</span>
        All pages
        <span className="bs-manual-nav-caret" aria-hidden="true">
          ▾
        </span>
      </button>
      <ol id={listId} className="bs-manual-nav-list">
        {pages.map((page, i) => {
          const active = pathname === page.href;
          return (
            <li key={page.href}>
              <Link
                href={page.href}
                className="bs-manual-nav-link"
                data-active={active || undefined}
                aria-current={active ? 'page' : undefined}
                onClick={() => setOpen(false)}
              >
                <span className="bs-manual-nav-num">{String(i + 1).padStart(2, '0')}</span>
                {page.label}
              </Link>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
