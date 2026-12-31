import Link from 'next/link';
import { cn } from '@/lib/cn';
import { formatNewsDate, getAllNews, getNewsOpening, type NewsMeta } from '@/lib/news';
import { pageMeta } from '@/lib/seo';
import s from '@/components/news/frontpage.module.css';

export const metadata = pageMeta({
  title: 'SUB/WAVE — Dispatches',
  description:
    'News and updates from the SUB/WAVE desk — new features, fixes, and short how-tos for running your own AI radio station.',
  path: '/news',
});

// /news as a newspaper's front page (components/news/frontpage.module.css).
// The newest dispatch is the lead, with its opening set in columns; the next
// four run down the rail, six more fill the second front, and everything older
// is the back pages, indexed by month. The numbers on the nameplate are real:
// the issue number is how many dispatches there are, and the edition date is
// the newest one's, never today's, so the page reads the same until there is
// news.

// Enough of the lead's opening to run about as deep as the rail beside it.
const LEAD_WORDS = 240;
const RAIL = 4;
const SECOND = 6;

function fmt(iso: string, options: Intl.DateTimeFormatOptions): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-US', { ...options, timeZone: 'UTC' });
}
const longDate = (iso: string) => formatNewsDate(iso, { weekday: 'long' });
const shortDate = (iso: string) => formatNewsDate(iso, { short: true });

function Kicker({ a }: { a: NewsMeta }) {
  return (
    <p className={s.kicker}>
      <b>{a.category}</b>
      <time dateTime={a.date}>{shortDate(a.date)}</time>
      {a.version ? <span>{a.version}</span> : null}
      <span>{a.readingMins} min</span>
    </p>
  );
}

/** Older dispatches, newest month first, in the order they already come in. */
function byMonth(list: NewsMeta[]): { key: string; name: string; items: NewsMeta[] }[] {
  const months: { key: string; name: string; items: NewsMeta[] }[] = [];
  for (const a of list) {
    const key = a.date.slice(0, 7);
    const last = months[months.length - 1];
    if (last && last.key === key) last.items.push(a);
    else months.push({ key, name: fmt(a.date, { month: 'long', year: 'numeric' }), items: [a] });
  }
  return months;
}

export default function NewsIndex() {
  const all = getAllNews();
  const lead = all[0];
  const rail = all.slice(1, 1 + RAIL);
  const second = all.slice(1 + RAIL, 1 + RAIL + SECOND);
  const back = all.slice(1 + RAIL + SECOND);
  const first = all[all.length - 1];

  return (
    <article className={s.page}>
      <header>
        <p className={s.ears}>
          <span>Vol. I · No. {all.length}</span>
          {first ? <span>Printing since {fmt(first.date, { month: 'long', year: 'numeric' })}</span> : null}
          <span>Free to every listener</span>
        </p>
        <h1 className={s.nameplate}>
          The SUB<i>/</i>WAVE Dispatch
        </h1>
        <p className={s.motto}>
          News, fixes and short how-tos from the SUB/WAVE desk: what changed, and how to use it. Every
          change is in the <Link href="/changelog">changelog</Link>.
        </p>
        <p className={s.folio}>
          <span>{lead ? longDate(lead.date) : 'No edition yet'}</span>
          <span>
            <b>●</b> Latest edition
          </span>
        </p>
      </header>

      {lead ? (
        <div className={s.front}>
          <section className={s.lead} aria-labelledby="lead-headline">
            <Kicker a={lead} />
            <h2 id="lead-headline" className={s.shout}>
              <Link href={`/news/${lead.slug}`}>{lead.title}</Link>
            </h2>
            <p className={s.deck}>{lead.excerpt}</p>
            <p className={s.byline}>
              By {lead.author || 'The SUB/WAVE desk'} · {longDate(lead.date)}
            </p>
            {/* HTML comes from committed web/content/news/*.md, as on the article page. */}
            <div className={s.copy} dangerouslySetInnerHTML={{ __html: getNewsOpening(lead.slug, LEAD_WORDS) }} />
            <Link href={`/news/${lead.slug}`} className={s.jump}>
              Continued inside →
            </Link>
          </section>

          {rail.length > 0 ? (
            <aside className={s.rail} aria-labelledby="rail-head">
              <h2 id="rail-head" className={s.slug}>
                Also on the front page
              </h2>
              <ol>
                {rail.map((a) => (
                  <li key={a.slug}>
                    <Kicker a={a} />
                    <h3 className={s.quiet}>
                      <Link href={`/news/${a.slug}`}>{a.title}</Link>
                    </h3>
                    <p className={s.sum}>{a.excerpt}</p>
                  </li>
                ))}
              </ol>
            </aside>
          ) : null}
        </div>
      ) : (
        <p className={s.empty}>Nothing on the wire yet. New dispatches land here as the station grows.</p>
      )}

      {second.length > 0 ? (
        <ol className={s.second} aria-label="More recent dispatches">
          {second.map((a, i) => (
            <li key={a.slug}>
              <Kicker a={a} />
              {/* Shouted and quiet headlines alternate, as on a made-up page. */}
              <h3 className={cn(i % 2 === 0 ? s.shout : s.quiet)}>
                <Link href={`/news/${a.slug}`}>{a.title}</Link>
              </h3>
              <p className={s.sum}>{a.excerpt}</p>
            </li>
          ))}
        </ol>
      ) : null}

      {back.length > 0 ? (
        <section className={s.back} aria-labelledby="back-head">
          <div className={s.backHead}>
            <h2 id="back-head" className={s.shout}>
              The back pages
            </h2>
            <p>
              {back.length} earlier {back.length === 1 ? 'dispatch' : 'dispatches'}, newest first.
            </p>
          </div>
          <ol className={s.months}>
            {byMonth(back).map((m) => (
              <li key={m.key} className={s.month}>
                <h3 className={s.monthName}>{m.name}</h3>
                <ol className={s.entries}>
                  {m.items.map((a) => (
                    <li key={a.slug}>
                      <Link href={`/news/${a.slug}`} className={s.entry}>
                        <time dateTime={a.date}>{fmt(a.date, { day: 'numeric' })}</time>
                        <b>{a.title}</b>
                        <span>
                          {a.category}
                          {a.version ? ` · ${a.version}` : ''}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ol>
              </li>
            ))}
          </ol>
        </section>
      ) : null}
    </article>
  );
}
