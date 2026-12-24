import { cn } from '@/lib/cn';
import styles from './landing.module.css';

// The desktop app's Studio, on its DESK tab, caught four seconds into a join:
// the seam header, deck A going out, the read-only mixer, deck B coming in,
// the arrangement lanes under a fixed NOW line, and the effect pads. A drawing
// after the app's own layout (getsubwave/apps, apps/desktop/app/src/desk/Desk.tsx), not a
// reading of this station, so the whole figure is hidden from a screen reader
// and the words beside it say what it is.

const WAVE = Array.from({ length: 120 }, (_, i) =>
  18 + Math.round(82 * Math.abs(Math.sin(i * 0.37) * Math.cos(i * 0.11))),
);

function Wave({ className }: { className?: string }) {
  return (
    <svg className={cn(styles.deskWave, className)} viewBox="0 0 600 100" preserveAspectRatio="none">
      {WAVE.map((h, i) => (
        <rect key={i} x={i * 5 + 1} y={(100 - h) / 2} width={3} height={h} />
      ))}
    </svg>
  );
}

function Deck({
  side,
  state,
  stats,
  incoming,
}: {
  side: string;
  state: string;
  stats: [string, string][];
  incoming?: boolean;
}) {
  return (
    <div className={cn(styles.deskDeck, incoming && styles.deskDeckB)}>
      <span className={styles.deskPlatter}>
        <span className={styles.disc} />
      </span>
      <div className={styles.deskMeta}>
        <span>
          <b>Deck {side}</b> · {state}
        </span>
        <div className={styles.deskStats}>
          {stats.map(([value, label]) => (
            <span key={label}>
              {value}
              <i>{label}</i>
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

const PADS: [string, 'firing' | 'armed' | undefined][] = [
  ['Washout', 'firing'],
  ['Sweep', 'firing'],
  ['Dissolve', undefined],
  ['Chop', undefined],
  ['Loop', 'armed'],
  ['Blend', undefined],
  ['Stem blend', undefined],
];

export default function StudioDesk() {
  return (
    <div className={styles.desk} aria-hidden="true">
      <div className={styles.deskTabs}>
        <span data-on>Desk</span>
        <span>Library</span>
        <span>Mixes</span>
        <span>Host</span>
        <span className={styles.deskQueue}>On-air queue</span>
        <span className={styles.deskMode}>
          <span>Auto</span>
          <span>Assist</span>
          <span>Manual</span>
        </span>
      </div>

      <div className={styles.deskSeam}>
        <span className={styles.deskPill}>In the seam</span>
        <span className={styles.deskBig}>4.2 s</span>
        <span>Blend · same key, two beats apart</span>
        <span className={styles.deskClock}>As listeners hear · +22 s</span>
      </div>

      <div className={styles.deskDecks}>
        <Deck side="A" state="going out" stats={[['122', 'BPM'], ['8A', 'Key'], ['-0:06', 'Left']]} />
        <div className={styles.deskMixer}>
          <div className={styles.deskMeters}>
            <span className={styles.meterA} />
            <span className={styles.meterB} />
            <span className={styles.meterOut} />
          </div>
          <span className={styles.deskFader} />
        </div>
        <Deck side="B" state="coming in" incoming stats={[['124', 'BPM'], ['8A', 'Key'], ['0:04', 'In']]} />
      </div>

      <div className={styles.deskLanes}>
        <div className={styles.deskLabels}>
          <span>A</span>
          <span>B</span>
          <span>Link</span>
        </div>
        <div className={styles.deskTrack}>
          <Wave className={styles.deskWaveOut} />
          <Wave className={styles.deskWaveIn} />
          <span className={styles.deskLink}>Host on the mic</span>
        </div>
      </div>

      <ul className={styles.deskPads}>
        {PADS.map(([name, state]) => (
          <li key={name} data-pad={state}>
            {name}
          </li>
        ))}
      </ul>
    </div>
  );
}
