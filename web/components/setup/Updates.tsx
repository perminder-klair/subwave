import Link from 'next/link';
import SetupPage from './SetupPage';
import CodeBlock from "@/components/CodeBlock";

export default function Updates() {
  return (
    <SetupPage
      eyebrow="SETUP · 05"
      title="Updates & help."
      intro="How to pull a new version, rebuild only what changed, and what to check when the stream goes quiet. Liquidsoap and the Controller COPY source at build time, so docker compose restart does not pick up code changes. You need up -d --build."
      current="/setup/updates"
    >
      <section className="bs-section">
        <p className="bs-eyebrow">KEEPING IT UP TO DATE</p>
        <h2>Rebuild only what changed.</h2>
        <p>
          What each release changed is in the{' '}
          <Link href="/changelog" className="bs-link">changelog</Link>.
        </p>
        <table className="bs-rebuild-table">
          <thead>
            <tr>
              <th>If this changed</th>
              <th>Rebuild</th>
            </tr>
          </thead>
          <tbody>
            <tr><td><code className="bs-code-inline">controller/src/**</code></td><td>controller</td></tr>
            <tr><td><code className="bs-code-inline">liquidsoap/radio.liq</code></td><td>broadcast</td></tr>
            <tr><td><code className="bs-code-inline">web/**</code></td><td>web (prod) · hot-reload (dev)</td></tr>
            <tr><td><code className="bs-code-inline">docker/Caddyfile</code></td><td>just <code className="bs-code-inline">restart caddy</code> (mounted)</td></tr>
            <tr><td><code className="bs-code-inline">docker-compose*.yml</code></td><td><code className="bs-code-inline">up -d</code> (compose decides)</td></tr>
            <tr><td>README / TODO / docs</td><td>nothing</td></tr>
          </tbody>
        </table>

        <p className="mt-4">
          A manual deploy usually looks like this: pull, rebuild what changed
          (controller and web here), then check the stream is back.
        </p>
        <CodeBlock>{`git pull --ff-only
docker compose up -d --build controller web
./scripts/health-check.sh`}</CodeBlock>

        <div className="bs-callout">
          <div className="bs-eyebrow">USING THE STANDALONE CLI?</div>
          <p>
            If you installed via{' '}
            <code className="bs-code-inline">curl cli.getsubwave.com | sh</code>, three
            commands update the station, in this order:
          </p>
          <CodeBlock>{`subwave self-update
subwave sync
subwave update`}</CodeBlock>
          <p className="text-muted">
            <code className="bs-code-inline">self-update</code> re-runs the
            installer in place.{' '}
            <code className="bs-code-inline">sync</code> refreshes any compose
            files that are behind the new binary.{' '}
            <code className="bs-code-inline">update</code> wraps docker pull +
            up -d and knows which compose file is live.
          </p>
        </div>

        <div className="bs-callout">
          <div className="bs-eyebrow">RUNNING FROM GHCR IMAGES (NO CLI)?</div>
          <p>
            If you&apos;re pulling prebuilt images from{' '}
            <code className="bs-code-inline">ghcr.io/perminder-klair/subwave-*</code>{' '}
            without the CLI, the rebuild step becomes a pull (pin{' '}
            <code className="bs-code-inline">SUBWAVE_VERSION</code> in{' '}
            <code className="bs-code-inline">.env</code> first):
          </p>
          <CodeBlock>{`docker compose pull
docker compose up -d`}</CodeBlock>
          <p className="text-muted">
            Same flow on{' '}
            <code className="bs-code-inline">docker-compose.byo.yml</code>, just
            swap the file flag.
          </p>
        </div>

        <div className="bs-callout">
          <div className="bs-eyebrow">OR LET CLAUDE CODE DO IT</div>
          <p>
            The <code className="bs-code-inline">subwave-deploy</code> skill at{' '}
            <code className="bs-code-inline">.claude/skills/subwave-deploy/</code> does the
            whole loop for you: pull, work out what changed, rebuild only the affected
            services, and confirm the stream is healthy. Open a Claude Code session in the
            repo and say <em>"deploy subwave"</em> or <em>"pull and restart"</em>.
          </p>
        </div>
      </section>

      <section className="bs-section">
        <p className="bs-eyebrow">WHEN AN UPDATE LANDS BADLY</p>
        <h2>Rolling back.</h2>
        <p>
          Two minutes of preparation makes this a command rather than an
          investigation. Before you update, take a backup from{' '}
          <Link href="/admin/settings?section=backup" className="bs-link">
            Settings &rarr; Backup
          </Link>{' '}
          &mdash; it zips your settings, show schedule and the library tag
          database, which is the expensive thing to rebuild &mdash; and write
          down the version you are on.
        </p>
        <CodeBlock>{`grep SUBWAVE_VERSION .env    # image installs
git describe --tags          # clone installs`}</CodeBlock>

        <p className="mt-4">
          Rolling back is then a version change plus a recreate. On an image
          install, move the pin backwards; every service reads the same
          variable, so one line moves the whole stack together:
        </p>
        <CodeBlock>{`# .env
SUBWAVE_VERSION=1.4.2`}</CodeBlock>
        <CodeBlock>{`docker compose pull
docker compose up -d`}</CodeBlock>

        <p className="mt-4">On a clone, check out the previous tag instead:</p>
        <CodeBlock>{`git log --oneline -10
git checkout <previous-tag>
docker compose up -d --build`}</CodeBlock>

        <div className="bs-callout">
          <div className="bs-eyebrow">WHAT ROLLING BACK DOES TO YOUR STATE</div>
          <p>
            <code className="bs-code-inline">state/</code>{' '}does not roll back
            with the images. Settings a newer version added are dropped on the
            older version&apos;s first save, and the library database migrates
            forward only. So going back <strong>one</strong> release is
            routine; going back several, or across a release whose notes
            mention a schema change, is the case where you restore that backup.
          </p>
        </div>

        <div className="bs-callout">
          <div className="bs-eyebrow">LOCKED OUT OF ADMIN?</div>
          <p>
            Admin credentials come from{' '}
            <code className="bs-code-inline">ADMIN_USER</code> and{' '}
            <code className="bs-code-inline">ADMIN_PASS</code> in the root{' '}
            <code className="bs-code-inline">.env</code>, and only from there
            &mdash; nothing an upgrade does to your station data can change
            them. Compose reads that file when a container is{' '}
            <em>recreated</em>, not restarted, so a stale container is the
            usual cause:
          </p>
          <CodeBlock>{`docker compose exec controller printenv ADMIN_USER
docker compose up -d --force-recreate controller`}</CodeBlock>
        </div>

        <p className="mt-4 text-muted">
          The full procedure &mdash; every install shape, plus recovery for a
          silent stream and a restart-looping controller &mdash; is in{' '}
          <a
            href="https://github.com/perminder-klair/subwave/blob/main/docs/updating.md"
            target="_blank"
            rel="noreferrer"
            className="bs-link"
          >
            docs/updating.md &#8599;
          </a>
          .
        </p>
      </section>

      <section className="bs-section">
        <p className="bs-eyebrow">WHEN THINGS GO WRONG</p>
        <h2>Logs are the source of truth.</h2>
        <ul className="bs-list">
          <li>
            <strong>Controller logs</strong> —{' '}
            <code className="bs-code-inline">docker compose logs -f controller</code>
          </li>
          <li>
            <strong>Broadcast logs</strong> (icecast + liquidsoap) —{' '}
            <code className="bs-code-inline">docker compose logs -f broadcast</code>
          </li>
          <li>
            <strong>Operator console</strong> —{' '}
            <code className="bs-code-inline">npm start</code> opens a menu. Its{' '}
            <strong>doctor</strong> option runs a diagnostic sweep, and{' '}
            <strong>logs</strong> tails any service without the long compose flags.
          </li>
          <li>
            <strong>Built-in diagnostics</strong> — open{' '}
            <Link href="/admin/debug" className="bs-link">/admin/debug</Link> for a live
            look at every state file, recent LLM calls, Icecast status, and the last 100
            lines of Liquidsoap.
          </li>
          <li>
            <strong>Source code</strong> —{' '}
            <a href="https://github.com/perminder-klair/subwave" target="_blank" rel="noreferrer" className="bs-link">
              github.com/perminder-klair/subwave ↗
            </a>
            . File an issue, or read the CLAUDE.md for architecture notes.
          </li>
        </ul>
      </section>

      <section className="bs-section">
        <p className="bs-eyebrow">RUNNING THE STATION</p>
        <h2>Now shape the DJ.</h2>
        <p>
          Installation is just the start. Tuning personas, scheduling shows, picking an LLM
          provider, and managing jingles all happen in the admin console. That's covered in{' '}
          <Link href="/manual/admin" className="bs-link">the manual's Admin &amp; Settings
          page</Link>.
        </p>
      </section>
    </SetupPage>
  );
}
