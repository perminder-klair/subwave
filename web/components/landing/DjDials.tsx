'use client';

import { useState } from 'react';
import { cn } from '@/lib/cn';
import styles from './landing.module.css';

// "Turn a dial": three of a persona's behaviour dials, each a button with three
// stops, and the same 3am link rewritten for where they stand. The lines are
// written for this page (one clause per dial, joined), not generated: it is a
// drawing of what the dials do, in words.

type Level = 0 | 1 | 2;
const STOPS = ['low', 'medium', 'high'] as const;
const TURN = [styles.dialLo, styles.dialMid, styles.dialHi];

const DIALS = [
  {
    id: 'warmth',
    label: 'Warmth',
    says: [
      'Three oh seven.',
      'Still up? Good. Stay a while.',
      'Hey, night owl. I was hoping you were still here.',
    ],
  },
  {
    id: 'local',
    label: 'Local colour',
    says: [
      '',
      'It is raining on the ring road.',
      'Rain on the ring road, the last bus long gone, and the chip shop has its shutters down.',
    ],
  },
  {
    id: 'humour',
    label: 'Humour',
    says: [
      'Here is the next record.',
      'This next one is better than sleep.',
      'This next one is better than sleep, and I would know. I have never tried it.',
    ],
  },
] as const;

export default function DjDials() {
  const [levels, setLevels] = useState<Level[]>([1, 1, 2]);
  const line = DIALS.map((d, i) => d.says[levels[i] ?? 0]).filter(Boolean).join(' ');

  return (
    <div className={styles.duo}>
      <figure className={cn(styles.mic, styles.duoWide)}>
        <figcaption>
          <span className={styles.dot} aria-hidden="true" />
          03:07 · Link · on the mic
        </figcaption>
        {/* Keyed by the line, so each rewrite plays the entrance again. */}
        <blockquote key={line} aria-live="polite">
          &ldquo;{line}&rdquo;
        </blockquote>
      </figure>

      <div className={cn(styles.stack, styles.duoNarrow)}>
        <p className={styles.micHint}>Turn a dial. Same host, same minute, a different line.</p>
        <div className={styles.dials}>
          {DIALS.map((d, i) => {
            const level = levels[i] ?? 0;
            return (
              <button
                key={d.id}
                type="button"
                className={styles.dialKey}
                aria-label={`${d.label}: ${STOPS[level]}. Press to change.`}
                onClick={() =>
                  setLevels((prev) => prev.map((v, j) => (j === i ? (((v + 1) % 3) as Level) : v)))
                }
              >
                <span className={cn(styles.dial, TURN[level])} aria-hidden="true" />
                <span>{d.label}</span>
                <small aria-hidden="true">{STOPS[level]}</small>
              </button>
            );
          })}
        </div>
        <p className={cn(styles.lede, styles.soft)}>
          Up to twenty-four personas. A show can hand the hour to a different one.
        </p>
      </div>
    </div>
  );
}
