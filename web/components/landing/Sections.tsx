import Link from 'next/link';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { gaClick } from '@/lib/gaEvents';
import type { ShowcaseStation } from '@/lib/stations';
import { PRESS_RUN_PLATES } from '@/lib/press-run-plates';
import Record from '../art/Record';
import ObservatoryEmbed from '../observatory/ObservatoryEmbed';
import DjDials from './DjDials';
import DoctorDemo from './DoctorDemo';
import PlateDeck, { type DeckPlate } from './PlateDeck';
import PartSwap from './PartSwap';
import PlayerShowcase from './PlayerShowcase';
import RequestLine from './RequestLine';
import StudioDesk from './StudioDesk';
import ThemeCoats from './ThemeCoats';
import styles from './landing.module.css';
import { ANDROID_APK_URL, APP_STORE_URL, GOOGLE_PLAY_URL } from '@/lib/appLinks';

// The landing page's sections, in reading order. Each is one headline, a
// sentence or two, and one thing to look at; the detail lives in the manual.

/** A section on the ink ground. The two wrappers swap --bg and --ink for
 *  everything inside (see .inkOuter in the stylesheet). */
function Ink({
  id,
  rule,
  tall,
  children,
}: {
  id?: string;
  rule?: boolean;
  /** A deeper section, where the page takes a breath (.tall in the stylesheet). */
  tall?: boolean;
  children: ReactNode;
}) {
  return (
    <section id={id} className={styles.inkOuter}>
      <div className={cn(styles.sec, styles.inkInner, rule && styles.inkRule, tall && styles.tall)}>
        {children}
      </div>
    </section>
  );
}

// The player, live, straight under the hero: the frame starts on the hero's
// ground and the paper begins behind it, so the two read as one opening.
export function LivePlayer({ stations }: { stations: ShowcaseStation[] }) {
  return (
    <section id="player" className={cn(styles.sec, styles.playerSec)}>
      <h2 className="sr-only">The player, live</h2>
      <div className={styles.stack}>
        <div className={styles.playerFrame}>
          <PlayerShowcase stations={stations} />
        </div>
        <p className={styles.motto}>
          <span aria-hidden="true">✦</span>
          No skips · No shuffle · Just radio
          <span aria-hidden="true">✦</span>
        </p>
      </div>
    </section>
  );
}

// The eight skins, from the Press Run screenshots (lib/press-run-plates.ts).
const FACES: DeckPlate[] = PRESS_RUN_PLATES.map((p) => ({
  id: p.id,
  label: p.skinName,
  src: p.src,
  alt: p.alt,
  title: `${p.skinName} × ${p.themeName}`,
  note: p.skinDescription,
}));

export function Faces() {
  return (
    <Ink id="faces" tall>
      <div className={styles.stack}>
        <div className={styles.split}>
          <h2 className={styles.h2}>Same station. Pick a face.</h2>
          <p className={cn(styles.lede, styles.ledeNarrow, styles.soft)}>
            Every listener picks a skin and a theme. Point at a face to see it.
          </p>
        </div>
        <PlateDeck plates={FACES} name="Skins" idBase="face" ratio="wide" />
        <ThemeCoats />
      </div>
    </Ink>
  );
}

export function TheDJ() {
  return (
    <section id="dj" className={styles.sec}>
      <div className={styles.stack}>
        <div className={styles.split}>
          <h2 className={styles.h2x}>The DJ never sleeps.</h2>
          <p className={cn(styles.lede, styles.ledeNarrow, styles.soft)}>
            You write the host&rsquo;s character and pick a voice. A language model does the
            talking. Nothing is pre-recorded.
          </p>
        </div>
        <DjDials />
        <ol className={styles.log}>
          <li>
            <b>03:04 Pick</b>reads the hour, pulls a real song.
          </li>
          <li>
            <b>03:07 Link</b>writes the intro, says it over the fade.
          </li>
          <li>
            <b>04:00 Handoff</b>signs off. The 4am host takes over.
          </li>
        </ol>
      </div>
    </section>
  );
}

// The stem dial: the DJ's hands, after its voice. On the accent, so the metal
// of the record is what stands out.
export function SongChanges() {
  return (
    <section id="changes" className={cn(styles.sec, styles.hot)}>
      <PartSwap>
        <h2 className={styles.h2}>It changes songs one part at a time.</h2>
        <p className={styles.lede}>
          A song is drums, bass, vocals and the rest. With stems on, the DJ can pull two songs
          apart and hand them over part by part, so the singers don&rsquo;t compete.
        </p>
      </PartSwap>
    </section>
  );
}

export function Galaxy() {
  return (
    <Ink id="observatory" rule>
      <div className={styles.stack}>
        <div className={styles.split}>
          <h2 className={styles.h2}>See the shape of the music.</h2>
          <p className={cn(styles.lede, styles.ledeNarrow, styles.soft)}>
            Every track the DJ knows, mapped by how it sounds. A sample library below; yours
            draws its own.
          </p>
        </div>
        <div className={styles.mapFrame}>
          <ObservatoryEmbed />
        </div>
      </div>
    </Ink>
  );
}

