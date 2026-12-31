// Proportional bars for the Dash cards, drawn as SVG so a width is an
// attribute, never an inline style (the lint rule, #50). The box stretches to
// whatever its classes size it to; a fill takes its colour from `fill-*`
// classes. Decorative: the figure a bar shows is always printed beside it.

import { cn } from '../../../lib/cn';

/** One fill, `value` (0..1) of the track's width, from the left or the right. */
export function Bar({
  value,
  from = 'left',
  className,
  fillClass = 'fill-ink',
}: {
  value: number;
  from?: 'left' | 'right';
  className?: string;
  fillClass?: string;
}) {
  const width = Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0)) * 100;
  return (
    <svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true" className={cn('block', className)}>
      <rect x={from === 'left' ? 0 : 100 - width} y="0" width={width} height="10" className={fillClass} />
    </svg>
  );
}

/** A bar cut into parts in proportion to their counts, a hairline between. */
export function SplitBar({
  parts,
  className,
}: {
  parts: { key: string; count: number; fillClass: string }[];
  className?: string;
}) {
  const total = parts.reduce((n, p) => n + p.count, 0);
  if (total <= 0) return null;
  const GAP = parts.length > 1 ? 0.6 : 0;
  const cells = parts.map((part, i) => {
    const x = (parts.slice(0, i).reduce((n, p) => n + p.count, 0) / total) * 100;
    return { ...part, x, width: Math.max(0.5, (part.count / total) * 100 - (i < parts.length - 1 ? GAP : 0)) };
  });
  return (
    <svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true" className={cn('block', className)}>
      {cells.map(cell => (
        <rect key={cell.key} x={cell.x} y="0" width={cell.width} height="10" className={cell.fillClass} />
      ))}
    </svg>
  );
}
