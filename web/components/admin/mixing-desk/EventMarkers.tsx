// Speech, jingles and beds on a strip, each named beside its own block, so the
// strip needs no key. Drawn over the scrolling waveform and over a blend's parts.
import { Placed } from './Placed';
import styles from './NowPlayingWaveform.module.css';

export type TimedMarker = { kind: 'speech' | 'jingle' | 'bed'; airedAt: number; durationMs: number; label: string; voiceId?: string; estimated?: boolean };
/** A marker's place on the strip, in the unit of its owner. */
export type PlacedMarker = TimedMarker & { left: number; width: number };

const KIND = { speech: 'Speech', jingle: 'Jingle', bed: 'Bed' };

export function EventMarkers({ markers, unit, length }: {
  markers: PlacedMarker[];
  unit: 'px' | '%';
  /** The whole strip, in the same unit. */
  length: number;
}) {
  const placed = [...markers].sort((a, b) => a.left - b.left);
  return placed.map((marker, index) => {
    const name = marker.estimated ? 'Speech, estimated' : KIND[marker.kind];
    const end = marker.left + marker.width;
    const next = placed[index + 1];
    // Its name has the room up to the next block, and none under a block it overlaps.
    const room = Math.max(marker.width, (next?.left ?? length) - marker.left);
    return <Placed as="div" key={`${marker.kind}-${marker.voiceId ?? marker.airedAt}-${index}`} className={styles.event}
      title={`${name}: ${marker.label}${marker.estimated ? ' · timing may change' : ''}`}
      left={`${marker.left}${unit}`} width={`${room}${unit}`}>
      <Placed as="i" className={styles.eventBlock} data-event-kind={marker.kind} data-estimated={marker.estimated || undefined}
        width={`${marker.width / room * 100}%`} />
      {(!next || next.left > end) && <span className={styles.eventName}>{name}</span>}
    </Placed>;
  });
}
