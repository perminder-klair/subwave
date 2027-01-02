import { Suspense, type ReactNode } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import Masthead from '@/components/landing/Masthead';
import DialFooter from '@/components/landing/DialFooter';
import { PosterHero } from '@/components/community/Furniture';
import CopyText from '@/components/press/CopyText';
import s from '@/components/press/press.module.css';
import {
  BLURBS,
  CARDS,
  CLIP,
  FILMS,
  LOGOS,
  PRESS_EMAIL,
  PRESS_ZIP,
  pressFile,
  SHOTS,
  type Film,
} from '@/lib/press';
import { pageMeta } from '@/lib/seo';
import { IS_OFFICIAL_HOST } from '@/lib/site';
import { getAllStations, stationStats } from '@/lib/stations';

// The press kit. It speaks for the project and gives the project's address, so
// like /cloud it exists only on the project's own site and 404s elsewhere.
export const metadata = pageMeta({
  title: 'SUB/WAVE — Press kit',
  description:
    'Descriptions, logos, screenshots, films and a DJ clip for anyone writing about SUB/WAVE, the open-source radio station with an AI DJ.',
  path: '/press',
});

// Per-request, so IS_OFFICIAL_HOST and the canonical read the runtime SITE_URL.
export const dynamic = 'force-dynamic';

function Section({ id, title, intro, children }: { id: string; title: string; intro?: ReactNode; children: ReactNode }) {
  return (
    <section className={s.section} aria-labelledby={id}>
      <div className={s.sectionHead}>
        <h2 id={id}>{title}</h2>
        {intro && <p>{intro}</p>}
      </div>
      {children}
    </section>
  );
}

/** Links to the full-size files. `of` names the thing, for a screen reader. */
function Files({ of, files }: { of: string; files: readonly { label: string; name: string }[] }) {
  return (
    <p className={s.files}>
      {files.map((f) => (
        <a key={f.name} href={pressFile(f.name)} aria-label={`Download ${of}, ${f.label}`}>
          {f.label} <span aria-hidden="true">↓</span>
        </a>
      ))}
    </p>
  );
}

function FilmCard({ film, lead = false }: { film: Film; lead?: boolean }) {
  return (
    <li className={lead ? s.filmLead : s.film}>
      <video controls playsInline preload="none" poster={film.poster} aria-label={`${film.title}. ${film.about}`}>
        <source src={film.preview} type="video/mp4" />
      </video>
      <div className={s.caption}>
        <h3>
          {film.title} <small>{film.seconds} seconds</small>
        </h3>
        <p>{film.about}</p>
        <Files
          of={film.title}
          files={[
            { label: 'Wide', name: `${film.file}-16x9.mp4` },
            ...(film.tall ? [{ label: 'Tall', name: `${film.file}-9x16.mp4` }] : []),
          ]}
        />
      </div>
    </li>
  );
}

// The directory is a live fetch that answers an empty list when it fails, and
// then the row is left out rather than printed as none.
async function StationsFact() {
  const { count, countries } = stationStats(await getAllStations());
  if (count === 0) return null;
  return (
    <div>
      <dt>Stations listed</dt>
      <dd>
        {count} in {countries} {countries === 1 ? 'country' : 'countries'}, on{' '}
        <Link href="/stations">the public map</Link>
      </dd>
    </div>
  );
}

