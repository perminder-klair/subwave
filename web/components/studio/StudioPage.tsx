import Link from 'next/link';
import { ANDROID_APK_URL, APP_STORE_URL, GOOGLE_PLAY_URL } from '@/lib/appLinks';
import { cn } from '@/lib/cn';
import { gaClick } from '@/lib/gaEvents';
import { IS_OFFICIAL_HOST } from '@/lib/site';
import DialFooter from '../landing/DialFooter';
import Masthead from '../landing/Masthead';
import StudioDesk from '../landing/StudioDesk';
import l from '../landing/landing.module.css';
import DeskScene from './DeskScene';
import GoPublic from './GoPublic';
import Hands from './Hands';
import OwnStation from './OwnStation';
import d from './studio.module.css';

// /studio: the desktop app's Studio, told as one evening at a station, in the
// landing page's language and on its three grounds, no two neighbours alike.
// Five chapters: the station already on air, what you can send to air, sharing
// the desk, starting a station from the app, and putting it on the internet.
// The apps close the page: the desktop one beside its download, then the phone
// one, which is both a player and the Studio.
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

// The phone app's two sides, as real captures of version 1.10 (getsubwave/apps,
// apps/mobile/docs/store/screenshots/1.10.0/source/raw). Its rules are the app's:
// apps/mobile CLAUDE.md, src/console and src/purchases.
const LISTEN = [
  ['live', 'Live', 'The song on air, and what the DJ said about it.'],
  ['lyrics', 'Lyrics', 'Lit up word by word as they are sung.'],
  ['request', 'Requests', 'Ask for a song or a mood, and the DJ answers on air.'],
] as const;

const RUN = [
  ['desk', 'The Desk', 'Both decks and the next join, with your controls underneath.'],
  ['queue', 'On-air queue', 'What plays next and when, and yours to move.'],
  ['cart', 'Cart', 'Jingles for the next track change, effects for right now.'],
] as const;

const STUDIO_LICENCE_URL = 'https://licence.getsubwave.com/studio';

function PhoneSide({
  title,
  note,
  screens,
}: {
  title: string;
  note: string;
  screens: readonly (readonly [shot: string, name: string, note: string])[];
}) {
  return (
    <div className={d.side}>
      <div className={d.sideHead}>
        <h3 className={l.h3}>{title}</h3>
        <p>{note}</p>
      </div>
      <ul className={d.phones}>
        {screens.map(([shot, name, line]) => (
          <li key={shot}>
            <span className={d.phone}>
              <img
                src={`/screenshots/apps/phone-${shot}.webp`}
                alt=""
                width={640}
                height={1391}
                loading="lazy"
                decoding="async"
              />
            </span>
            <span>
              <b>{name}</b>
              {line}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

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
              <Link href="/download" className={l.btn} {...gaClick('get_apps_click', 'studio_page_hero')}>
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

        <section id="hands" className={l.inkOuter}>
          <div className={cn(l.sec, l.inkInner)}>
            <div className={l.stack}>
              <div className={l.split}>
                <h2 className={l.h2x}>Your hands on it.</h2>
                <p className={cn(l.lede, l.ledeNarrow, l.soft)}>
                  Press a pad to see what it sends to air.
                </p>
              </div>
              <Hands />
              <p className={cn(l.lede, l.soft)}>
                Listeners hear it about twenty-two seconds after you press. That is the
                stream&rsquo;s buffer, and the Desk marks it.
              </p>
            </div>
          </div>
        </section>

        <section id="crew" className={l.sec}>
          <div className={l.stack}>
            <div className={l.split}>
              <h2 className={l.h2x}>More than one DJ.</h2>
              <p className={cn(l.lede, l.ledeNarrow, l.soft)}>
                Pair a computer for every presenter with a six-digit code from the station. Each
                one gets its own key, with only the things you ticked for it.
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
                <Link href="/setup" className={l.textLink} {...gaClick('setup_click', 'studio_page_public')}>
                  The setup guide covers it →
                </Link>
              </p>
            )}
          </div>
        </section>

        <section id="get" className={cn(l.sec, l.hot)}>
          <div className={l.stack}>
            <h2 className={cn(d.h1, d.getHead)}>Put it on your desk.</h2>
            <div className={d.getRow}>
              <div className={d.getSay}>
                <Link href="/download" className={cn(l.btn, d.getBtn)} {...gaClick('get_apps_click', 'studio_page_closing')}>
                  Get the desktop app <span aria-hidden="true">→</span>
                </Link>
                <div className={d.getLinks}>
                  <Link href="/setup" className={l.textLink} {...gaClick('setup_click', 'studio_page_closing')}>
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
                  this computer works on macOS, on Linux with QEMU and on Windows with WSL.
                </p>
              </div>
              <img
                className={d.getShot}
                src="/screenshots/desktop/live.webp"
                alt="The SUB/WAVE desktop app playing a station: the cover, the track and what the host just said"
                width={1400}
                height={943}
                loading="lazy"
                decoding="async"
              />
            </div>
          </div>
          <div id="phone" className={cn(l.stack, d.pocket)}>
            <h2 className={cn(d.h1, d.getHead)}>And in your pocket.</h2>
            <div className={d.heroRow}>
              <p className={l.lede}>
                One app for iPhone, iPad and Android, and it is both things: the player, and the
                Studio for a station you run.
              </p>
              <div className={d.acts}>
                <a href={APP_STORE_URL} target="_blank" rel="noreferrer" className={l.btn} {...gaClick('store_click', 'studio_page_ios')}>
                  App Store <span aria-hidden="true">↗</span>
                </a>
                <a href={GOOGLE_PLAY_URL} target="_blank" rel="noreferrer" className={l.btn} {...gaClick('store_click', 'studio_page_android')}>
                  Google Play <span aria-hidden="true">↗</span>
                </a>
                <a href={ANDROID_APK_URL} target="_blank" rel="noreferrer" className={l.textLink} {...gaClick('store_click', 'studio_page_apk')}>
                  Android APK ↗
                </a>
              </div>
            </div>
            <div className={d.sides}>
              <PhoneSide
                title="Listen"
                note="Free, on any SUB/WAVE station. With an iPhone it plays from your Apple Watch and in CarPlay too."
                screens={LISTEN}
              />
              <PhoneSide
                title="Run the station"
                note="Pair it with a six-digit code. Free for 7 days, then a one-time purchase in the app, separate from the desktop licence."
                screens={RUN}
              />
            </div>
          </div>
        </section>
      </main>
      <DialFooter />
    </div>
  );
}
