import Link from 'next/link';
import SetupPage from './SetupPage';
import { BrainNote } from './CloudNote';

export default function Prerequisites() {
  return (
    <SetupPage
      eyebrow="SETUP · 01"
      title="Have these ready."
      intro="SUB/WAVE doesn't ship a music server or Ollama; it connects to yours. Get them running first if they aren't already, and write down the URLs and credentials. The install wizard asks for all of it."
      current="/setup/prerequisites"
    >
      <section className="bs-section">
        <p className="bs-eyebrow">THE CHECKLIST</p>
        <h2>Three things SUB/WAVE talks to.</h2>
        <ul className="bs-checklist">
          <li>
            <strong>Docker on the host.</strong>
            <p>
              Docker Compose runs the stack (two containers in dev, four in
              production; icecast and liquidsoap live together in a single{' '}
              <code className="bs-code-inline">broadcast</code> container). The
              standalone <code className="bs-code-inline">subwave</code> CLI is a
              single Bun-compiled binary with no runtime dependency; no Node
              needed unless you&apos;re hacking on the source (
              <Link href="/setup/development" className="bs-link">Development</Link>).
              Getting Docker on <Link href="/setup/macos" className="bs-link">macOS</Link>,{' '}
              <Link href="/setup/windows" className="bs-link">Windows</Link> or{' '}
              <Link href="/setup/linux" className="bs-link">Linux</Link> is the
              first step of each platform page.
            </p>
            <p>
              Installing on your own computer with the{' '}
              <Link href="/setup/desktop" className="bs-link">desktop app</Link>? Skip this
              one: the app brings its own engine. On Linux it needs QEMU
              instead, and on Windows WSL.
            </p>
          </li>
          <li>
            <strong>Your music: Navidrome, Jellyfin or Plex.</strong>
            <p>
              SUB/WAVE plays from your library, reachable from wherever the stack
              runs. Navidrome (or any Subsonic-API server) connects directly: note
              the URL, username and password. Jellyfin and Plex go through the
              bundled music router: note the URL and an API key or token. Other
              backends can be added as{' '}
              <Link href="/manual/music-sources" className="bs-link">source plugins</Link>.
              No server yet? The wizard&apos;s demo library lets you hear the
              station first, and you can connect your library later from
              Admin → Music source.{' '}
              <a
                href="https://www.navidrome.org/"
                target="_blank"
                rel="noreferrer"
                className="bs-link"
              >
                navidrome.org ↗
              </a>
            </p>
          </li>
          <li>
            <strong>An LLM provider.</strong>
            <p>
              The DJ's words and track picks come from a language model. The
              homelab default is <strong>Ollama</strong> with a tool-capable model
              (<code>gemma4:12b</code> works well; so do qwen3.5 and qwen3.6).
              Note the URL and model name.
              Prefer a hosted model? Anthropic, OpenAI, Google, OpenRouter, and
              DeepSeek all work with your own key. The wizard asks for the
              provider and its key, and you can change both later in
              Admin → Settings.{' '}
              <a
                href="https://ollama.com/"
                target="_blank"
                rel="noreferrer"
                className="bs-link"
              >
                ollama.com ↗
              </a>
            </p>
            <BrainNote lead="No GPU, and no key to manage?" />
          </li>
        </ul>
      </section>

      <section className="bs-section">
        <p className="bs-eyebrow">READY?</p>
        <h2>Pick an install path.</h2>
        <p>
          With your music server (or the demo library) and an LLM reachable, head to{' '}
          <Link href="/setup/quick-start" className="bs-link">Quick Start</Link> for
          the wizard, <Link href="/setup/manual" className="bs-link">Manual
          Install</Link> to run the commands yourself, or the{' '}
          <Link href="/setup/desktop" className="bs-link">Desktop App</Link> page to do it
          without a terminal on macOS, Linux or Windows.
        </p>
        <p>
          Want it spelled out for the machine in front of you? The platform pages
          cover the same install with the host-side details filled in:{' '}
          <Link href="/setup/macos" className="bs-link">macOS</Link>,{' '}
          <Link href="/setup/windows" className="bs-link">Windows</Link>,{' '}
          <Link href="/setup/linux" className="bs-link">Linux</Link>, and{' '}
          <Link href="/setup/unraid" className="bs-link">Unraid</Link>.
        </p>
      </section>
    </SetupPage>
  );
}
