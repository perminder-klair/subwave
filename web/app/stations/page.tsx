import { Suspense } from 'react';
import Link from 'next/link';
import { LAND } from '@/components/stations/land';
import StationsDirectory from '@/components/stations/StationsDirectory';
import styles from '@/components/stations/stations.module.css';
import { AnimatedLink } from '@/components/ui/animated-link';
import { CatalogGridSkeleton } from '@/components/ui/catalog-skeleton';
import { getAllStations, hostOf, stationStats, type Station } from '@/lib/stations';
import { stationSubmitUrl, reportStationUrl, COMMUNITY_REPO_URL } from '@/lib/repo';
import { pageMeta } from '@/lib/seo';
import { SITE_URL } from '@/lib/site';

export const metadata = pageMeta({
  title: 'SUB/WAVE — Stations',
  description:
    'Tune across SUB/WAVE stations around the world, hear what each one is playing right now, and add your own.',
  path: '/stations',
});

// Render per-request so the canonical/og:url pick up the runtime SITE_URL.
// The directory fetch keeps its own ISR revalidate window (explicit per-fetch
// options win over the force-dynamic no-store default).
export const dynamic = 'force-dynamic';

// Submission opens a GitHub Issue Form in the community catalog repo; a workflow
// turns the issue into a one-file PR. The old new-file editor link forced
// non-collaborators to fork the repo (discussion #296).
const SUBMIT_URL = stationSubmitUrl();
// Report / takedown for a listed station — opens the report-station issue form.
const REPORT_URL = reportStationUrl();
const HELP_URL = `${COMMUNITY_REPO_URL}/blob/main/stations/README.md`;

/** This install's own entry in the directory, when it has one. */
const ownEntry = (all: Station[]) => all.find((s) => hostOf(s.url) === hostOf(SITE_URL));

// The header's Listen button opens this page on every install, and most installs
// are not in the directory, so one that isn't still has a way to its own player.
async function OwnPlayer({ stations }: { stations: Promise<Station[]> }) {
  if (ownEntry(await stations)) return null;
  return (
    <p>
      <Link href="/listen" className="bs-link">
        Listen to this site&rsquo;s own station
      </Link>
    </p>
  );
}

async function Directory({ stations }: { stations: Promise<Station[]> }) {
  const all = await stations;
  if (all.length === 0) {
    return (
      <p className="bs-news-empty">
        The station list didn&rsquo;t load, or it is empty. Try again in a few minutes, or{' '}
        <AnimatedLink href={SUBMIT_URL} className="bs-link">
          add your station
        </AnimatedLink>
        .
      </p>
    );
  }
  const own = ownEntry(all);
  return (
    <StationsDirectory
      stations={all}
      countries={stationStats(all).countries}
      land={LAND}
      // The list is sorted featured first.
      home={(own ?? all[0])?.slug ?? null}
      own={own?.slug ?? null}
      startedAt={await requestTime()}
      submitUrl={SUBMIT_URL}
      helpUrl={HELP_URL}
    />
  );
}

/** The clock of this request. The page is force-dynamic, so it is never baked in. */
async function requestTime(): Promise<number> {
  return Date.now();
}

export default function StationsIndex() {
  // Started, not awaited, so the heading goes out ahead of the catalog. It
  // resolves to an empty list on any catalog failure, so this never rejects.
  const stations = getAllStations();

  return (
    <article>
      <header className={styles.hero}>
        <h1>Stations.</h1>
        <div>
          <p>
            People around the world run SUB/WAVE on their own machines, each with a DJ and a
            record collection of its own. Turn the dial to a city and listen in.
          </p>
          <Suspense fallback={null}>
            <OwnPlayer stations={stations} />
          </Suspense>
        </div>
      </header>

      <Suspense
        fallback={
          <>
            <div className={styles.receiverSkeleton} aria-hidden="true">
              <span className="bs-skeleton" />
            </div>
            <CatalogGridSkeleton />
          </>
        }
      >
        <Directory stations={stations} />
      </Suspense>

      <p className="bs-stations-report">
        Stations are run by their operators, not by SUB/WAVE.{' '}
        <AnimatedLink href={REPORT_URL} className="bs-link">
          Report a station or request a takedown
        </AnimatedLink>
        .
      </p>
    </article>
  );
}
