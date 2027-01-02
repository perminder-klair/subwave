import Link from 'next/link';
import ManualFigure from '@/components/manual/ManualFigure';
import SetupPage from './SetupPage';
import CodeBlock from '@/components/CodeBlock';

// Omarchy's way in: the bar plugin gets the desktop app, and the app installs
// the station. What the plugin does here comes from its README
// (getsubwave/omarchy-subwave); keep the two in step. The shots are its own
// screens, in public/screenshots/omarchy.

export default function Omarchy() {
  return (
    <SetupPage
      eyebrow="SETUP · OMARCHY"
      title="Radio in your Omarchy bar."
      meta="Omarchy 4 · x86-64 · one command to start"
      intro="The SUB/WAVE plugin puts a dial in the Omarchy bar. It gets you the desktop app, controls it from the bar, and the app can put a station of your own on the air from this computer."
      current="/setup/omarchy"
    >
      <section className="bs-section">
        <p className="bs-eyebrow">STEP BY STEP</p>
        <h2>From the bar to on the air.</h2>

        <div className="bs-step">
          <div className="bs-step-num">01</div>
          <div className="bs-step-body">
            <h3>Add the plugin</h3>
            <p>Run this in a terminal. A SUB/WAVE sunburst appears in the bar.</p>
            <CodeBlock>{`omarchy plugin add https://github.com/getsubwave/omarchy-subwave.git --enable`}</CodeBlock>
          </div>
        </div>

        <div className="bs-step">
          <div className="bs-step-num">02</div>
          <div className="bs-step-body">
            <h3>Get the app</h3>
            <p>
              Click the sunburst. The dial opens on <strong>Get the app</strong>; press{' '}
              <kbd className="bs-kbd">Enter</kbd>. A terminal opens and asks first, then
              downloads the app from its GitHub release, checks it, and installs it with
              pacman.
            </p>
            <ManualFigure
              src="/screenshots/omarchy/get-the-app.webp"
              alt="The dial on a new computer: a picture of the SUB/WAVE app, the title Get the SUB/WAVE app, a sunburst knob labelled Get the app, and a tuning band with Get the app, Start your own, Listen and Add yours"
              caption="The dial the first time you open it. The needle rests on the app."
              width={1720}
              height={828}
            />
            <p className="text-muted">
              It also installs QEMU, which the app uses to run a station. Only want to
              listen? Tune to <strong>Listen</strong> instead: stations play in the bar
              through mpv, with no app.
            </p>
          </div>
        </div>

        <div className="bs-step">
          <div className="bs-step-num">03</div>
          <div className="bs-step-body">
            <h3>Start your own station</h3>
            <p>
              Tune to <strong>Start your own</strong> and press{' '}
              <kbd className="bs-kbd">Enter</kbd>. The app opens; press{' '}
              <strong>Start a station here</strong>. If you land on the app&rsquo;s welcome
              screen, choose <strong>Start a station</strong> under &ldquo;On this
              computer&rdquo; first.
            </p>
            <ManualFigure
              src="/screenshots/omarchy/own-station.webp"
              alt="The app's Your own station page: a Start a station here button, 6 GB first download, about 10 GB of disk, nothing else to install, and the five steps from starting the engine to on air"
              caption="The app's page for a station of your own, before anything is installed."
              width={1860}
              height={930}
            />
            <p>
              The app carries its own engine, so there is no Docker to install. The station
              still needs your music and a language model:{' '}
              <Link href="/setup/prerequisites" className="bs-link">Prerequisites</Link> lists
              what to have ready, and a demo library gets you on the air without your own
              music.
            </p>
          </div>
        </div>
      </section>

      <section className="bs-section">
        <p className="bs-eyebrow">EVERY DAY</p>
        <h2>Tune from the bar.</h2>
        <p>
          Each station is a peak on the band, taller the more people are listening. Above it
          is what the one under the needle is playing. A station on this computer is found by
          itself and goes first.
        </p>
        <ManualFigure
          src="/screenshots/omarchy/dial.webp"
          alt="The dial tuned to the SUB/WAVE station: the album cover, the track Grey Roses by Dazie Mae, the show and its DJ, and the tuning band with the needle lit red"
          caption="Tuned in. The band and the sunburst light up while it plays."
          width={1720}
          height={828}
        />
        <table className="bs-doc-table">
          <thead>
            <tr>
              <th>On the sunburst</th>
              <th>Does</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Click</td>
              <td>Opens the dial. Arrows or the wheel tune it, and typing finds a station.</td>
            </tr>
            <tr>
              <td>Right-click</td>
              <td>Turns the radio on or off. On goes back to your last station, live.</td>
            </tr>
            <tr>
              <td>Middle-click</td>
              <td>Opens the app.</td>
            </tr>
            <tr>
              <td>Scroll</td>
              <td>Turns the volume up or down, the app&rsquo;s too while it plays.</td>
            </tr>
          </tbody>
        </table>
        <p>
          Your station runs somewhere else? Tune to <strong>Add yours</strong>, near the end
          of the band, and type its address.
        </p>
      </section>

      <section className="bs-section">
        <p className="bs-eyebrow">UPDATES</p>
        <h2>Keep the plugin current.</h2>
        <p>
          Update it, then restart the shell. Until you do, the bar can keep running the old
          version.
        </p>
        <CodeBlock>{`omarchy plugin update getsubwave.radio
omarchy restart shell`}</CodeBlock>
        <p>To take it off again:</p>
        <CodeBlock>{`omarchy plugin remove getsubwave.radio`}</CodeBlock>
        <p className="text-muted">
          That leaves the app and your station alone. The{' '}
          <a href="https://github.com/getsubwave/omarchy-subwave" className="bs-link">
            plugin&rsquo;s README
          </a>{' '}
          has the rest: every key, what it fetches, and troubleshooting.
        </p>
        <div className="bs-callout">
          <div className="bs-eyebrow">A STATION THAT NEVER STOPS</div>
          <p>
            A station on your desktop is on the air while the computer is awake. For one that
            stays on, put it on a server with the{' '}
            <Link href="/setup/linux" className="bs-link">Linux</Link> page and add its address
            to the dial.
          </p>
        </div>
      </section>
    </SetupPage>
  );
}
