import Link from 'next/link';
import ManualPage from './ManualPage';
import ManualFigure from './ManualFigure';

export default function Observatory() {
  return (
    <ManualPage
      eyebrow="MANUAL · 08"
      title="The Library Observatory."
      intro="A full-screen, data-art map of everything the DJ has tagged: every track placed by how it sounds, lit by whatever you choose, with the station's own airplay drawn over it and each track's full record a click away. It's the DJ's understanding of your library, laid out in one picture."
      current="/manual/observatory"
    >
      <section className="bs-section">
        <p className="bs-eyebrow">OPENING IT</p>
        <h2>One screen, the whole library.</h2>
        <p>
          The Observatory lives at <code className="bs-code-inline">/observatory</code>, reachable from the
          Observatory link in the admin nav. It reads the same tagged library the{' '}
          <Link href="/manual/admin" className="bs-link">admin console</Link> manages, so it sits behind the
          same sign-in: enter your admin credentials once and it opens straight to the map.
        </p>
        <p>
          A track only appears once the DJ has tagged it with a mood and energy (see{' '}
          <Link href="/manual/dj" className="bs-link">How the DJ Works</Link>). A fresh, untagged library
          shows a small sample so the view is never blank.
        </p>
      </section>

      <section className="bs-section">
        <p className="bs-eyebrow">THE MAP</p>
        <h2>Placed by sound, lit by your choice.</h2>
        <p>
          Each track is a point. Once the station has analysed enough audio, points sit by how they sound, so
          tracks that sound alike sit together whatever their genre; until then they cluster by genre, and the
          header says which. Colour runs from a quiet tone to the theme&apos;s accent. The sky is always night,
          drawn in your theme&apos;s own colours. Faint lines wire each track to its nearest neighbour in the
          same scene. Scroll to zoom, drag to pan.
        </p>
        <p>
          The left rail recolours and filters the whole map live. Recolour by <strong>energy</strong>,{' '}
          <strong>tag confidence</strong>, <strong>tag source</strong>, <strong>acoustic analysis</strong>,{' '}
          <strong>loudness</strong>, <strong>pace</strong>, <strong>voice</strong> (vocal vs instrumental),{' '}
          <strong>era</strong> (the recording year), or the station&apos;s own history: <strong>plays</strong>{' '}
          (how often it has aired) and <strong>last aired</strong> (bright for just now, cooling over a year).
          A hollow point is one the mode has nothing for: never aired, no year, not measured. Filter by scene,
          mood, energy, decade, airplay (never aired, aired, liked), vocal or instrumental, explicit or clean,
          or tag source.
        </p>
        <p>
          Search <strong>by name</strong> for a title, artist, or album, or <strong>by sound</strong>: describe
          what you hear (&ldquo;rainy piano&rdquo;, &ldquo;warm tape hiss&rdquo;) and the map narrows to the
          tracks that match it. Sound search needs the heavy analyzer, and says so when it isn&apos;t there.
        </p>
        <p>
          The panels on the right keep a running read of whatever is in view: airplay and the most-aired tracks,
          the energy split, the mood field, tempo and loudness histograms, a Camelot key wheel, the
          major/minor and vocal/instrumental balance, decades and scenes. Every count there is also a filter:
          press a bar, or a key on the wheel, to narrow the map to it, and press it again to let go.{' '}
          <strong>RESET DIAL</strong> clears everything at once and shows how many filters are on.
        </p>
        <p>
          Either side folds away to give the map the room: use the buttons at each end of the top bar, or press{' '}
          <strong>[</strong> and <strong>]</strong>. A folded side stays a slim strip that names what it holds,
          and the Observatory remembers the fold next time.
        </p>
        <p>
          With <strong>LIVE</strong> on (top bar), the map shows the station as it plays: a ring on the track on
          air, numbered rings on what is queued next, and a fading trail through the latest airings. The header
          names the track on air; press it to fly there.
        </p>
        <ManualFigure
          src="/screenshots/observatory.webp"
          alt="The Library Observatory: more than a thousand glowing points in clusters, with genre names labelling each region and lines joining the song on air to the ones queued, a rail of colour and filter controls on the left, and panels for airplay, energy, mood and tempo on the right"
          caption="The whole library in one picture — points clustered by genre, lit by energy, with the filter rail on the left and the running read-out of whatever is in view on the right."
          width={2732}
          height={2048}
        />
      </section>

      <section className="bs-section">
        <p className="bs-eyebrow">A TRACK UP CLOSE</p>
        <h2>Click a point for its dossier.</h2>
        <p>
          Selecting a track opens its full record: its cover (press it to listen in your own browser, never on
          air), how often it has aired and when it last did, its likes, BPM, musical key, energy, length, mood
          and crowd tags,
          tag confidence, loudness, and the acoustic-analysis score. A <strong>song-shape</strong> timeline
          charts the track end to end: its pace curve, structural sections, where the intro ends, the vocal
          passages, and how the key moves over time. Below that sit the track's learned embedding fingerprints,
          the text vector and (when analysed) the audio vector, drawn as heatmaps.
        </p>
        <p>
          <strong>Neighbours</strong> answers three different questions: <strong>sounds like</strong> (nearest
          by audio, the space the map is drawn from), <strong>reads like</strong> (nearest by tags, scene and
          crowd words) and <strong>mixes into</strong> (the best tempo and key fits after it, as on the
          Library&apos;s Mixes tab). The chosen list is wired back onto the map in the accent colour; picking
          one flies the camera to it.
        </p>
        <p>
          The dossier isn&apos;t just a viewer: <strong>QUEUE ON AIR</strong> pushes the open track straight to
          the broadcast queue, <strong>LIKE</strong> hearts it as the operator, and <strong>NEVER PLAY</strong>{' '}
          puts it on the never-play list after a second press (undo it in Library → Tidy up → Blocked).
        </p>
        <p>
          The whole view rides the URL: filters, colour, search, the open track and the camera. Bookmark or
          share a link and it opens on exactly what you were looking at.
        </p>
      </section>

      <section className="bs-section">
        <p className="bs-eyebrow">SETS</p>
        <h2>Lasso a corner of the map.</h2>
        <p>
          Press <strong>LASSO</strong> (or <strong>L</strong>), or hold Shift, and draw a loop around a region.
          Everything inside it that the filters leave in view becomes a set: the side panel shows what it is
          (scenes, moods, tempo range, running time) and lists the tracks. Hold Alt while drawing to add to the
          set. Save the set as a playlist on your music server, new or appended, and once it&apos;s saved,
          queue it on air as one block, in order or shuffled. Escape clears the set.
        </p>
        <ManualFigure
          src="/screenshots/observatory-track.webp"
          alt="A track dossier: title, artist and album, then BPM, key, energy and length, how the track plays from end to end, its mood tags and meters, its nearest neighbours, when it has aired, and the text and audio embedding heatmaps"
          caption="The top of a track dossier — BPM, key, energy and length, then how the track plays end to end. Scrolling on gets you its mood tags, its nearest neighbours, when it aired and the embedding heatmaps."
          width={740}
          height={4980}
          shot="tall"
        />
      </section>

      <section className="bs-section">
        <p className="bs-eyebrow">LARGE LIBRARIES</p>
        <h2>From a few hundred to tens of thousands.</h2>
        <p>
          The map draws up to <strong>25,000</strong> tracks by default and can be dialled to 100,000 with the{' '}
          <strong>MAP SIZE</strong> control in the top bar. Beyond the cap it shows a stratified sample spread
          evenly across genres, so the shape stays honest rather than over-weighting whichever genres sort
          first; a header badge tells you when you are seeing a sample.
        </p>
        <p>
          The map draws on the GPU at every size, so it stays smooth into the tens of thousands. An open map
          catches up with new plays and likes every few minutes on its own, keeping your view; the refresh
          button beside MAP SIZE does it now.
        </p>
      </section>
    </ManualPage>
  );
}
