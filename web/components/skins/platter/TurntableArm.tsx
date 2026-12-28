// The flat player's tonearm, in a 100 by 100 deck coordinate system.
export function TurntableArm({ angle = 18.5, pivot = [86, 19] }: { angle?: number; pivot?: readonly [number, number] }) {
  return (
    <g transform={`translate(${pivot[0]} ${pivot[1]}) rotate(${angle})`}>
          {/* The base plate, which a turn about its own centre leaves still. */}
          <circle r="6.4" strokeWidth={0.6} className="fill-[#b9b1a1] stroke-ink" />
          <circle r="5.2" strokeWidth={0.3} className="fill-none stroke-ink opacity-40" />
          {/* Counterweight and its stub, behind the pivot. */}
          <line x1="0" y1="0" x2="0" y2="-9" strokeWidth={1.9} strokeLinecap="round" className="stroke-ink" />
          <rect x="-2.7" y="-12.5" width="5.4" height="7" rx="0.9" strokeWidth={0.6} className="fill-[#22201d] stroke-ink" />
          <line x1="-2.7" y1="-7.4" x2="2.7" y2="-7.4" strokeWidth={0.35} className="stroke-[#e6e0d2] opacity-60" />
          <line x1="-2.7" y1="-10.6" x2="2.7" y2="-10.6" strokeWidth={0.35} className="stroke-[#e6e0d2] opacity-30" />
          {/* The tube: an ink outline under a pale core. */}
          <line x1="0" y1="0" x2="0" y2="42.5" strokeWidth={2.3} strokeLinecap="round" className="stroke-ink" />
          <line x1="0" y1="0" x2="0" y2="42.5" strokeWidth={1.1} strokeLinecap="round" className="stroke-[#e6e0d2]" />
          {/* The gimbal over the pivot. */}
          <circle r="3.8" strokeWidth={0.7} className="fill-[#d9d2c4] stroke-ink" />
          <circle r="2.5" strokeWidth={0.3} className="fill-none stroke-ink opacity-50" />
          <circle r="1.2" className="fill-ink" />
          {/* The headshell, offset as a real one is, its finger lift on the
              outside and the stylus under its nose in the accent. */}
          <g transform="translate(0 47) rotate(10)">
            <line x1="2.3" y1="-2.6" x2="5.6" y2="-3.7" strokeWidth={1.3} strokeLinecap="round" className="stroke-ink" />
            <line x1="2.3" y1="-2.6" x2="5.6" y2="-3.7" strokeWidth={0.55} strokeLinecap="round" className="stroke-[#e6e0d2]" />
            <rect x="-2.3" y="-5" width="4.6" height="9.5" rx="0.7" strokeWidth={0.6} className="fill-[#22201d] stroke-ink" />
            <line x1="-2.3" y1="-2.4" x2="2.3" y2="-2.4" strokeWidth={0.35} className="stroke-[#e6e0d2] opacity-50" />
            <circle cx="-1" cy="-3.7" r="0.45" className="fill-[#e6e0d2] opacity-70" />
            <circle cx="1" cy="-3.7" r="0.45" className="fill-[#e6e0d2] opacity-70" />
            <line x1="1.2" y1="4.5" x2="1.39" y2="6.15" strokeWidth={1.1} strokeLinecap="round" className="stroke-[var(--accent)]" />
          </g>
        </g>
  );
}
