import { GA_ID } from '@/lib/ga';
import { pageMeta } from '@/lib/seo';

export const metadata = pageMeta({
  title: 'SUB/WAVE — Privacy Policy',
  description:
    'How the SUB/WAVE player apps handle your data: no account, no ads, no trackers. Stations are stored on your device; playback connects straight to the station you choose.',
  path: '/privacy',
  // Legal pages bind this operator, so they stay self-canonical even though
  // the text is identical everywhere — see PageScope in lib/seo.ts.
  scope: 'station',
});

// Render per-request so the canonical/og:url pick up the runtime SITE_URL — a
// build-time render bakes localhost into image-based installs (see lib/site.ts).
export const dynamic = 'force-dynamic';

export default function PrivacyPage() {
  return (
    <article className="bs-article">
      <header className="bs-article-head">
        <p className="bs-eyebrow">Legal</p>
        <h1>Privacy Policy</h1>
        <p className="bs-article-deck">
          SUB/WAVE is a player for SUB/WAVE internet radio stations, and it is
          made to be boring about your data: no account, no sign-up, no ads, no
          third-party trackers. Here is the little that does happen.
          {GA_ID ? ' This website is separate from the apps and does count its visits.' : null}
        </p>
        <p className="bs-article-byline">
          <time dateTime="2026-12-25">Last updated 25 December 2026</time>
        </p>
      </header>

      <div className="bs-rule" />

      <div className="bs-prose">
        <h2>What stays on your device</h2>
        <p>
          The stations you add and the ones you&apos;ve recently tuned to are
          saved locally on your phone so the app remembers them between
          sessions. That list never leaves your device and is not sent to us.
          Delete the app and it&apos;s gone. We have no servers that store
          anything about you.
        </p>
        <p>
          The app also keeps a short playback log so that a sound problem can be
          traced: the last 300 lines of playback events, such as connecting,
          stalling, and reloading the stream, with their times. It is held in
          memory only and never written to storage, so it is gone once the app
          is fully closed. Passwords, logins, and the names of your audio
          devices are taken out before a line is kept. It leaves your phone only
          if you tap Share playback log and send it somewhere yourself. A shared
          log starts with the app and system versions, and can include the
          address of the station you were tuned to.
        </p>

        <h2>What happens when you press play</h2>
        <p>
          When you tune in to a station, the app connects directly to that
          station&apos;s server to fetch the audio stream and the now-playing,
          booth, timeline, and schedule information it shows you. The default is
          the public station at getsubwave.com; you can also point the app at
          any other SUB/WAVE station by address.
        </p>
        <p>
          Like any internet connection, the station&apos;s server can see
          standard request information such as your IP address and the times you
          connect. That server is run by whoever operates the station — for your
          own station, that&apos;s you; for the public station, it&apos;s us at
          getsubwave.com. The app itself does not collect this. Its one log is
          the on-device playback log described above.
        </p>
        <p>
          If you send a song request, the text you write and the name you
          optionally add are sent to the station you&apos;re tuned to, so the DJ
          can answer it on air. That goes to the station&apos;s server, not to
          any separate service.
        </p>

        <p>
          The first time you open a station after starting the app, the app
          tells it so, and whether you use iOS or Android. The station counts its visits this
          way, by day and by country, and works the country out from your IP
          address. It keeps those totals for up to 60 days and does not save
          your IP address with them. If you like a song, the station keeps the
          like with a scrambled form of your IP address, so that each listener
          counts once.
        </p>

        <h2>The Studio and your microphone</h2>
        <p>
          The Studio is the part of the app for people who run a station. To
          use it you pair the app with your station or sign in to it. That login
          is kept in your phone&apos;s secure storage and is sent only to your
          station.
        </p>
        <p>
          The app uses the microphone only in the Studio, and only after you
          press Record or Arm the mic. Your phone asks for your permission
          first. A recording stays on your phone, where you can listen back or
          discard it, and goes to your station only when you send it to air. It
          is deleted from the phone once the station has it. If you go live,
          your voice is sent to your station as you speak, only while your mic
          is open. It closes when you leave the app or lock the phone.
        </p>
        <p>
          Your voice goes straight to the station you run and never to us.
          Anyone listening can hear what you air, and if your station keeps
          recordings of its broadcasts, your voice is in them.
        </p>
        <p>
          The Studio is bought through the App Store or Google Play. They handle
          the payment under their own privacy policies. The app asks the store
          whether you own the Studio and keeps the answer on your phone. We never
          see your card details, and the app sends us nothing about the purchase.
        </p>

        <h2>Media controls</h2>
        <p>
          The app hands play/pause and now-playing details to your operating
          system so the usual controls work on the lock screen, your headphones,
          CarPlay, and Android Auto. That is handled by iOS and Android, not by
          us.
        </p>

        {/* Only where gtag.js loads (app/layout.tsx); the events are lib/gaEvents.ts. */}
        {GA_ID ? (
          <>
            <h2>This website</h2>
            <p>
              This website uses Google Analytics to see how much it is visited and
              what gets used. It records the pages you open, the site you came
              from, your rough location, and your type of device and browser. It
              also records when you press play, a setup link or an app link. It
              stores no cookies, so it can&apos;t tell whether you have been here
              before. We don&apos;t send it your name or anything you type.
            </p>
            <p>
              Google handles this data for us, and explains{' '}
              <a href="https://policies.google.com/technologies/partner-sites" target="_blank" rel="noreferrer">
                how it uses it
              </a>
              . If you use a content blocker, the site and the player still
              work. The iPhone, iPad and Android apps don&apos;t
              contain Google Analytics.
            </p>
          </>
        ) : null}

        <h2>What the apps don&apos;t do</h2>
        <ul>
          <li>No accounts with us and no email collection.</li>
          <li>No analytics or usage-tracking SDKs.</li>
          <li>No advertising and no ad identifiers.</li>
          <li>
            No selling or sharing of personal data, because we don&apos;t
            collect any.
          </li>
        </ul>

        <h2>Children</h2>
        <p>
          SUB/WAVE is a general-audience app and is not directed at children. It
          does not knowingly collect personal information from anyone.
        </p>

        <h2>Changes</h2>
        <p>
          If this policy changes, the date at the top will change with it.
          Material changes will be noted in the app&apos;s release notes.
        </p>

        <h2>Contact</h2>
        <p>
          Questions about privacy: <a href="mailto:hello@getsubwave.com">hello@getsubwave.com</a>
        </p>
      </div>
    </article>
  );
}
