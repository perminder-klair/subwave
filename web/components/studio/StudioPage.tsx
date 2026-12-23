import Link from 'next/link';
import { cn } from '@/lib/cn';
import { IS_OFFICIAL_HOST } from '@/lib/site';
import DialFooter from '../landing/DialFooter';
import Masthead from '../landing/Masthead';
import StudioDesk from '../landing/StudioDesk';
import l from '../landing/landing.module.css';
import DeskScene from './DeskScene';
import GoPublic from './GoPublic';
import Hands from './Hands';
import KeyTour from './KeyTour';
import ModeSwitch from './ModeSwitch';
import OwnStation from './OwnStation';
import PairDemo from './PairDemo';
import PhoneConsole from './PhoneConsole';
import d from './studio.module.css';

// /studio: the desktop app's Studio, told as one evening at a station, in the
// landing page's language and on its three grounds. Seven chapters, each one
// idea and one thing to press: the station already on air, pairing a computer,
// switching to Manual, what you can send to air, sharing the desk, starting a
// station from the app, and putting it on the internet. The phone app's
// console sits after the shared desk, as one more way to hold it. The app as a player
// (the key tour) closes the page.
//
// Every claim here is something the app or the station does today. They come
// from the app's README and app/DESIGN.md (getsubwave/apps, apps/desktop) and from the
// station's docs/internals; the walk-throughs carry their own sources. What is
// not built is left out: Assist mode, a named tunnel or your own domain on the
// public address, and any display of who else is at the desk.

const ROOMS = [
  ['Desk', 'Both decks, the join between them and the lanes, drawn the way DJ software would, with your own controls underneath.'],
  ['Library', 'Tracks, albums, artists and genres. Search by name or by sound, hear a track privately, then queue it on air.'],
  ['Mixes', 'Which tracks sit well beside which, ranked by tempo and key.'],
  ['Host', 'Say a line, fire a segment or run a skill, and pick the moment it lands.'],
  ['On-air queue', 'What plays next and when, and yours to move.'],
] as const;

const CREW = [
  ['Studio Mac', 'read · air · shows · stream · mic', 'Runs the place.'],
  ['Kitchen laptop', 'read · air', 'Queues and talks. Can’t touch the schedule.'],
  ['Sam’s MacBook', 'read · air · mic', 'Saturday’s guest: the queue and a live mic.'],
] as const;

const SHARED = [
  ['Revoke one, keep the rest.', 'Revoking a computer signs it out at once. The others carry on.'],
  ['Two hands, one queue.', 'Every edit names the order it was looking at. If someone moved the queue first, nothing changes and the app offers to try again on the new order.'],
  ['One live mic at a time.', 'While a mic is armed or open, nobody else can open one and the AI host stays quiet.'],
  ['The log names the computer.', 'The station’s booth log notes which computer sent each thing to air. Listeners never see a name.'],
  ['Only the password makes keys.', 'A paired computer can’t pair another. Making and revoking takes the station’s own password.'],
] as const;

// The phone console's rules (getsubwave/apps, apps/mobile: CLAUDE.md, the
// operator console; src/console/onair, src/console/more).
const POCKET = [
  ['Sign in the same two ways.', 'A six-digit pairing code from the station, or the station’s own login.'],
  ['Unlock before the air.', 'Anything that changes what listeners hear asks for Face ID or your passcode first, or unlock once for the length of your set.'],
  ['A booth view for a stand.', 'Prop the phone up in a dark room: what is on air in large type, the time left, and three big keys.'],
  ['The rest of the station.', 'Who is listening, with a QR code to hold up for the room. The booth log, show take-overs, the station’s health and the play history, to export.'],
  ['In the station’s own colours.', 'The console takes the station’s theme, as the desktop app does, and spreads out on an iPad.'],
] as const;

const STUDIO_LICENCE_URL = 'https://licence.getsubwave.com/studio';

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

