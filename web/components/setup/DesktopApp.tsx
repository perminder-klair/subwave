import Link from 'next/link';
import { IS_OFFICIAL_HOST } from '@/lib/site';
import SetupPage from './SetupPage';

// The no-terminal route: the desktop app installs the station itself. What the
// app does here comes from its README (getsubwave/desktop, "A station of your
// own"); keep the two in step. The hosted option is the project's paid
// offering, so it shows only on the project's own site, like /cloud.

const DESKTOP_URL = 'https://github.com/getsubwave/subwave-desktop/releases/latest';

export default function DesktopApp() {
  return (
    <SetupPage
      eyebrow="SETUP · DESKTOP APP"
      title="No terminal. The app does it."
      intro="The desktop app can install a whole station on the computer it runs on: it checks Docker, fetches the installer, starts the station and tunes in. It ends at the same station as every other path in this guide."
      current="/setup/desktop"
    >
      <section className="bs-section">
        <p className="bs-eyebrow">WHAT YOU NEED</p>
        <h2>Docker, and a Mac or a Linux machine.</h2>
        <ul className="bs-list">
          <li>
            <strong>Docker, installed and running.</strong> Docker Desktop or OrbStack on
            macOS, Docker Engine on Linux. The{' '}
            <Link href="/setup/macos" className="bs-link">macOS</Link> and{' '}
            <Link href="/setup/linux" className="bs-link">Linux</Link> pages cover installing
            it and how much memory to give it.
          </li>
          <li>
            <strong>Your music and a language model.</strong> The app installs the station,
            and the station still needs both.{' '}
            <Link href="/setup/prerequisites" className="bs-link">Prerequisites</Link> lists
            what to have ready.
          </li>
          <li>
            <strong>Not Windows, for this route.</strong> The app plays stations on Windows,
            but it starts one only on macOS and Linux. On Windows, follow the{' '}
            <Link href="/setup/windows" className="bs-link">Windows</Link> page.
          </li>
        </ul>
      </section>

      <section className="bs-section">
        <p className="bs-eyebrow">FIVE STEPS</p>
        <h2>From download to on the air.</h2>
        <ol className="bs-list">
          <li>
            <strong>Get the app.</strong>{' '}
            <a href={DESKTOP_URL} target="_blank" rel="noreferrer" className="bs-link">
              Download the latest release ↗
            </a>{' '}
            and open it.
          </li>
          <li>
            <strong>Open &ldquo;A station of your own&rdquo;.</strong> Press{' '}
            <kbd className="bs-kbd">⌘</kbd> <kbd className="bs-kbd">⇧</kbd>{' '}
            <kbd className="bs-kbd">S</kbd>, or choose it from the welcome screen or the
            stations list (<kbd className="bs-kbd">⌘</kbd> <kbd className="bs-kbd">K</kbd>).
          </li>
          <li>
            <strong>Choose &ldquo;On this computer&rdquo;.</strong> The app checks Docker,
            fetches the station&rsquo;s own installer and verifies it, then installs the
            station and starts it. It tells you in words what it is doing.
          </li>
          <li>
            <strong>Finish in the browser.</strong> The app sends you to the station&rsquo;s
            setup page, which asks for your music library, your language model and your DJ.
          </li>
          <li>
            <strong>Listen.</strong> When setup is done the app tunes in, and its Studio is
            signed in as the station&rsquo;s operator.
          </li>
        </ol>
      </section>

      <section className="bs-section">
        <p className="bs-eyebrow">AFTERWARDS</p>
        <h2>Run it from the same sheet.</h2>
        <p>
          The sheet that installed the station also starts it, stops it, updates it and puts
          it on a public address. <Link href="/desktop" className="bs-link">The desktop page</Link>{' '}
          shows the rest of the app, the Studio included.
        </p>
        <div className="bs-callout">
          <div className="bs-eyebrow">HOW WELL TESTED</div>
          <p>
            This route has been run and checked on macOS. Linux has had less testing. If it
            trips on your machine,{' '}
            <Link href="/setup/quick-start" className="bs-link">Quick Start</Link> reaches the
            same station from a terminal.
          </p>
        </div>
      </section>

      {IS_OFFICIAL_HOST ? (
        <section className="bs-section">
          <p className="bs-eyebrow">OR SKIP THE SERVER</p>
          <h2>Have us host it.</h2>
          <p>
            The same sheet has a second choice, &ldquo;Hosted by SUB/WAVE&rdquo;: sign in with
            a code sent to your email, pick a name, pay in your browser, and the app tunes in
            when the station is built. <Link href="/cloud" className="bs-link">The Cloud Edition</Link>{' '}
            has the plans.
          </p>
        </section>
      ) : null}
    </SetupPage>
  );
}
