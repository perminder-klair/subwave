'use client';

import { useState } from 'react';
import { cn } from '@/lib/cn';
import d from './studio.module.css';

// "And from your phone": the console in the SUB/WAVE app for iPhone, iPad and
// Android, as a fan of six drawn phones, one per screen. Pressing a phone
// brings it forward and says what that screen is for. The five tabs, the booth
// view, what each holds and the rules beside them are the app's (getsubwave/apps,
// apps/mobile: src/app/console/[station]/(app)/(tabs)/_layout.tsx and
// src/console/*, BoothConsole.tsx for the booth); keep the two in step. The
// tracks and lines on the screens are written for this page.
//
// Each phone is a button, so everything inside one is a span: the screens are
// pictures of the app, hidden from assistive tech, and the tab's name and the
// note under the fan carry the meaning.

const TABS = [
  {
    id: 'desk',
    tab: 'Desk',
    name: 'The Desk',
    note: 'Both decks, the join coming up between them, and the host’s last line. Your hands sit underneath: a jingle, an effect, a line for the host, and hold to skip.',
  },
  {
    id: 'queue',
    tab: 'Queue',
    name: 'On-air queue',
    note: 'What plays next and when. Send a track to play next, pin one to the top of the hour, or take it out.',
  },
  {
    id: 'library',
    tab: 'Library',
    name: 'Library',
    note: 'Search the station’s whole library, narrow it by genre, and queue a track on air. Or ask for a set and let the station build it.',
  },
  {
    id: 'host',
    tab: 'Host',
    name: 'Host',
    note: 'Write a line and the host says it on air. Or tap a segment or one of the station’s skills, and watch it being written and then aired.',
  },
  {
    id: 'cart',
    tab: 'Cart',
    name: 'Cart',
    note: 'Your jingles and sound effects as pads. A jingle waits for the next track change; an effect plays at once, under the music.',
  },
  {
    id: 'booth',
    tab: 'Booth',
    name: 'Booth view',
    note: 'The Desk for a phone on a stand, at arm’s length in a dark room: what is on air in large type, the time left, what comes next, and three big keys.',
  },
] as const;

type TabId = (typeof TABS)[number]['id'];

const QUEUE = [
  ['21:46', 'Night Bus Home', 'Lumen Cassette'],
  ['21:50', 'Paper Lanterns', 'The Slow Tide'],
  ['21:54', 'Kerosene Summer', 'Odile Marr'],
  ['21:58', 'Halogen', 'Fen & Harrow'],
  ['22:00', 'Top of the hour', 'Station ID'],
  ['22:01', 'Glass Elevator', 'Odile Marr'],
  ['22:05', 'Low Sun', 'Fen & Harrow'],
  ['22:09', 'Paper Boats', 'Lumen Cassette'],
] as const;

const TRACKS = [
  ['Low Tide Radio', 'The Slow Tide', '118'],
  ['Paper Lanterns', 'The Slow Tide', '104'],
  ['Slow Tide Theme', 'The Slow Tide', '92'],
  ['Night Bus Home', 'Lumen Cassette', '96'],
  ['Halogen', 'Fen & Harrow', '124'],
] as const;

// A deck's outline: bar heights, drawn once so the picture never shifts.
const WAVE = [5, 8, 6, 9, 7, 4, 8, 9, 6, 7, 9, 5, 6, 8, 4, 7, 9, 6, 5, 8, 7, 4, 6, 3] as const;

function Wave({ played }: { played: number }) {
  return (
    <span className={d.phWave}>
      {WAVE.map((h, i) => (
        <i key={i} data-h={h} {...(i < played ? { 'data-on': '' } : {})} />
      ))}
    </span>
  );
}

