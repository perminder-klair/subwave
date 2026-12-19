'use client';

import { useState } from 'react';
import d from './studio.module.css';

// "And from your phone": the console in the SUB/WAVE app for iPhone, iPad and
// Android, as a drawn phone whose five tabs can be pressed. The tabs, what each
// holds and the rules beside them are the app's (getsubwave/apps, apps/mobile:
// src/app/console/[station]/(app)/(tabs)/_layout.tsx and src/console/*); keep
// the two in step. The tracks and lines on the screens are written for this
// page.

const TABS = [
  {
    id: 'desk',
    tab: 'Desk',
    name: 'The Desk',
    note: 'Both decks, the join coming up between them, and your hands underneath: a jingle, an effect, a line for the host, and hold to skip.',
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
] as const;

type TabId = (typeof TABS)[number]['id'];

const QUEUE = [
  ['21:46', 'Night Bus Home', 'Lumen Cassette'],
  ['21:50', 'Paper Lanterns', 'The Slow Tide'],
  ['21:54', 'Kerosene Summer', 'Odile Marr'],
  ['22:00', 'Top of the hour', 'Station ID'],
] as const;

const TRACKS = [
  ['Low Tide Radio', 'The Slow Tide', '118'],
  ['Glass Elevator', 'Odile Marr', '122'],
  ['Night Bus Home', 'Lumen Cassette', '96'],
  ['Halogen', 'Fen & Harrow', '124'],
] as const;

function Screen({ id }: { id: TabId }) {
  switch (id) {
    case 'desk':
      return (
        <>
          <div className={d.phDeck} data-live>
            <i>A · on air</i>
            <b>Low Tide Radio</b>
            <span>The Slow Tide</span>
            <em data-at="mid" />
          </div>
          <p className={d.phSeam}>Next join in 1:24 · blend, 8 bars</p>
          <div className={d.phDeck}>
            <i>B · next</i>
            <b>Night Bus Home</b>
            <span>Lumen Cassette</span>
            <em />
          </div>
          <div className={d.phKeys}>
            <span>Jingle</span>
            <span>Effect</span>
            <span>Say</span>
          </div>
          <div className={d.phHold}>Hold to skip</div>
        </>
      );
    case 'queue':
      return (
        <ul className={d.phRows}>
          {QUEUE.map(([time, title, by]) => (
            <li key={time}>
              <i>{time}</i>
              <span>
                <b>{title}</b>
                {by}
              </span>
            </li>
          ))}
        </ul>
      );
    case 'library':
      return (
        <>
          <div className={d.phSearch}>slow tide</div>
          <ul className={d.phRows}>
            {TRACKS.map(([title, by, bpm]) => (
              <li key={title}>
                <span>
                  <b>{title}</b>
                  {by}
                </span>
                <i>{bpm}</i>
              </li>
            ))}
          </ul>
        </>
      );
    case 'host':
      return (
        <>
          <p className={d.phLine}>That one goes out to everyone still up. Stay with us.</p>
          <div className={d.phSay}>Say it</div>
          <div className={d.phCart}>
            <span>Station ID</span>
            <span>Time check</span>
            <span>Weather</span>
            <span>Banter</span>
          </div>
        </>
      );
    case 'cart':
      return (
        <div className={d.phCart}>
          <span data-on>Sweeper</span>
          <span>Top of hour</span>
          <span>Ident</span>
          <span>Airhorn</span>
          <span>Applause</span>
          <span>Rewind</span>
        </div>
      );
  }
}

export default function PhoneConsole() {
  const [at, setAt] = useState(0);
  const tab = TABS[at] ?? TABS[0];
  return (
    <div className={d.phoneRow}>
      <div className={d.phone}>
        <div className={d.phTop} aria-hidden="true">
          <span>Kitchen FM</span>
          <span className={d.appLive}>
            <span className={d.miniDot} />
            On air
          </span>
        </div>
        <div
          id="phone-screen"
          role="tabpanel"
          aria-labelledby={`phone-tab-${at}`}
          className={d.phBody}
        >
          <Screen id={tab.id} />
        </div>
        <div role="tablist" aria-label="The console’s tabs" className={d.phTabs}>
          {TABS.map((t, i) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={`phone-tab-${i}`}
              aria-selected={i === at}
              aria-controls="phone-screen"
              onClick={() => setAt(i)}
            >
              {t.tab}
            </button>
          ))}
        </div>
      </div>
      <p className={d.tourNote} aria-live="polite">
        <b>{tab.name}</b>
        {tab.note}
      </p>
    </div>
  );
}
