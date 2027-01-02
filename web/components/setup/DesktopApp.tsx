import Link from 'next/link';
import { IS_OFFICIAL_HOST } from '@/lib/site';
import SetupPage from './SetupPage';

// The no-terminal route: the desktop app installs the station itself. What the
// app does here comes from its README (getsubwave/apps, apps/desktop, "A station of
// your own"); keep the two in step. The hosted option is the project's paid
// offering, so it shows only on the project's own site, like /cloud.

export default function DesktopApp() {
  return (
    <SetupPage
      eyebrow="SETUP · DESKTOP APP"
      title="No terminal. The app does it."
      intro="The desktop app can install a whole station on the computer it runs on: it starts the station’s engine, fetches the installer, starts the station and tunes in. It ends at the same station as every other path in this guide."
      current="/setup/desktop"
    >
      <section className="bs-section">
        <p className="bs-eyebrow">WHAT YOU NEED</p>
        <h2>A Mac, a Linux desktop or a Windows PC.</h2>
        <ul className="bs-list">
          <li>
            <strong>On a Mac, nothing else.</strong> The app carries its own engine for the
            station, a small Linux machine it keeps for itself, so there is no Docker to
            install or start.
          </li>
          <li>
            <strong>On Linux, QEMU and KVM.</strong> The app carries the same engine and runs
            it on QEMU, so there is no Docker to install here either. The{' '}
            <code className="bs-code-inline">.deb</code> and{' '}
            <code className="bs-code-inline">.rpm</code> bring QEMU with them; with the AppImage
            or the tarball, install it from your distribution. KVM needs virtualization turned
            on in the computer&rsquo;s firmware. On Omarchy,{' '}
            <Link href="/setup/omarchy" className="bs-link">the bar plugin</Link> installs the
            app and QEMU together.
          </li>
          <li>
            <strong>On Windows, WSL 2.</strong> The app keeps a small WSL machine of its own,
            so there is no Docker Desktop to install. Where Windows has no WSL yet, the first
            start asks for it: say yes as an administrator, restart, and start again.
          </li>
          <li>
            <strong>Your music and a language model.</strong> The app installs the station,
            and the station still needs both.{' '}
            <Link href="/setup/prerequisites" className="bs-link">Prerequisites</Link> lists
            what to have ready.
          </li>
        </ul>
      </section>

      <section className="bs-section">
        <p className="bs-eyebrow">FIVE STEPS</p>
        <h2>From download to on the air.</h2>
        <ol className="bs-list">
          <li>
            <strong>Get the app.</strong>{' '}
            <Link href="/download" className="bs-link">
              Download it for your computer
            </Link>{' '}
            and open it.
          </li>
          <li>
            <strong>Open &ldquo;A station of your own&rdquo;.</strong> Press{' '}
            <kbd className="bs-kbd">⌘</kbd> <kbd className="bs-kbd">⇧</kbd>{' '}
            <kbd className="bs-kbd">S</kbd>, or choose it from the welcome screen or the
            stations list (<kbd className="bs-kbd">⌘</kbd> <kbd className="bs-kbd">K</kbd>).
          </li>
          <li>
            <strong>Choose &ldquo;On this computer&rdquo;.</strong> The app starts the
            station&rsquo;s engine, fetches the station&rsquo;s own installer and verifies it, then installs the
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
          it on a public address. <Link href="/studio" className="bs-link">The Studio page</Link>{' '}
          shows the rest of the app, the Studio included.
        </p>
        <div className="bs-callout">
          <div className="bs-eyebrow">HOW WELL TESTED</div>
          <p>
            This route has been run and checked on macOS. Linux has had less testing, and
            Windows is the newest. If it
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
