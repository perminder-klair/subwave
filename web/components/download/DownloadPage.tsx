import Link from 'next/link';
import { cn } from '@/lib/cn';
import {
  DESKTOP_RELEASES_URL,
  type BuildId,
  type DesktopRelease,
  type VisitorOs,
} from '@/lib/desktopDownloads';
import DialFooter from '../landing/DialFooter';
import Masthead from '../landing/Masthead';
import l from '../landing/landing.module.css';
import d from '../studio/studio.module.css';
import DownloadPicker from './DownloadPicker';
import s from './download.module.css';

// /download: the desktop app's files, in the landing page's language. Every
// "get the desktop app" link on the site lands here instead of on GitHub's
// release page. The release is read on the server (lib/desktopRelease.ts);
// when that read fails the page says so and links the releases page, the one
// place it still sends anyone to GitHub for a file.

export default function DownloadPage({
  release,
  os,
  linuxBuild,
}: {
  release: DesktopRelease | null;
  os: VisitorOs;
  linuxBuild: BuildId;
}) {
  // Formatted here, in one fixed locale and zone, so the server's HTML and the
  // browser's first render agree.
  const released = release?.publishedAt
    ? new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
        new Date(release.publishedAt),
      )
    : undefined;

  return (
    <div className={l.page}>
      <a
        href="#download-main"
        className="sr-only z-50 bg-bg px-4 py-2 text-[12px] font-bold tracking-[0.18em] text-ink uppercase focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:border focus:border-ink"
      >
        Skip to content
      </a>
      <Masthead />

      <main id="download-main">
        <section className={cn(l.sec, l.hot, s.hero)}>
          {release ? (
            <DownloadPicker release={release} initialOs={os} linuxBuild={linuxBuild} released={released} />
          ) : (
            <div className={s.down}>
              <h1 className={l.h2x}>Download the desktop app.</h1>
              <p className={l.lede}>
                This page could not read the latest release just now. The files are on the
                app&rsquo;s release page, for macOS, Windows and Linux.
              </p>
              <a href={DESKTOP_RELEASES_URL} target="_blank" rel="noreferrer" className={l.btn}>
                Open the release page <span aria-hidden="true">↗</span>
              </a>
            </div>
          )}
        </section>

        <section className={l.inkOuter}>
          <div className={cn(l.sec, l.inkInner)}>
            <div className={l.stack}>
              <h2 className={l.h2}>Then tune in.</h2>
              <ol className={s.next}>
                <li>
                  <b>Open it.</b>
                  <span>The welcome screen offers a station to tune to, or one of your own.</span>
                </li>
                <li>
                  <b>Pick a station.</b>
                  <span>
                    Choose one from the directory, or paste the address of your own. A private
                    station asks for its password.
                  </span>
                </li>
                <li>
                  <b>Or start one.</b>
                  <span>
                    The app can install a whole station on this computer, with no Docker. On a
                    Mac it brings everything it needs; on Linux it also needs QEMU, and on
                    Windows WSL.
                  </span>
                </li>
              </ol>
              <div className={d.acts}>
                <Link href="/studio" className={l.btn}>
                  See what is in the app <span aria-hidden="true">→</span>
                </Link>
                <Link href="/setup/desktop" className={l.textLink}>
                  Starting a station from the app
                </Link>
                <Link href="/landing#tune-in" className={l.textLink}>
                  The phone and watch apps
                </Link>
              </div>
              <p className={cn(d.small, l.soft)}>
                Listening is free. The Studio runs free for 7 days from your first sign-in,
                then takes a one-time licence with a year of updates. The app is built for
                macOS, Windows and Linux, and keeps itself up to date. It has been run and
                checked most on macOS.
              </p>
            </div>
          </div>
        </section>
      </main>
      <DialFooter />
    </div>
  );
}
