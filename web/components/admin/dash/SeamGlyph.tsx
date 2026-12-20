// The drawing of one join on the Seams tape: the outgoing track's level
// falling away on the left, the incoming one rising on the right, each drawn
// in the shape of its gesture. Ink means the drain armed it; construction
// lines (dashed, muted) mean it is still a proposal. The drawing carries no
// words: the label sits beside it in HTML.
//
// Every path shares one 96 × 28 box so a chip can show one side alone.

import type { ReactNode } from 'react';
import { cn } from '../../../lib/cn';
import type { SeamEntryShape, SeamExitShape } from './seam';

const EXIT_BASE = 'M0 6 H34 C46 6 50 24 62 24';
const ENTRY_BASE = 'M34 24 C46 24 50 6 62 6 H96';

function exitMarks(shape: SeamExitShape): ReactNode {
  switch (shape) {
    // Echoes decaying after the fall.
    case 'washout':
      return <path d="M62 24 q4 -11 8 0 q4 -7 8 0 q4 -4 8 0" />;
    // One bar, repeated, before it lets go.
    case 'loop':
      return (
        <>
          <rect x="13" y="3" width="6" height="6" />
          <rect x="21" y="3" width="6" height="6" />
          <rect x="29" y="3" width="6" height="6" />
        </>
      );
    default:
      return null;
  }
}

function entryPaths(shape: SeamEntryShape): { base: ReactNode; marks: ReactNode } {
  switch (shape) {
    // A filter opening: the rise overshoots, then settles.
    case 'sweep':
      return {
        base: <path d="M34 24 C46 24 50 6 62 6 H96" />,
        marks: <path d="M38 24 C50 24 52 1 60 1 C65 1 65 6 71 6" />,
      };
    // The two tracks held together: the overlap is filled.
    case 'blend':
      return {
        base: <path d={ENTRY_BASE} />,
        marks: <path d="M34 24 C42 24 45 19 48 15 C51 19 54 24 62 24 Z" fill="currentColor" fillOpacity="0.35" />,
      };
    // Arrives grain by grain.
    case 'dissolve':
      return {
        base: <path d="M62 6 H96" />,
        marks: (
          <g fill="currentColor" stroke="none">
            <circle cx="36" cy="23.5" r="0.8" />
            <circle cx="41" cy="22" r="1" />
            <circle cx="45" cy="19" r="1.2" />
            <circle cx="49" cy="15" r="1.4" />
            <circle cx="53" cy="11" r="1.6" />
            <circle cx="58" cy="7.5" r="1.8" />
          </g>
        ),
      };
    // Gated: on, off, on, each burst taller.
    case 'chop':
      return {
        base: <path d="M62 6 H96" />,
        marks: <path d="M34 24 h4 v-6 h4 v6 h4 v-12 h4 v12 h4 v-18 h4 v18 h4 v-18" />,
      };
    // Rendered from stems: the parts arrive on their own lines.
    case 'stem':
      return {
        base: <path d={ENTRY_BASE} />,
        marks: (
          <>
            <path d="M30 24 C42 24 46 10 58 10 H74" />
            <path d="M38 24 C50 24 54 2 66 2 H82" />
          </>
        ),
      };
    default:
      return { base: <path d={ENTRY_BASE} />, marks: null };
  }
}

export function SeamGlyph({
  exit,
  entry,
  inked,
  only,
  className,
}: {
  exit: SeamExitShape;
  entry: SeamEntryShape;
  inked: boolean;
  /** Draw one side alone (a choice chip). */
  only?: 'exit' | 'entry';
  className?: string;
}) {
  const incoming = entryPaths(entry);
  const dash = inked ? undefined : '2.5 2.5';
  return (
    <svg
      viewBox="-1 0 98 28"
      aria-hidden="true"
      className={cn('shrink-0', inked ? 'text-ink' : 'text-muted', className)}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeDasharray={dash}
    >
      {only !== 'entry' && (
        <>
          <path d={EXIT_BASE} opacity={only ? 1 : 0.55} />
          <g className={inked || only ? 'text-vermilion' : undefined}>{exitMarks(exit)}</g>
        </>
      )}
      {only !== 'exit' && (
        <>
          {incoming.base}
          <g className={inked || only ? 'text-vermilion' : undefined}>{incoming.marks}</g>
        </>
      )}
    </svg>
  );
}
