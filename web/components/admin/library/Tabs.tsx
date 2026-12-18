'use client';

import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Search, Ban, Music, LayoutGrid, History, CalendarClock, Disc3, Users, Route, Tags, Gauge } from 'lucide-react';
import { cn } from '../../../lib/cn';

import type { Tab } from './types';

// The Library page's tab strip. Ten tabs read as a wall when they are ten equal
// cells, so they are grouped by what the operator came to do: look through the
// music, see what the station plays, or tidy the data. A tab can carry a count,
// and a count that waits on the operator (`alert`) is drawn in the accent.
export interface TabCount { n: number; alert?: boolean; label: string }

interface Item { id: Tab; name: string; sub: string; icon: ReactNode }

const GROUPS: { caption: string; items: Item[] }[] = [
  {
    caption: 'Your music',
    items: [
      { id: 'tracks', name: 'Tracks', sub: 'Newest tracks, and the ones that need tags', icon: <Music size={16} /> },
      { id: 'browse', name: 'Browse', sub: 'The tagged index, by mood, energy, genre and year', icon: <LayoutGrid size={16} /> },
      { id: 'albums', name: 'Albums', sub: 'Whole records', icon: <Disc3 size={16} /> },
      { id: 'artists', name: 'Artists', sub: 'Who is in the library', icon: <Users size={16} /> },
      { id: 'search', name: 'Search', sub: 'Search the music server', icon: <Search size={16} /> },
    ],
  },
  {
    caption: 'On air',
    items: [
      { id: 'mixes', name: 'Mixes', sub: 'What plays well next, by tempo and key', icon: <Route size={16} /> },
      { id: 'history', name: 'History', sub: 'What aired', icon: <History size={16} /> },
    ],
  },
  {
    caption: 'Tidy up',
    items: [
      { id: 'suspect-bpm', name: 'Suspect BPM', sub: 'Review tempo corrections', icon: <Gauge size={16} /> },
      { id: 'era', name: 'Era', sub: 'Albums whose year looks wrong', icon: <CalendarClock size={16} /> },
      { id: 'genres', name: 'Genres', sub: 'Merge duplicate genre spellings', icon: <Tags size={16} /> },
      { id: 'blocked', name: 'Blocked', sub: 'The never-play list', icon: <Ban size={16} /> },
    ],
  },
];
const ORDER = GROUPS.flatMap(g => g.items.map(i => i.id));

const short = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

export function Tabs({ tab, setTab, counts }: {
  tab: Tab;
  setTab: (t: Tab) => void;
  counts?: Partial<Record<Tab, TabCount>>;
}) {
  const strip = useRef<HTMLDivElement>(null);
  // Arrow keys walk the tabs across the groups, as one tablist.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    const to = e.key === 'Home' ? ORDER[0] : e.key === 'End' ? ORDER[ORDER.length - 1]
      : step ? ORDER[(ORDER.indexOf(tab) + step + ORDER.length) % ORDER.length] : undefined;
    if (!to) return;
    e.preventDefault();
    setTab(to);
    strip.current?.querySelector<HTMLButtonElement>(`[data-tab="${to}"]`)?.focus();
  };
  return (
    <div ref={strip} className="lib-tabs" role="tablist" aria-label="Library views" onKeyDown={onKeyDown}>
      {GROUPS.map(g => (
        <div key={g.caption} className="lib-tabgroup" role="presentation">
          <span className="lib-tabgroup-cap" aria-hidden>{g.caption}</span>
          <div className="lib-tabgroup-row" role="presentation">
            {g.items.map(it => {
              const c = counts?.[it.id];
              const on = tab === it.id;
              return (
                <button key={it.id} type="button" role="tab" data-tab={it.id}
                  aria-selected={on} tabIndex={on ? 0 : -1}
                  title={c ? `${it.sub} · ${c.n.toLocaleString('en-GB')} ${c.label}` : it.sub}
                  className={cn('lib-tab', on && 'on')} onClick={() => setTab(it.id)}>
                  {it.icon}
                  <span className="lib-tab-name">{it.name}</span>
                  {c && c.n > 0 && (
                    <span className={cn('lib-tab-count mono-num', c.alert && 'lib-tab-count--alert')}>
                      {short(c.n)}<span className="sr-only"> {c.label}</span>
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
