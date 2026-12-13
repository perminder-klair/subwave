import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getAllNews, getNewsArticle, formatNewsDate } from '@/lib/news';
import JsonLd from '@/components/JsonLd';
import { absoluteUrl, canonicalUrl } from '@/lib/seo';
import s from '@/components/news/article.module.css';

// Per-request like the rest of the news segment. Do NOT add
// generateStaticParams: it wins over the layout's force-dynamic and prerenders
// each article with the build-time (localhost) SITE_URL in its canonical.
export const dynamic = 'force-dynamic';

// How many other dispatches the rail beside the story lists, newest first.
const MORE = 4;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const article = getNewsArticle(slug);
  if (!article) return { title: { absolute: 'SUB/WAVE — Dispatches' } };
  // Dispatches are shared product content — on a non-official install the
  // canonical/og:url point at getsubwave.com (see PageScope in lib/seo.ts).
  const url = canonicalUrl(`/news/${article.slug}`);
  return {
    // `absolute` opts out of the root layout's `%s · SUB/WAVE` template; the
    // brand is already appended here.
    title: { absolute: `${article.title} — SUB/WAVE` },
    description: article.excerpt,
    alternates: { canonical: url },
    openGraph: {
      title: article.title,
      description: article.excerpt,
      type: 'article',
      url,
      siteName: 'SUB/WAVE',
      publishedTime: article.date || undefined,
      modifiedTime: article.date || undefined,
      authors: article.author ? [article.author] : undefined,
    },
    // Restated so X shows the article title/excerpt instead of the sitewide card
    // inherited from the root layout (twitter:* wins over og:* there).
    twitter: {
      card: 'summary_large_image',
      title: article.title,
      description: article.excerpt,
    },
  };
}

export default async function NewsArticlePage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const article = getNewsArticle(slug);
  if (!article) notFound();

  // getAllNews() is newest-first, so the entry before this one is newer and the
  // entry after is older.
  const all = getAllNews();
  const idx = all.findIndex((a) => a.slug === slug);
  const newer = idx > 0 ? all[idx - 1] : null;
  const older = idx >= 0 && idx < all.length - 1 ? all[idx + 1] : null;

  const articleJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'NewsArticle',
    headline: article.title,
    description: article.excerpt,
    datePublished: article.date || undefined,
    dateModified: article.date || undefined,
    author: { '@type': article.author ? 'Person' : 'Organization', name: article.author || 'SUB/WAVE' },
    publisher: {
      '@type': 'Organization',
      name: 'SUB/WAVE',
      logo: { '@type': 'ImageObject', url: absoluteUrl('/icons/512') },
    },
    image: absoluteUrl('/og'),
    // Matches the <link rel="canonical"> above; the icon/og image URLs stay
    // on this host because they are served from it.
    mainEntityOfPage: canonicalUrl(`/news/${article.slug}`),
  };

  // Every dispatch has a number: the first one printed is No. 1.
  const issue = idx >= 0 ? all.length - idx : null;
  const more = all.filter((a) => a.slug !== slug).slice(0, MORE);
  const longDate = formatNewsDate(article.date, { weekday: 'long' });

  return (
    <article className={s.page}>
      <JsonLd data={articleJsonLd} />
      {/* An inside page of the paper whose front is /news: the nameplate is a
          running head, and the story sits between its facts and more of the
          paper (components/news/article.module.css). */}
      <p className={s.run}>
        <Link href="/news">&larr; Front page</Link>
        <Link href="/news" className={s.plate}>
          The SUB<i>/</i>WAVE Dispatch
        </Link>
        <span>{issue ? `No. ${issue} of ${all.length}` : null}</span>
      </p>
      <p className={s.folio}>
        <b>{article.category}</b>
        <time dateTime={article.date}>{longDate}</time>
      </p>

      <header className={s.head}>
        <h1 className={s.headline}>{article.title}</h1>
        <p className={s.deck}>{article.excerpt}</p>
        <p className={s.byline}>
          By {article.author || 'The SUB/WAVE desk'} &middot; {article.readingMins} min read
        </p>
      </header>

      <div className={s.body}>
        <dl className={s.facts}>
          <div>
            <dt>Printed</dt>
            <dd>
              <time dateTime={article.date}>{formatNewsDate(article.date)}</time>
            </dd>
          </div>
          <div>
            <dt>Section</dt>
            <dd>{article.category}</dd>
          </div>
          {article.version ? (
            <div>
              <dt>Version</dt>
              <dd>{article.version}</dd>
            </div>
          ) : null}
          <div>
            <dt>By</dt>
            <dd>{article.author || 'The SUB/WAVE desk'}</dd>
          </div>
          <Link href="/news">&larr; All dispatches</Link>
        </dl>

        {/* HTML comes from committed web/content/news/*.md. Sanitise it if external input is added. */}
        <div className={s.prose} dangerouslySetInnerHTML={{ __html: article.html }} />

        {more.length > 0 ? (
          <aside className={s.rail} aria-labelledby="more-head">
            <h2 id="more-head" className={s.slug}>
              Also in the paper
            </h2>
            <ol>
              {more.map((a) => (
                <li key={a.slug}>
                  <p className={s.kicker}>
                    <b>{a.category}</b>
                    <time dateTime={a.date}>{formatNewsDate(a.date, { short: true })}</time>
                  </p>
                  <h3>
                    <Link href={`/news/${a.slug}`}>{a.title}</Link>
                  </h3>
                  <p>{a.excerpt}</p>
                </li>
              ))}
            </ol>
          </aside>
        ) : null}
      </div>

      <nav className={s.turn} aria-label="Dispatch pagination">
        {newer ? (
          <Link href={`/news/${newer.slug}`}>
            <span>&larr; Newer</span>
            {newer.title}
          </Link>
        ) : (
          <span />
        )}
        {older ? (
          <Link href={`/news/${older.slug}`}>
            <span>Older &rarr;</span>
            {older.title}
          </Link>
        ) : null}
      </nav>
    </article>
  );
}