const MINDS = ['Ollama', 'Anthropic', 'OpenAI', 'Google', 'DeepSeek', 'OpenRouter', 'Ollama'];
const VOICES = ['Piper', 'Kokoro', 'Chatterbox', 'PocketTTS', 'ElevenLabs', 'OpenAI', 'Piper'];

// One line of the departure board. The reel is decoration: a screen reader gets
// the first name and "and more", not seven names in a row.
function BoardLine({ label, names, late }: { label: string; names: string[]; late?: boolean }) {
  return (
    <p className={styles.boardLine}>
      <span>{label}</span>
      <span className="sr-only">{names[0]}, and more</span>
      <span className={styles.slot} aria-hidden="true">
        <span className={cn(styles.slotReel, late && styles.slotLate)}>
          {names.map((n, i) => (
            <span key={i}>{n}</span>
          ))}
        </span>
      </span>
    </p>
  );
}

export function YourStack() {
  return (
    <section id="stack" className={cn(styles.sec, styles.tall)}>
      <div className={styles.stack}>
        <h2 className={styles.h3}>Bring your own brain. Bring your own voice.</h2>
        <div className={styles.board}>
          <BoardLine label="The mind:" names={MINDS} />
          <BoardLine label="The voice:" names={VOICES} late />
        </div>
        <div className={styles.pair}>
          <p className={styles.lede}>
            Any model can run the booth and any voice can read it out. Local by default.
            Switching is one dropdown.
          </p>
          <p className={styles.lede}>
            <strong>Or clone one.</strong> A short clip, and that host speaks in the cloned voice
            from the next line on.
          </p>
        </div>
      </div>
    </section>
  );
}

export function Requests() {
  return (
    <section id="requests" className={cn(styles.sec, styles.hot, styles.poster)}>
      <Record className={styles.posterRecord} />
      <div className={styles.duo}>
        <div className={cn(styles.stack, styles.duoWide)}>
          <h2 className={styles.h2}>Phone the station, like you used to.</h2>
          <p className={styles.lede}>
            Ask in plain words. The DJ finds the closest real track and plays it for everyone.
          </p>
        </div>
        <div className={styles.duoNarrow}>
          <RequestLine />
        </div>
      </div>
    </section>
  );
}

// The console's pages that have a capture in public/screenshots.
const CONSOLE: DeckPlate[] = [
  ['dash', 'Dash', 'The live desk: the song on air, the next one, the booth log, and a button for every segment.'],
  ['shows', 'Shows', 'Each show: its host, its brief and its sound. Empty hours run themselves.'],
  ['personas', 'Personas', 'Each host: a name, a soul, a voice, and how much they talk.'],
  ['skills', 'Skills', 'The segments the DJ can run on air, and the ones you add.'],
  ['library', 'Library', 'Every track the DJ knows, and what it knows about each one.'],
  ['stats', 'Stats', 'The station in numbers.'],
].map(([id, label, note]) => ({
  id: id as string,
  label: label as string,
  src: `/screenshots/admin-${id}.webp`,
  alt: `The SUB/WAVE console, ${label} page`,
  title: `Console · ${label}`,
  note: note as string,
}));

// The desktop app and its Studio; /studio tells the whole story.
export function Studio() {
  return (
    <Ink id="desktop">
      <div className={styles.stack}>
        <div className={styles.split}>
          <h2 className={styles.h2}>Step into the Studio.</h2>
          <p className={cn(styles.lede, styles.ledeNarrow, styles.soft)}>
            The desktop app plays any station. Sign in to yours and it opens the operator&rsquo;s
            room.
          </p>
        </div>
        <div className={styles.playerFrame}>
          <StudioDesk />
        </div>
        <div className={styles.pair}>
          <p className={cn(styles.lede, styles.soft)}>
            <strong>The desk shows every join as the station mixes it.</strong> The library, the
            mixes, the host and the on-air queue are one tab away. Switch to Manual and the queue
            is yours.
          </p>
          <div className={styles.stack}>
            <p className={cn(styles.lede, styles.soft)}>
              For macOS, Windows and Linux. It can also install a station on this computer and
              run it.
            </p>
            <Link href="/download" className={styles.btn} {...gaClick('get_apps_click', 'studio')}>
              Get the desktop app <span aria-hidden="true">→</span>
            </Link>
            <Link href="/studio" className={styles.textLink}>
              The Studio, start to finish →
            </Link>
          </div>
        </div>
      </div>
    </Ink>
  );
}

// The browser console, page by page, in real captures.
export function Console() {
  return (
    <section id="console" className={styles.sec}>
      <div className={styles.stack}>
        <div className={styles.split}>
          <h2 className={styles.h2}>Or run it from any browser.</h2>
          <p className={cn(styles.lede, styles.ledeNarrow, styles.soft)}>
            One console runs the whole station, from the page it is served on. Nothing to
            install.
          </p>
        </div>
        <PlateDeck plates={CONSOLE} name="Console pages" idBase="console" ratio="tall" flip />
      </div>
    </section>
  );
}

