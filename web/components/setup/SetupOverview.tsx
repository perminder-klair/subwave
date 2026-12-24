import Link from 'next/link';
import SetupPage from './SetupPage';
import CodeBlock from "@/components/CodeBlock";
import { CloudCallout } from './CloudNote';

const PLATFORMS = [
  {
    href: '/setup/macos',
    label: 'macOS',
    blurb: 'Docker Desktop or OrbStack, VM sizing, Apple Silicon.',
  },
  {
    href: '/setup/windows',
    label: 'Windows',
    blurb: 'WSL2 with the full CLI, or docker compose from PowerShell.',
  },
  {
    href: '/setup/linux',
    label: 'Linux',
    blurb: 'Docker Engine, firewall, SELinux, reboot persistence.',
  },
  {
    href: '/setup/unraid',
    label: 'Unraid',
    blurb: 'One-click Community App, or the full compose stack.',
  },
];

const PATHS = [
  {
    href: '/setup/quick-start',
    label: 'Quick Start',
    blurb: 'The standalone CLI. Install once, then init / setup / start.',
  },
  {
    href: '/setup/desktop',
    label: 'Desktop App',
    blurb: 'No terminal: the desktop app installs the station for you, on macOS or Linux.',
  },
  {
    href: '/setup/manual',
    label: 'Manual Install',
    blurb: 'No CLI on your host: plain docker compose, same result.',
  },
  {
    href: '/setup/development',
    label: 'Development',
    blurb: 'Working on SUB/WAVE itself: the three compose files and hot reload.',
  },
];

export default function SetupOverview() {
  return (
    <SetupPage
      eyebrow="SELF-HOSTED · OPEN SOURCE"
      title="Run your own SUB/WAVE."
      meta="≈ 10 min · 4 commands · needs your music library + an LLM"
      intro="SUB/WAVE points at your music library (Navidrome, Jellyfin or Plex) and a language model. The model is a local Ollama box by default, or any hosted provider you like. Once it's running, the AI DJ broadcasts from your homelab, picks tracks from your own collection, and takes requests from anyone you share the URL with."
      current="/setup"
      heroAside={
        <div className="bs-dj-glyph" aria-hidden="true">
          <div className="bs-dj-vinyl" />
        </div>
      }
    >
      <section className="bs-section">
        <div className="bs-faststart">
          <p className="bs-eyebrow">THE FAST PATH</p>
          <p>
            Already have Docker, a music server, and an LLM reachable? One curl, two
            Enters, and the station is on the air. The installer chains
            straight into <code className="bs-code-inline">init</code> and{' '}
            <code className="bs-code-inline">start</code>, then{' '}
            <code className="bs-code-inline">setup</code> finishes the configuration.
          </p>
          <CodeBlock>{`curl -fsSL https://cli.getsubwave.com | sh`}</CodeBlock>
          <CodeBlock>{`subwave setup`}</CodeBlock>
          <p className="text-muted">
            The installer drops the <code className="bs-code-inline">subwave</code>{' '}
            binary, then prompts <em>Run subwave init now?</em> Say yes and it
            walks the install dir (default{' '}
            <code className="bs-code-inline">~/subwave</code>), deployment shape
            (prod / prod-byo), and admin credentials.{' '}
            <code className="bs-code-inline">init</code> ends with{' '}
            <em>Bring the stack up now?</em> Yes again brings up Docker. Then{' '}
            <code className="bs-code-inline">setup</code> prompts for Navidrome
            and your LLM, persists everything, and renders the station jingles.
            On Jellyfin or Plex? Choose it in the browser wizard or Admin → Music
            source instead.{' '}
            <Link href="/setup/quick-start" className="bs-link">
              Full walkthrough →
            </Link>
          </p>
          <p className="text-muted">
            After that,{' '}
            <code className="bs-code-inline">subwave status / logs / doctor / restart / update</code>{' '}
            run the station from any shell. No{' '}
            <code className="bs-code-inline">cd</code> into a project dir, no clone
            needed. Prefer plain <code className="bs-code-inline">docker compose</code>?{' '}
            <Link href="/setup/manual" className="bs-link">Manual Install</Link>{' '}
            covers that path.
          </p>
          <p>
            Rather not use a terminal?{' '}
            <Link href="/setup/desktop" className="bs-link">The desktop app</Link>{' '}
            can install the station for you, on macOS or Linux.
          </p>
        </div>
        <CloudCallout />
      </section>

      <section className="bs-section">
        <p className="bs-eyebrow">WHERE ARE YOU INSTALLING?</p>
        <h2>Follow your platform.</h2>
        <p>
          The install is the same everywhere: Docker, one host port, a wizard.
          What differs is the host: which runtime to install, how much memory the
          VM gets, which architecture the optional heavy images run on, and the
          firewall. Each page is the whole path start to finish, so you only need
          the one:
        </p>
        <ul className="bs-list">
          {PLATFORMS.map((p) => (
            <li key={p.href}>
              <Link href={p.href} className="bs-link">
                <strong>{p.label}</strong>
              </Link>
              {`: ${p.blurb}`}
            </li>
          ))}
        </ul>
      </section>

      <section className="bs-section">
        <p className="bs-eyebrow">IF YOU'RE NEW HERE</p>
        <h2>Start at Prerequisites.</h2>
        <p>
          SUB/WAVE talks to services it doesn't ship, so a couple of things need
          to be running first.{' '}
          <Link href="/setup/prerequisites" className="bs-link">Prerequisites</Link>{' '}
          covers them. Then pick whichever install path suits you. They all end
          up at the same place:
        </p>
        <ul className="bs-list">
          {PATHS.map((p) => (
            <li key={p.href}>
              <Link href={p.href} className="bs-link">
                <strong>{p.label}</strong>
              </Link>
              {`: ${p.blurb}`}
            </li>
          ))}
        </ul>
        <p>
          Just want to <em>listen</em> to a station, not run one?{' '}
          <Link href="/manual" className="bs-link">The manual</Link> covers tuning
          in and making requests.
        </p>
      </section>
    </SetupPage>
  );
}
