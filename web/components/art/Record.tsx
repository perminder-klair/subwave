import { cn } from '@/lib/cn';
import a from './art.module.css';

// The record from the wordmark's slash, large: grooves in fine ink line, three
// bands where one track ends and the next begins, and a solid label carrying
// the slash. It is meant to sit behind a section, half off its edge, turning
// slowly; the turn is CSS (art.module.css) and stops for reduced motion and
// lite mode. Grooves are circles, so what shows the turn is the label and the
// short bright arcs. Decoration, hidden from a screen reader.

const R = 500;
// Groove radii: evenly spaced, with a gap left at each band between tracks.
const GROOVES: number[] = [];
for (let r = 188; r <= 484; r += 7) {
  if ((r > 262 && r < 278) || (r > 352 && r < 370) || (r > 430 && r < 444)) continue;
  GROOVES.push(r);
}
// Short arcs where the light catches: [radius, start angle, sweep] in degrees.
const GLINTS: [number, number, number][] = [
  [226, 20, 34],
  [318, 205, 26],
  [398, 118, 30],
  [462, 300, 22],
];

function arc(r: number, from: number, sweep: number): string {
  const p = (deg: number) => {
    const t = (deg * Math.PI) / 180;
    return `${(R + r * Math.cos(t)).toFixed(1)} ${(R + r * Math.sin(t)).toFixed(1)}`;
  };
  return `M${p(from)}A${r} ${r} 0 0 1 ${p(from + sweep)}`;
}

export default function Record({ className }: { className?: string }) {
  return (
    <svg className={cn(a.record, className)} viewBox={`0 0 ${R * 2} ${R * 2}`} aria-hidden="true" focusable="false">
      <g fill="none" stroke="currentColor" vectorEffect="non-scaling-stroke">
        <circle cx={R} cy={R} r={R - 4} strokeWidth="3" />
        {GROOVES.map((r) => (
          <circle key={r} cx={R} cy={R} r={r} strokeWidth="1" vectorEffect="non-scaling-stroke" />
        ))}
        {GLINTS.map(([r, from, sweep]) => (
          <path key={r} d={arc(r, from, sweep)} strokeWidth="7" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        ))}
      </g>
      <circle cx={R} cy={R} r="164" fill="currentColor" />
      <circle cx={R} cy={R} r="150" className={a.recordRing} />
      {/* The slash, as on the wordmark. */}
      <path d={`M${R + 6} ${R - 96}h44l-56 192h-44z`} className={a.recordSlash} />
      <circle cx={R} cy={R} r="11" className={a.recordHole} />
    </svg>
  );
}