const CHAIN = [
  { name: 'Your music', note: 'Navidrome, Jellyfin, Plex, or a folder of files.' },
  { name: 'Controller', note: 'Decides what plays and what gets said.' },
  { name: 'DJ brain', note: 'Picks the tracks, writes the links.' },
  { name: 'Liquidsoap', note: 'Crossfades, ducks the voice, rotates jingles.' },
  { name: 'Icecast', note: 'One stream, the same for every listener.' },
];

export function TheBox() {
  return (
    <Ink id="box" tall>
      <div className={styles.stack}>
        <h2 className={styles.h2}>One box. One stream out.</h2>
        <div className={styles.chain}>
          <span className={styles.signal} aria-hidden="true" />
          <ol className={styles.chainList}>
            {CHAIN.map((c) => (
              <li key={c.name}>
                <b className={styles.h3}>{c.name}</b>
                <span>{c.note}</span>
              </li>
            ))}
          </ol>
        </div>
        <p className={styles.claim}>
          SUB/WAVE doesn&rsquo;t come with music. It plays what&rsquo;s already in your library.
        </p>
      </div>
    </Ink>
  );
}

// The engineer in the box: DJ Doc, checking a sample station.
export function TheDoctor() {
  return (
    <section id="doctor" className={styles.sec}>
      <div className={styles.stack}>
        <div className={styles.split}>
          <h2 className={styles.h2}>And a doctor in the booth.</h2>
          <p className={cn(styles.lede, styles.ledeNarrow, styles.soft)}>
            DJ Doc checks the whole rig, tells you straight what&rsquo;s wrong, and names the one
            thing to fix first. Safe fixes are one click.
          </p>
        </div>
        <DoctorDemo />
      </div>
    </section>
  );
}

// The close: three ways in, and under them the three apps standing in a row,
// cut off by the bottom of the section. The screens are real captures of each
// app (public/screenshots/apps). Pointing at a way in lifts its device; that
// pairing is CSS (:has() on data-way / data-dev in landing.module.css).
export function TuneIn() {
  return (
    <section id="tune-in" className={cn(styles.sec, styles.hot, styles.get)}>
      <div className={styles.stack}>
        <h2 className={styles.h2x}>The station is on air right now.</h2>
        <div className={styles.ways}>
          <div className={styles.way} data-way="desk">
            <h3>On your desk</h3>
            <p>The desktop app, for macOS, Windows and Linux.</p>
            <Link href="/download" className={styles.btn} {...gaClick('get_apps_click', 'closing')}>
              Get the desktop app <span aria-hidden="true">→</span>
            </Link>
          </div>
          <div className={styles.way} data-way="pocket">
            <h3>In your pocket</h3>
            <p>iPhone, iPad and Android, and an Apple Watch app for your wrist.</p>
            <span className={styles.wayLinks}>
              <a href={APP_STORE_URL} target="_blank" rel="noreferrer" className={styles.btnPaper} {...gaClick('store_click', 'ios')}>
                App Store <span aria-hidden="true">↗</span>
              </a>
              <a href={GOOGLE_PLAY_URL} target="_blank" rel="noreferrer" className={styles.btnPaper} {...gaClick('store_click', 'android')}>
                Google Play <span aria-hidden="true">↗</span>
              </a>
              <a href={ANDROID_APK_URL} target="_blank" rel="noreferrer" className={styles.textLink} {...gaClick('store_click', 'apk')}>
                Android APK <span aria-hidden="true">↗</span>
              </a>
            </span>
          </div>
          <div className={styles.way}>
            <h3>In any browser</h3>
            <p>Nothing to install. Or run a station of your own.</p>
            <span className={styles.wayLinks}>
              <Link href="/stations" className={styles.textLink}>
                Browse the stations <span aria-hidden="true">→</span>
              </Link>
              <Link href="/setup" className={styles.textLink} {...gaClick('setup_click', 'closing')}>
                Run your own from the source <span aria-hidden="true">→</span>
              </Link>
            </span>
          </div>
        </div>
      </div>
      <div className={styles.lineup} aria-hidden="true">
        <img
          data-dev="desk"
          className={styles.devDesk}
          src="/screenshots/apps/desktop.webp"
          alt=""
          width={1400}
          height={943}
          loading="lazy"
          decoding="async"
        />
        <span data-dev="pocket" className={styles.devPhone}>
          <img src="/screenshots/apps/phone.webp" alt="" width={640} height={1416} loading="lazy" decoding="async" />
        </span>
        <span data-dev="pocket" className={styles.devWatch}>
          <img src="/screenshots/apps/watch.webp" alt="" width={416} height={496} loading="lazy" decoding="async" />
        </span>
      </div>
    </section>
  );
}