function Screen({ id }: { id: TabId }) {
  switch (id) {
    case 'desk':
      return (
        <>
          <span className={d.phDeck} data-live>
            <i>A · on air · 2:31 left</i>
            <b>Low Tide Radio</b>
            <span>The Slow Tide</span>
            <Wave played={15} />
          </span>
          <span className={d.phSeam}>Next join in 1:24 · blend, 8 bars</span>
          <span className={d.phDeck}>
            <i>B · next</i>
            <b>Night Bus Home</b>
            <span>Lumen Cassette</span>
            <Wave played={0} />
          </span>
          <span className={d.phQuote}>
            <i>The host, 21:39</i>
            Still raining out there. Here is one for the drive home.
          </span>
          <span className={d.phKeys}>
            <span>Jingle</span>
            <span>Effect</span>
            <span>Say</span>
          </span>
          <span className={d.phHold}>Hold to skip</span>
        </>
      );
    case 'queue':
      return (
        <span className={d.phRows}>
          {QUEUE.map(([time, title, by], i) => (
            <span key={time} {...(i === 4 ? { 'data-mark': '' } : {})}>
              <i>{time}</i>
              <span>
                <b>{title}</b>
                {by}
              </span>
            </span>
          ))}
        </span>
      );
    case 'library':
      return (
        <>
          <span className={d.phSearch}>slow tide</span>
          <span className={d.phChips}>
            <span data-on>All</span>
            <span>Dub</span>
            <span>Ambient</span>
            <span>House</span>
          </span>
          <span className={d.phRows}>
            {TRACKS.map(([title, by, bpm]) => (
              <span key={title}>
                <span>
                  <b>{title}</b>
                  {by}
                </span>
                <i>{bpm}</i>
              </span>
            ))}
          </span>
          <span className={d.phSay}>Build a set</span>
        </>
      );
    case 'host':
      return (
        <>
          <span className={d.phLine}>That one goes out to everyone still up. Stay with us.</span>
          <span className={d.phSay}>Say it</span>
          <span className={d.phPads}>
            <span>Station ID</span>
            <span data-on>
              Time check
              <i>is writing it…</i>
            </span>
            <span>Weather</span>
            <span>Banter</span>
          </span>
        </>
      );
    case 'cart':
      return (
        <span className={d.phPads}>
          <span data-on>
            Sweeper
            <i>at the next track</i>
          </span>
          <span>Top of hour</span>
          <span>Ident</span>
          <span>Airhorn</span>
          <span>Applause</span>
          <span>Rewind</span>
        </span>
      );
    case 'booth':
      return (
        <>
          <span className={d.phBoothNow}>
            <i>On air</i>
            <b>Low Tide Radio</b>
            <span>The Slow Tide</span>
          </span>
          <span className={d.phClock}>2:31</span>
          <Wave played={15} />
          <span className={d.phSeam}>Next · Night Bus Home</span>
          <span className={d.phHold}>Hold to skip</span>
          <span className={d.phKeys}>
            <span>Jingle</span>
            <span>Effect</span>
            <span>Say</span>
          </span>
        </>
      );
  }
}

export default function PhoneConsole() {
  const [at, setAt] = useState(0);
  const tab = TABS[at] ?? TABS[0];
  return (
    <div className={d.fanWrap}>
      <div role="tablist" aria-label="The console’s screens" className={d.fan}>
        {TABS.map((t, i) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`phone-tab-${i}`}
            aria-selected={i === at}
            aria-controls="phone-note"
            aria-label={t.name}
            className={cn(d.phone, t.id === 'booth' && d.phoneDark)}
            onClick={() => setAt(i)}
          >
            <span className={d.phIn} aria-hidden="true">
              {t.id === 'booth' ? null : (
                <span className={d.phTop}>
                  <span>Kitchen FM</span>
                  <span className={d.phLive}>On air</span>
                </span>
              )}
              <span className={d.phBody}>
                <Screen id={t.id} />
              </span>
              {t.id === 'booth' ? null : (
                <span className={d.phTabs}>
                  {TABS.slice(0, 5).map((x) => (
                    <span key={x.id} {...(x.id === t.id ? { 'data-on': '' } : {})}>
                      {x.tab}
                    </span>
                  ))}
                </span>
              )}
            </span>
            <span className={d.phName}>{t.tab}</span>
          </button>
        ))}
      </div>
      <div id="phone-note" role="tabpanel" aria-labelledby={`phone-tab-${at}`} className={d.fanNote}>
        <span className={d.fanCount} aria-hidden="true">
          {String(at + 1).padStart(2, '0')}
          <i>/{String(TABS.length).padStart(2, '0')}</i>
        </span>
        <p className={d.tourNote}>
          <b>{tab.name}</b>
          {tab.note}
        </p>
      </div>
    </div>
  );
}
