'use client';

import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Search, Ban, Music, LayoutGrid, History, CalendarClock, Disc3, Users, Route, Tags, Gauge, Wrench } from 'lucide-react';
import { cn } from '../../../lib/cn';
import { Seg } from '../ui';

import type { Tab, TidyTab } from './types';

// The Library page's tab strip. Eleven tabs read as a wall when they are eleven
// equal cells, so they are grouped by what the operator came to do: look through
// the music, see what the station plays, or tidy the data. The tidying tools
// share one tab and a switcher inside it (`TidySwitch`): as a group of their own
// they wrapped to a second row and stretched into the biggest cells on the page.
// Each is still its own `Tab`, so `?tab=era` and the counts' links open it. A tab
// can carry a count, and a count that waits on the operator (`alert`) is drawn in
// the accent.
export interface TabCount { n: number; alert?: boolean; label: string }

type StripId = Exclude<Tab, TidyTab> | 'tidy';
interface Item<Id extends string = StripId> { id: Id; name: string; sub: string; icon: ReactNode }

const TIDY: Item<TidyTab>[] = [
  { id: 'suspect-bpm', name: 'BPM Analysis', sub: 'Scan and review tempos', icon: <Gauge size={13} /> },
  { id: 'era', name: 'Era', sub: 'Albums whose year looks wrong', icon: <CalendarClock size={13} /> },
  { id: 'genres', name: 'Genres', sub: 'Merge duplicate genre spellings', icon: <Tags size={13} /> },
  { id: 'blocked', name: 'Blocked', sub: 'The never-play list', icon: <Ban size={13} /> },
];
export const isTidyTab = (t: Tab): t is TidyTab => TIDY.some(i => i.id === t);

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
    caption: 'Upkeep',
    items: [
      { id: 'tidy', name: 'Tidy up', sub: 'Tempos, album years, genre spellings and the never-play list', icon: <Wrench size={16} /> },
    ],
  },
];
const ORDER = GROUPS.flatMap(g => g.items.map(i => i.id));

const short = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

type Counts = Partial<Record<Tab, TabCount>>;

// The Tidy up tab shows only a count that waits on the operator, so it is never
// a sum of unlike things.
const tidyCount = (counts?: Counts) => TIDY.map(i => counts?.[i.id]).find(c => c?.alert && c.n > 0);

function Count({ c }: { c?: TabCount }) {
  if (!c || c.n <= 0) return null;
  return (
    <span className={cn('lib-tab-count mono-num', c.alert && 'lib-tab-count--alert')}>
      {short(c.n)}<span className="sr-only"> {c.label}</span>
    </span>
  );
}

const hint = (sub: string, c?: TabCount) => (c ? `${sub} · ${c.n.toLocaleString('en-GB')} ${c.label}` : sub);

export function Tabs({ tab, setTab, counts }: {
  tab: Tab;
  setTab: (t: Tab) => void;
  counts?: Counts;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const current: StripId = isTidyTab(tab) ? 'tidy' : tab;
  // Tidy up opens on the tool that was last used, so a look at Browse and back
  // does not lose the place.
  const lastTidy = useRef<TidyTab>('suspect-bpm');
  useEffect(() => { if (isTidyTab(tab)) lastTidy.current = tab; }, [tab]);
  const open = (id: StripId) => {
    if (id !== 'tidy') setTab(id);
    else if (current !== 'tidy') setTab(lastTidy.current);
  };
  // Arrow keys walk the tabs across the groups, as one tablist.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    const to = e.key === 'Home' ? ORDER[0] : e.key === 'End' ? ORDER[ORDER.length - 1]
      : step ? ORDER[(ORDER.indexOf(current) + step + ORDER.length) % ORDER.length] : undefined;
    if (!to) return;
    e.preventDefault();
    open(to);
    strip.current?.querySelector<HTMLButtonElement>(`[data-tab="${to}"]`)?.focus();
  };
  return (
    <div ref={strip} className="lib-tabs" role="tablist" aria-label="Library views" onKeyDown={onKeyDown}>
      {GROUPS.map(g => (
        <div key={g.caption} className="lib-tabgroup" role="presentation">
          <span className="lib-tabgroup-cap" aria-hidden>{g.caption}</span>
          <div className="lib-tabgroup-row" role="presentation">
            {g.items.map(it => {
              const c = it.id === 'tidy' ? tidyCount(counts) : counts?.[it.id];
              const on = current === it.id;
              return (
                <button key={it.id} type="button" role="tab" data-tab={it.id}
                  aria-selected={on} tabIndex={on ? 0 : -1}
                  title={hint(it.sub, c)}
                  className={cn('lib-tab', on && 'on')} onClick={() => open(it.id)}>
                  {it.icon}
                  <span className="lib-tab-name">{it.name}</span>
                  <Count c={c} />
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

// The switcher at the top of the Tidy up tab.
export function TidySwitch({ tab, setTab, counts }: {
  tab: TidyTab;
  setTab: (t: Tab) => void;
  counts?: Counts;
}) {
  return (
    <div className="w-fit max-w-full bg-bg max-sm:w-full">
      <Seg
        aria-label="Tidy up tools"
        value={tab}
        onChange={v => setTab(v as TidyTab)}
        fill="grid-cols-2 max-sm:w-full sm:grid-cols-[repeat(4,auto)]"
        options={TIDY.map(it => ({
          id: it.id,
          title: hint(it.sub, counts?.[it.id]),
          label: (
            <span className="inline-flex items-center gap-2 whitespace-nowrap">
              {it.icon}{it.name}<Count c={counts?.[it.id]} />
            </span>
          ),
        }))}
      />
    </div>
  );
}
