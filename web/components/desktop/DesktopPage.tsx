import Link from 'next/link';
import { cn } from '@/lib/cn';
import { IS_OFFICIAL_HOST } from '@/lib/site';
import DialFooter from '../landing/DialFooter';
import Masthead from '../landing/Masthead';
import StudioDesk from '../landing/StudioDesk';
import l from '../landing/landing.module.css';
import KeyTour from './KeyTour';
import OwnStation from './OwnStation';
import d from './desktop.module.css';

// /desktop: what the desktop app is, in the landing page's language and on its
// three grounds. Four things to look at: the app's real screens on the keys
// that open them, the Studio, starting a station from the app, and the
// download. Facts come from the app's own README (getsubwave/desktop).

const DESKTOP_URL = 'https://github.com/getsubwave/subwave-desktop/releases/latest';

const ROOMS = [
  ['Desk', 'The station mixing each join, drawn the way DJ software would: two decks, the mixer, the lanes and the pads.'],
  ['Library', 'Tracks, albums, artists and genres, with what was liked, what aired and what is new.'],
  ['Mixes', 'Which tracks sit well beside which.'],
  ['Host', 'Say a line on air, fire a segment or run a skill, and pick the moment it lands.'],
  ['On-air queue', 'What plays next, in order, and yours to move.'],
] as const;

const AROUND = [
  ['⌘⇧M', 'A floating mini player.'],
  ['Tray', 'A menu in the tray, for when the window is shut.'],
  ['Ping', 'A notification for each new track while you are elsewhere.'],
  ['Zzz', 'A sleep timer that fades the station out.'],
  ['FLAC', 'MP3, AAC or FLAC, whichever the station serves.'],
  ['Aa', 'The station’s own themes, in light or dark.'],
  ['Lock', 'Private stations ask for their password.'],
  ['1-2-3-4', 'A four-step check of a new station that says in words what is wrong.'],
] as const;

export default function DesktopPage() {
  return (
    <div className={l.page}>
      <a
        href="#desktop-main"
        className="sr-only z-50 bg-bg px-4 py-2 text-[12px] font-bold tracking-[0.18em] text-ink uppercase focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:border focus:border-ink"
      >
        Skip to content
      </a>
      <Masthead />

      <main id="desktop-main">
        <section className={cn(l.sec, l.hot, d.hero)}>
          <p className={d.label}>SUB/WAVE for the desktop</p>
          <h1 className={d.h1}>The receiver on your desk.</h1>
          <div className={d.heroRow}>
            <p className={l.lede}>
              A native app that plays any SUB/WAVE station, opens the operator&rsquo;s Studio, and
              can start a station of your own. Every action in it has a key.
            </p>
            <div className={d.acts}>
              <a href={DESKTOP_URL} target="_blank" rel="noreferrer" className={l.btn}>
                Get the desktop app <span aria-hidden="true">→</span>
              </a>
              <a href="#own" className={l.btnPaper}>
                Start a station <span aria-hidden="true">↓</span>
              </a>
            </div>
          </div>
        </section>

        <section id="tour" className={l.inkOuter}>
          <div className={cn(l.sec, l.inkInner)}>
            <div className={l.stack}>
              <div className={l.split}>
                <h2 className={l.h2}>It has a key for everything. So does this page.</h2>
              </div>
              <KeyTour />
            </div>
          </div>
        </section>

        <section id="studio" className={l.sec}>
          <div className={l.stack}>
            <div className={l.split}>
              <h2 className={l.h2x}>
                Press <kbd className={d.capBig}>6</kbd>. Step into the Studio.
              </h2>
              <p className={cn(l.lede, l.ledeNarrow, l.soft)}>
                The operator&rsquo;s room. Pair this computer with your station, or sign in, and
                the dial gives way to five rooms.
              </p>
            </div>
            <div className={d.studio}>
              <div className={cn(l.inkOuter, d.deskWrap)}>
                <div className={l.inkInner}>
                  <StudioDesk />
                </div>
              </div>
              <ol className={d.rooms}>
                {ROOMS.map(([name, note]) => (
                  <li key={name}>
                    <b>{name}</b>
                    <span>{note}</span>
                  </li>
                ))}
              </ol>
            </div>
            <div className={l.pair}>
              <p className={l.lede}>
                <strong>Your hands are on it when you want them.</strong> A jingle now, a sound
                effect, a line said word for word, a skip, a fade out.
              </p>
              <p className={l.lede}>
                <strong>Auto or Manual.</strong> In Auto the station runs itself. Switch to Manual
                and the queue is yours, until you leave it empty and it goes back to Auto.
              </p>
            </div>
          </div>
        </section>

        <section id="own" className={cn(l.sec, l.hot)}>
          <div className={l.stack}>
            <div className={l.split}>
              <h2 className={l.h2x}>No station yet? Start one from the app.</h2>
              <p className={cn(l.lede, l.ledeNarrow)}>
                {IS_OFFICIAL_HOST
                  ? 'On this computer, or hosted by us. Either way the Studio is signed in as its operator.'
                  : 'The app installs the whole station on this computer and signs the Studio in as its operator.'}
              </p>
            </div>
            <OwnStation hosted={IS_OFFICIAL_HOST} />
            {IS_OFFICIAL_HOST ? (
              <Link href="/cloud" className={l.textLink}>
                What hosting costs: the Cloud Edition →
              </Link>
            ) : null}
          </div>
        </section>

        <section id="around" className={l.inkOuter}>
          <div className={cn(l.sec, l.inkInner)}>
            <div className={l.stack}>
              <h2 className={l.h2}>And around the edges.</h2>
              <ul className={d.around}>
                {AROUND.map(([cap, note]) => (
                  <li key={cap}>
                    <span className={d.chip} aria-hidden="true">
                      {cap}
                    </span>
                    {note}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        <section id="get" className={cn(l.sec, l.hot)}>
          <div className={l.stack}>
            <h2 className={d.h1}>Put it on your desk.</h2>
            <div className={d.acts}>
              <a href={DESKTOP_URL} target="_blank" rel="noreferrer" className={l.btn}>
                Get the desktop app <span aria-hidden="true">→</span>
              </a>
              <Link href="/landing#tune-in" className={l.textLink}>
                Or the phone and watch apps
              </Link>
              <Link href="/setup" className={l.textLink}>
                Or set a station up by hand
              </Link>
            </div>
            <p className={d.small}>
              For macOS, Windows and Linux. Starting a station on this computer needs Docker, on
              macOS or Linux.
            </p>
          </div>
        </section>
      </main>
      <DialFooter />
    </div>
  );
}
