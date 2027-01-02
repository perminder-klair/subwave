import Link from 'next/link';
import SetupPage from './SetupPage';
import CodeBlock from "@/components/CodeBlock";
import { CloudCallout } from './CloudNote';

// The overview sorts readers by where the station will live, then hands them to
// one page. The app and the terminal get equal boxes: the app can't install on
// Windows, and a server has no screen for it, so neither is the default. What
// the app can install, and where, is DesktopApp.tsx's to say; keep them in step.

const GUIDES = [
  {
    href: '/setup/desktop',
    label: 'Desktop App',
    blurb: 'the app installs the station, on macOS or Linux. No terminal.',
  },
  {
    href: '/setup/quick-start',
    label: 'Quick Start',
    blurb: 'the CLI, prompt by prompt, or one sentence to your AI coding agent.',
  },
  {
    href: '/setup/macos',
    label: 'macOS',
    blurb: 'the app, or the CLI with Docker Desktop or OrbStack.',
  },
  {
    href: '/setup/windows',
    label: 'Windows',
    blurb: 'WSL2 with the CLI, or docker compose from PowerShell. The app plays stations here but can’t install one.',
  },
  {
    href: '/setup/linux',
    label: 'Linux',
    blurb: 'Docker Engine, firewall, SELinux, and coming back after a reboot.',
  },
  {
    href: '/setup/omarchy',
    label: 'Omarchy',
    blurb: 'a plugin for the bar that gets the app, and the app installs the station.',
  },
  {
    href: '/setup/unraid',
    label: 'Unraid',
    blurb: 'the one-click Community App, or the full compose stack.',
  },
  {
    href: '/setup/manual',
    label: 'Manual Install',
    blurb: 'plain docker compose, with no CLI on your host.',
  },
  {
    href: '/setup/development',
    label: 'Development',
    blurb: 'working on SUB/WAVE itself, with hot reload.',
  },
];

export default function SetupOverview() {
  return (
    <SetupPage
      eyebrow="SELF-HOSTED · OPEN SOURCE"
      title="Run your own SUB/WAVE."
      meta="≈ 10 min · app or terminal · needs your music library + an LLM"
      intro="SUB/WAVE points at your music library (Navidrome, Jellyfin or Plex) and a language model. The model is a local Ollama box by default, or any hosted provider you like. Once it's running, the AI DJ broadcasts from your own machine, picks tracks from your own collection, and takes requests from anyone you share the URL with."
      current="/setup"
      heroAside={
        <div className="bs-dj-glyph" aria-hidden="true">
          <div className="bs-dj-vinyl" />
        </div>
      }
    >
      <section className="bs-section">
        <p className="bs-eyebrow">TWO WAYS IN</p>
        <h2>Where will the station live?</h2>
        <p>
          Both routes install the same station, and both finish by asking for your
          music and your model. It is on the air only while its computer is awake, so
          for a station that never stops, choose a machine that stays on.
        </p>
        <div className="bs-routes">
          <div className="bs-faststart">
            <p className="bs-eyebrow">ON THIS COMPUTER</p>
            <h3>The desktop app</h3>
            <p>
              No terminal. Open the app, choose &ldquo;A station of your own&rdquo;, and it
              installs the station, starts it and tunes in.
            </p>
            <p>
              <Link href="/download" className="bs-link">
                <strong>Download the app →</strong>
              </Link>
            </p>
            <p className="text-muted">
              A Mac needs nothing else. Linux needs Docker, and has had less testing.
              On Windows, use the terminal route.{' '}
              <Link href="/setup/desktop" className="bs-link">Step by step →</Link>
            </p>
          </div>
          <div className="bs-faststart">
            <p className="bs-eyebrow">ON A SERVER, A NAS, OR WINDOWS</p>
            <h3>The terminal</h3>
            <p>
              With Docker running, install the CLI and say yes to its prompts. Then
              connect your music and model:
            </p>
            <CodeBlock>{`curl -fsSL https://cli.getsubwave.com | sh`}</CodeBlock>
            <CodeBlock>{`subwave setup`}</CodeBlock>
            <p className="text-muted">
              On Windows, run these inside WSL2.{' '}
              <Link href="/setup/quick-start" className="bs-link">Full walkthrough →</Link>
            </p>
          </div>
        </div>
        <CloudCallout />
      </section>

      <section className="bs-section">
        <p className="bs-eyebrow">WHICHEVER YOU CHOOSE</p>
        <h2>Have your music and a model ready.</h2>
        <p>
          SUB/WAVE connects to a music server and a language model; it doesn't ship
          either.{' '}
          <Link href="/setup/prerequisites" className="bs-link">Prerequisites</Link>{' '}
          lists what to have running and which details to write down. No music server
          yet? The setup wizard has a demo library, so you can hear the station first.
        </p>
      </section>

      <section className="bs-section">
        <p className="bs-eyebrow">THE GUIDES</p>
        <h2>Pick the page for your machine.</h2>
        <p>
          Each one goes from start to finish, and they all end at the same station:
        </p>
        <ul className="bs-list">
          {GUIDES.map((g) => (
            <li key={g.href}>
              <Link href={g.href} className="bs-link">
                <strong>{g.label}</strong>
              </Link>
              {`: ${g.blurb}`}
            </li>
          ))}
        </ul>
      </section>

      <section className="bs-section">
        <p className="bs-eyebrow">ONCE IT'S ON THE AIR</p>
        <h2>The app works with any of them.</h2>
        <p>
          However you installed the station, the desktop app plays it, on macOS, Windows
          or Linux, and its <Link href="/studio" className="bs-link">Studio</Link> runs it.
          Listening is free. The Studio is free for 7 days
          from your first sign-in, then takes a one-time licence.
          The admin pages in your browser come with every station and stay free.
        </p>
        <p>
          Just want to <em>listen</em> to a station, not run one?{' '}
          <Link href="/manual" className="bs-link">The manual</Link> covers tuning
          in and making requests.
        </p>
      </section>
    </SetupPage>
  );
}
