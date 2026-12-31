import { cn } from '@/lib/cn';
import { SKYLINE_LAYERS } from '@/lib/skyline-draw';
import a from './art.module.css';

// A town of radio gear in fine ink line, crowded like a street of signs and
// wires, with lamps and a few signs in the accent. lib/skyline-draw.ts draws
// it and says why it ships as image files: each layer here is one of those
// files used as a mask over a block of theme colour, so the town is the
// theme's ink on its paper with its accent, in every theme. Behind it, in the
// open sky over the low middle of the town, a sun in the accent sends out rings.
// As the band scrolls into view the sun comes up and the two towns rise in front
// of it, each at its own pace (art.module.css); without scroll-driven
// animations, or with reduced motion, it is the finished picture. Decoration,
// hidden from a screen reader.

export default function Skyline({ className }: { className?: string }) {
  return (
    <div className={cn(a.skyline, className)} aria-hidden="true">
      {/* The sky: the station's signal as rings, round a sun that comes up behind the town. */}
      <i className={a.rings} />
      <i className={a.sun} />
      {SKYLINE_LAYERS.map((layer) => (
        <span key={layer} data-layer={layer} />
      ))}
    </div>
  );
}