export default function StudioPage() {
  return (
    <div className={l.page}>
      <a
        href="#studio-main"
        className="sr-only z-50 bg-bg px-4 py-2 text-[12px] font-bold tracking-[0.18em] text-ink uppercase focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:border focus:border-ink"
      >
        Skip to content
      </a>
      <Masthead />

      <main id="studio-main" className={d.story}>
        <section className={cn(l.sec, l.hot, d.hero)}>
          <h1 className={d.h1}>Take the desk.</h1>
          <div className={d.heroRow}>
            <p className={l.lede}>
              A SUB/WAVE station runs itself. The Studio is the room where you step in: pair your
              computer, switch to Manual, and you are the DJ. Walk away and the station takes
              itself back.
            </p>
            <div className={d.acts}>
              <Link href="/download" className={l.btn}>
                Get the desktop app <span aria-hidden="true">→</span>
              </Link>
              <a href="#on-air" className={l.btnPaper}>
                How it works <span aria-hidden="true">↓</span>
              </a>
            </div>
          </div>
          <DeskScene />
        </section>

        <section id="on-air" className={l.sec}>
          <div className={l.stack}>
            <div className={l.split}>
              <h2 className={l.h2x}>It is already on air.</h2>
              <p className={cn(l.lede, l.ledeNarrow, l.soft)}>
                The station is picking tracks, writing its links and talking. Open the Studio and
                the Desk shows every join as it happens. You watch the mix there; the station
                makes the sound.
              </p>
            </div>
            <div className={d.studio}>
              <figure className={d.appWin}>
                <div className={d.appBar} aria-hidden="true">
                  <span className={d.lights}>
                    <i />
                    <i />
                    <i />
                  </span>
                  <span className={d.appTitle}>SUB/WAVE · Studio</span>
                  <span className={d.appLive}>
                    <span className={d.miniDot} />
                    On air
                  </span>
                </div>
                <div className={cn(l.inkOuter, d.deskWrap)}>
                  <div className={l.inkInner}>
                    <StudioDesk />
                  </div>
                </div>
              </figure>
              <ol className={d.rooms}>
                {ROOMS.map(([name, note]) => (
                  <li key={name}>
                    <b>{name}</b>
                    <span>{note}</span>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </section>

        <section id="pair" className={l.inkOuter}>
          <div className={cn(l.sec, l.inkInner)}>
            <div className={l.stack}>
              <div className={l.split}>
                <h2 className={l.h2x}>Pair your computer.</h2>
                <p className={cn(l.lede, l.ledeNarrow, l.soft)}>
                  The station hands out a six-digit code. Type it into the app and that computer
                  holds a key of its own, good for the things you ticked and nothing more. The
                  station&rsquo;s password never leaves the station.
                </p>
              </div>
              <PairDemo />
              <div className={l.pair}>
                <p className={l.lede}>
                  <strong>A code works once and lasts five minutes.</strong> Make another and the
                  first one stops working.
                </p>
                <p className={l.lede}>
                  <strong>The key lives in the system keychain,</strong> on macOS and Windows. The
                  station keeps only a fingerprint of it.
                </p>
              </div>
            </div>
          </div>
        </section>

        <section id="manual" className={cn(l.sec, l.hot)}>
          <div className={l.stack}>
            <div className={l.split}>
              <h2 className={l.h2x}>Switch to Manual. Now it is yours.</h2>
              <p className={cn(l.lede, l.ledeNarrow)}>
                One switch at the end of the Studio&rsquo;s tabs decides who is driving. The
                music keeps playing either way.
              </p>
            </div>
            <ModeSwitch />
            <p className={l.lede}>
              <strong>If you forget to hand it back, it hands itself back.</strong> A station left in
              Manual with nobody at the desk returns to Auto, ten minutes after your last track
              ends or your last press, whichever came later. You can set that from one minute to
              two hours, but you can&rsquo;t turn it off.
            </p>
          </div>
        </section>

        <section id="hands" className={l.sec}>
          <div className={l.stack}>
            <div className={l.split}>
              <h2 className={l.h2x}>Your hands on it.</h2>
              <p className={cn(l.lede, l.ledeNarrow, l.soft)}>
                In either mode. Press a pad to see what it sends to air.
              </p>
            </div>
            <Hands />
            <p className={cn(l.lede, l.soft)}>
              Listeners hear it about twenty-two seconds after you press. That is the
              stream&rsquo;s buffer, and the Desk marks it.
            </p>
          </div>
        </section>

        <section id="crew" className={l.inkOuter}>
          <div className={cn(l.sec, l.inkInner)}>
            <div className={l.stack}>
              <div className={l.split}>
                <h2 className={l.h2x}>More than one DJ.</h2>
                <p className={cn(l.lede, l.ledeNarrow, l.soft)}>
                  Pair a computer for every presenter. Each one is its own key, with its own name
                  and only the things you ticked for it.
                </p>
              </div>
              <div className={d.crewRow}>
                <ul className={d.crew} aria-label="An example of three paired computers">
                  {CREW.map(([name, scopes, note]) => (
                    <li key={name}>
                      <b>{name}</b>
                      <i>{scopes}</i>
                      <span>{note}</span>
                    </li>
                  ))}
                </ul>
                <ul className={d.shared}>
                  {SHARED.map(([head, note]) => (
                    <li key={head}>
                      <b>{head}</b> {note}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </section>

        <section id="phone" className={l.sec}>
          <div className={l.stack}>
            <div className={l.split}>
              <h2 className={l.h2x}>And from your phone.</h2>
              <p className={cn(l.lede, l.ledeNarrow, l.soft)}>
                The SUB/WAVE app for iPhone, iPad and Android has the console too: the same
                desk, for when you are not at one. Press a tab.
              </p>
            </div>
            <PhoneConsole />
            <ul className={d.shared}>
              {POCKET.map(([head, note]) => (
                <li key={head}>
                  <b>{head}</b> {note}
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section id="own" className={cn(l.sec, l.hot)}>
          <div className={l.stack}>
            <div className={l.split}>
              <h2 className={l.h2x}>Start one from the app.</h2>
              <p className={cn(l.lede, l.ledeNarrow)}>
                {IS_OFFICIAL_HOST
                  ? 'On this computer, or hosted by us. Either way the Studio is signed in as its operator.'
                  : 'The app installs the whole station on this computer and signs the Studio in as its operator.'}
              </p>
            </div>
            <OwnStation hosted={IS_OFFICIAL_HOST} />
          </div>
        </section>

        <section id="public" className={l.sec}>
          <div className={l.stack}>
            <div className={l.split}>
              <h2 className={l.h2x}>Then put it on the internet.</h2>
              <p className={cn(l.lede, l.ledeNarrow, l.soft)}>
                A station you start from the app can be heard on your network. One press gives it
                a public address through Cloudflare, with no account, domain or router to set up.
              </p>
            </div>
            <GoPublic />
            {IS_OFFICIAL_HOST ? (
              <div className={l.pair}>
                <p className={l.lede}>
                  <strong>For an address that stays,</strong> host the station with us. It lives at
                  your-name.subw.app, and we run the mixer, the stream, the DJ and its voice.
                </p>
                <Link href="/cloud" className={l.textLink}>
                  The Cloud Edition: hosting, and a model and voice on one key →
                </Link>
              </div>
            ) : (
              <p className={cn(l.lede, l.soft)}>
                For an address that stays, give the station a domain of its own.{' '}
                <Link href="/setup" className={l.textLink}>
                  The setup guide covers it →
                </Link>
              </p>
            )}
          </div>
        </section>

        <section id="tour" className={l.inkOuter}>
          <div className={cn(l.sec, l.inkInner)}>
            <div className={l.stack}>
              <div className={l.split}>
                <h2 className={l.h2}>It is a player too, with a key for everything.</h2>
                <p className={cn(l.lede, l.ledeNarrow, l.soft)}>
                  The Studio is on the 6 key. The keys below work on this page too.
                </p>
              </div>
              <KeyTour />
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
              <Link href="/download" className={l.btn}>
                Get the desktop app <span aria-hidden="true">→</span>
              </Link>
              <Link href="/landing#tune-in" className={l.textLink}>
                Or the phone and watch apps
              </Link>
              <Link href="/setup" className={l.textLink}>
                Or set a station up by hand
              </Link>
            </div>
            <p className={l.lede}>
              <strong>Listening is free.</strong> On a computer the Studio runs free for 7 days
              from your first sign-in or pairing, then takes a one-time licence, with a year of
              updates.{' '}
              <a href={STUDIO_LICENCE_URL} target="_blank" rel="noreferrer" className={l.textLink}>
                The Studio licence ↗
              </a>
            </p>
            <p className={d.small}>
              For macOS, Windows and Linux, checked most on macOS. Pairing, the station mode, the
              live mic and the public address need station 1.36 or newer. Starting a station on
              this computer works on macOS, and on Linux with Docker.
            </p>
          </div>
        </section>
      </main>
      <DialFooter />
    </div>
  );
}