export default function PressPage() {
  if (!IS_OFFICIAL_HOST) notFound();
  const [lead, ...films] = FILMS;

  return (
    <div className="min-h-screen bg-bg text-ink">
      <Masthead />
      <main className="bs-paper">
        <PosterHero
          eyebrow="For writers, reviewers and podcasters"
          title="Press"
          outline="Kit"
          lede="Everything you need to write or talk about SUB/WAVE. Use any of it in your coverage without asking."
        />
        <div className={s.actions}>
          <a href={pressFile(PRESS_ZIP)} className={s.primary}>
            Download the kit <span aria-hidden="true">↓</span>
          </a>
          <a href={`mailto:${PRESS_EMAIL}`} className={s.secondary}>
            {PRESS_EMAIL}
          </a>
          <p>The zip has the logos, cards, screenshots and DJ clip. The films download one by one.</p>
        </div>

        <Section id="words" title="The short version" intro="Three lengths, ready to paste.">
          <dl className={s.blurbs}>
            {BLURBS.map((b) => (
              <div key={b.label}>
                <dt>
                  {b.label}
                  <CopyText text={b.text.join('\n\n')} label={b.label} />
                </dt>
                <dd>
                  {b.text.map((p) => (
                    <p key={p}>{p}</p>
                  ))}
                </dd>
              </div>
            ))}
            <div>
              <dt>The name</dt>
              <dd>
                <p>
                  <strong>SUB/WAVE</strong>, in capitals, with the slash. In web addresses and
                  handles it&rsquo;s <strong>getsubwave</strong>.
                </p>
              </dd>
            </div>
          </dl>
        </Section>

        <section className={s.hear} aria-labelledby="hear">
          <h2 id="hear">Hear the DJ</h2>
          <blockquote>&ldquo;{CLIP.line}&rdquo;</blockquote>
          <audio controls preload="none" src={CLIP.preview} aria-label="The end of one song, the DJ’s line, and the start of the next" />
          <div className={s.hearFoot}>
            <p>{CLIP.credit}</p>
            <Files of="the DJ clip" files={CLIP.files} />
          </div>
        </section>

        <Section
          id="logos"
          title="Logos"
          intro="Please don’t redraw or recolour them, or use them to suggest that SUB/WAVE endorses something."
        >
          <ul className={s.logos}>
            {LOGOS.map((l) => (
              <li key={l.file}>
                <div className={s.swatch} data-ground={l.ground} data-square={l.width === l.height || undefined}>
                  <Image src={`/press-kit/logo/${l.file}.svg`} alt={`SUB/WAVE ${l.name.toLowerCase()}`} width={l.width} height={l.height} unoptimized />
                </div>
                <div className={s.caption}>
                  <h3>{l.name}</h3>
                  <p>{l.use}</p>
                  <Files
                    of={l.name}
                    files={[
                      { label: 'SVG', name: `${l.file}.svg` },
                      { label: 'PNG', name: `${l.file}.png` },
                    ]}
                  />
                </div>
              </li>
            ))}
          </ul>
          <h3 className={s.sub}>Header cards</h3>
          <ul className={s.cards}>
            {CARDS.map((c) => (
              <li key={c.id}>
                <Image src={`/press-kit/cards/${c.id}.webp`} alt={c.alt} width={800} height={420} sizes="(max-width: 720px) 100vw, 33vw" />
                <Files
                  of={`the ${c.name} card`}
                  files={[
                    { label: 'Wide', name: `og-1200x630-${c.id}.png` },
                    { label: 'Square', name: `square-1080x1080-${c.id}.png` },
                  ]}
                />
              </li>
            ))}
          </ul>
        </Section>

        <Section id="screens" title="Screenshots" intro="The links are the full-size PNGs.">
          <ul className={s.shots}>
            {SHOTS.map((shot) => (
              <li key={shot.id} data-tall={shot.height > shot.width || undefined}>
                <Image
                  src={`/press-kit/shots/${shot.id}.webp`}
                  alt={`${shot.name}. ${shot.caption}`}
                  width={shot.width}
                  height={shot.height}
                  sizes="(max-width: 720px) 100vw, 50vw"
                />
                <div className={s.caption}>
                  <h3>{shot.name}</h3>
                  <p>{shot.caption}</p>
                  <Files of={shot.name} files={[{ label: 'PNG', name: `${shot.id}.png` }]} />
                </div>
              </li>
            ))}
          </ul>
        </Section>

        <Section
          id="films"
          title="Films"
          intro="Small versions play here. Downloads are 1080p, wide for articles and, for most, tall for phones. Please keep each soundtrack with its film."
        >
          <ul className={s.films}>
            {lead && <FilmCard film={lead} lead />}
            {films.map((f) => (
              <FilmCard key={f.file} film={f} />
            ))}
          </ul>
        </Section>

        <Section id="facts" title="Facts">
          <dl className={s.facts}>
            <div>
              <dt>Made by</dt>
              <dd>Parminder Klair</dd>
            </div>
            <div>
              <dt>Started</dt>
              <dd>May 2026. Version 1.0 came out on 27 July 2026.</dd>
            </div>
            <div>
              <dt>Price</dt>
              <dd>
                Free to run yourself. <Link href="/cloud">Paid hosting</Link> is optional.
              </dd>
            </div>
            <div>
              <dt>Licence</dt>
              <dd>
                MIT for the station. The code is on{' '}
                <a href="https://github.com/perminder-klair/subwave">GitHub</a>.
              </dd>
            </div>
            <div>
              <dt>Runs on</dt>
              <dd>Linux, macOS, Windows or Unraid, with Docker</dd>
            </div>
            <div>
              <dt>Plays from</dt>
              <dd>Navidrome, Jellyfin, Plex, a music folder or a plugin</dd>
            </div>
            <div>
              <dt>Listen on</dt>
              <dd>
                Any browser, iPhone, iPad, CarPlay, Apple Watch, Android, Android Auto, macOS,
                Windows, Linux, Alexa, and anything that plays an MP3 stream
              </dd>
            </div>
            <Suspense fallback={null}>
              <StationsFact />
            </Suspense>
            <div>
              <dt>Press contact</dt>
              <dd>
                <a href={`mailto:${PRESS_EMAIL}`}>{PRESS_EMAIL}</a>
              </dd>
            </div>
          </dl>
        </Section>
      </main>
      <DialFooter />
    </div>
  );
}
