import { Fragment } from 'react';
import Link from 'next/link';
import Masthead from '@/components/landing/Masthead';
import DialFooter from '@/components/landing/DialFooter';
import { KINDS, LANES, REPO_URL, monthName, type Change, type Release, type Roll } from '@/lib/changelog';
import { formatNewsDate, getAllNews } from '@/lib/news';
import RollEnds from './RollEnds';
import RollStage from './RollStage';
import { keyOf } from './score';
import s from './changelog.module.css';

// /changelog, set as a player-piano word roll: paper with a hole for every
// note and the song's words printed beside the holes. Here a hole is one
// change, its column is the part of the station it touched, and the words say
// what changed. One roll a month. The paper is all server-rendered text;
// RollStage adds the keyboard and the playing.

const LANE_NAMES = LANES.map((l) => l.name);
const LONGEST = 8; // opening slots, in 20 px beats

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** Commit subjects quote code in backticks. */
function Words({ text }: { text: string }) {
  const parts = text.split('`');
  if (parts.length < 3 || parts.length % 2 === 0) return text;
  return parts.map((p, i) => (i % 2 ? <code key={i}>{p}</code> : <Fragment key={i}>{p}</Fragment>));
}

function Row({ change }: { change: Change }) {
  const lane = LANE_NAMES[change.lane];
  return (
    <li className={s.row} data-note="change" data-lane={change.lane} data-kind={change.kind}>
      <span className={s.lanes} aria-hidden="true">
        <i className={s.hole} />
      </span>
      <span className={s.words}>
        <Words text={change.text} />{' '}
        {change.href ? (
          <a href={change.href} target="_blank" rel="noreferrer" className={s.ref}>
            {lane} {change.ref}
          </a>
        ) : (
          <span className={s.ref}>{lane}</span>
        )}
      </span>
    </li>
  );
}

function Opening({ release }: { release: Release }) {
  const counts = LANE_NAMES.map((_, lane) => release.changes.filter((c) => c.lane === lane).length);
  const touched = counts.flatMap((n, lane) => (n ? [{ lane, n }] : []));
  const tally = KINDS.flatMap(({ id, label }) => {
    const n = release.changes.filter((c) => c.kind === id).length;
    return n ? [`${n} ${id === 'docs' ? 'in the docs' : label.toLowerCase()}`] : [];
  });
  const dispatches = getAllNews().filter((a) => a.version === `v${release.version}`);
  return (
    <header
      className={s.opening}
      data-note="release"
      data-version={release.version}
      data-lanes={touched.map((t) => t.lane).join(',')}
      data-size={release.changes.length < 8 ? 'small' : undefined}
    >
      <div className={s.lanes} aria-hidden="true">
        {touched.map(({ lane, n }) => (
          <i key={lane} className={s.slot} data-lane={lane} data-beats={Math.min(LONGEST, Math.ceil(Math.sqrt(n) * 1.8))} />
        ))}
      </div>
      <div className={s.title}>
        <h3>
          <a href={`#v${release.version}`}>{release.version}</a>
        </h3>
        <p>
          <time dateTime={release.date}>{formatNewsDate(release.date)}</time>. {tally.join(', ')}.{' '}
          {release.compare ? (
            <a href={release.compare} target="_blank" rel="noreferrer">
              See the diff
            </a>
          ) : null}
        </p>
        {dispatches.map((a) => (
          <p key={a.slug}>
            Read about it: <Link href={`/news/${a.slug}`}>{a.title}</Link>
          </p>
        ))}
      </div>
    </header>
  );
}

function ReleaseSheet({ release }: { release: Release }) {
  return (
    <section id={`v${release.version}`} className={s.release} data-release aria-label={`Version ${release.version}`}>
      <p className={s.rail} aria-hidden="true">
        <b>{release.version}</b>
        {formatNewsDate(release.date, { short: true })}
      </p>
      <div className={s.sheet}>
        <Opening release={release} />
        {KINDS.map(({ id, label }) => {
          const changes = release.changes.filter((c) => c.kind === id);
          return changes.length > 0 ? (
            <div key={id} data-group>
              <h4 className={s.kind}>{label}</h4>
              <ol className={s.rows}>
                {changes.map((c) => (
                  <Row key={c.text} change={c} />
                ))}
              </ol>
            </div>
          ) : null;
        })}
      </div>
    </section>
  );
}

export default function Changelog({ rolls, roll }: { rolls: Roll[]; roll?: Roll }) {
  const total = rolls.reduce((n, r) => n + r.count, 0);
  const releases = rolls.reduce((n, r) => n + r.releases.length, 0);
  const older = roll ? rolls[rolls.indexOf(roll) + 1] : undefined;
  const first = rolls[rolls.length - 1];
  return (
    <div className="min-h-screen bg-bg text-ink">
      <Masthead />
      <main>
        <header className={s.hero}>
          <h1>Changelog</h1>
          {roll && first ? (
            <p>
              {total.toLocaleString('en-US')} changes in {releases} releases since {monthName(first.month)}, punched into
              player-piano rolls. A hole is a change and its column is the part of the station it touched. The
              words are beside it. Read it, or press play and let it perform.
            </p>
          ) : (
            <p>
              The changelog isn&rsquo;t on this station.{' '}
              <a href={`${REPO_URL}/releases`}>Every release is on GitHub</a>.
            </p>
          )}
          {roll ? <RollEnds rolls={rolls} current={roll.month} /> : null}
        </header>

        {roll ? (
          <RollStage key={roll.month} month={roll.month} lanes={LANE_NAMES}>
            <header className={s.leader}>
              <h2>{monthName(roll.month)}</h2>
              <p>
                {plural(roll.releases.length, 'release')}, {plural(roll.count, 'change')}, in the key of {keyOf(roll.month)}.
              </p>
              <ul className={s.legend} aria-hidden="true">
                <li data-kind="new">
                  <i className={s.hole} /> New
                </li>
                <li data-kind="fixed">
                  <i className={s.hole} /> Fixed
                </li>
                <li data-kind="docs">
                  <i className={s.hole} /> Everything else
                </li>
              </ul>
            </header>
            {roll.releases.map((r) => (
              <ReleaseSheet key={r.version} release={r} />
            ))}
            <footer className={s.tail}>
              <p>End of the {monthName(roll.month).split(' ')[0]} roll.</p>
              {older ? (
                <Link href={`/changelog/${older.month}`}>
                  Put on {monthName(older.month)} <span aria-hidden="true">→</span>
                </Link>
              ) : (
                <Link href="/changelog">Back to the newest</Link>
              )}
            </footer>
          </RollStage>
        ) : null}
      </main>
      <DialFooter />
    </div>
  );
}
