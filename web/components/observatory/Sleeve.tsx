// A record sleeve for a record that does not exist. The sample library on the
// landing page is invented, so there is no artwork to fetch for it, and a real
// cover beside a made-up artist would be a lie. Each sleeve is drawn from the
// record's own facts: the genre picks the school of design it is printed in,
// and the album and artist seed everything else, so one album always has one
// sleeve and no two look alike. Decoration, hidden from a screen reader: the
// words it carries are beside it in HTML.
//
// The colours are inks on a printed picture, like a cover photo's, so they do
// not follow the theme.

import { memo, type ReactNode } from 'react';
import { hashStr, mulberry32, type ObsTrack } from './data';

/** ground, two inks, and the colour the type is set in. */
type Inks = readonly [ground: string, a: string, b: string, type: string];
type Rng = () => number;
interface School {
  inks: readonly Inks[];
  art: (r: Rng, inks: Inks) => ReactNode;
  /** Where the lettering sits. */
  type: 'top' | 'foot';
}

const between = (r: Rng, lo: number, hi: number) => lo + r() * (hi - lo);
const n = (v: number) => Math.round(v * 10) / 10;
const range = (count: number) => Array.from({ length: count }, (_, i) => i);

const SCHOOLS: Record<string, School> = {
  // Bands of haze over a low sun.
  Ambient: {
    inks: [
      ['#c9d6d3', '#8fb0b3', '#f1e4cf', '#2c4549'],
      ['#26343f', '#5c7f8c', '#e6d3b5', '#e8e2d4'],
      ['#e3d9cf', '#c59f94', '#8a93a8', '#4a3f4c'],
    ],
    type: 'top',
    art: (r, [, a, b]) => {
      const x = n(between(r, 28, 72));
      const h = between(r, 54, 64);
      return (
        <>
          <circle cx={x} cy={n(h - 8)} r={n(between(r, 11, 19))} fill={b} />
          {range(6).map((i) => (
            <rect key={i} y={n(h + i * 7 + between(r, -1, 1))} width="100" height="50" fill={a} opacity="0.3" />
          ))}
        </>
      );
    },
  },
  // Slow contour lines, like water or a map of a hill.
  Downtempo: {
    inks: [
      ['#1f2d3d', '#d98e4a', '#e9dcc3', '#e9dcc3'],
      ['#e8dcc4', '#2f5d62', '#c8553d', '#22302f'],
      ['#3b2c35', '#c6a15b', '#7f9c96', '#efe3cc'],
    ],
    type: 'top',
    art: (r, [, a, b]) => {
      const sway = between(r, 8, 20);
      return (
        <>
          <circle cx={n(between(r, 25, 75))} cy="48" r="15" fill={b} />
          {range(9).map((i) => {
            const y = 44 + i * 7;
            const s = sway * (1 - i / 12);
            return (
              <path
                key={i}
                d={`M0 ${y}C25 ${n(y - s)} 40 ${n(y + s)} 60 ${y}S88 ${n(y - s)} 100 ${n(y - 3)}`}
                fill="none"
                stroke={a}
                strokeWidth="2.6"
              />
            );
          })}
        </>
      );
    },
  },
  // Overlapping washes, one colour bleeding through the next.
  'Dream Pop': {
    inks: [
      ['#f3c9cf', '#e27396', '#7a6fb0', '#4b2e52'],
      ['#cfd8ee', '#f0a6ca', '#5b8fb9', '#2b3a67'],
      ['#f6e2c8', '#ef8f7a', '#7fb7be', '#5a3340'],
    ],
    type: 'foot',
    art: (r, [, a, b]) =>
      range(5).map((i) => (
        <circle
          key={i}
          cx={n(between(r, 14, 86))}
          cy={n(between(r, 12, 62))}
          r={n(between(r, 15, 30))}
          fill={i % 2 ? a : b}
          opacity="0.52"
        />
      )),
  },
  // The striped sun, going down on a grid.
  Synthpop: {
    inks: [
      ['#1b1340', '#ff5d8f', '#ffb347', '#ffe9d6'],
      ['#07263b', '#ff7a59', '#38d6d0', '#eafaf6'],
      ['#2a0f3a', '#f7c948', '#e0439a', '#fdeff7'],
    ],
    type: 'top',
    art: (r, [ground, a, b]) => {
      const size = between(r, 24, 29);
      const vanish = between(r, 38, 62);
      return (
        <>
          <circle cx="50" cy="54" r={n(size)} fill={b} />
          {range(5).map((i) => (
            <rect key={i} y={50 + i * 5} width="100" height={1.2 + i * 0.7} fill={ground} />
          ))}
          <rect y="74" width="100" height="26" fill={ground} />
          <g stroke={a} strokeWidth="1">
            {[74, 78, 84, 92].map((y) => (
              <path key={y} d={`M0 ${y}H100`} />
            ))}
            {range(9).map((i) => (
              <path key={i} d={`M${n(vanish + (i - 4) * 4)} 74L${n(vanish + (i - 4) * 26)} 100`} />
            ))}
          </g>
        </>
      );
    },
  },
  // Cut paper, a little off square.
  'Indie Rock': {
    inks: [
      ['#efe6d2', '#d1495b', '#2e4057', '#1d2733'],
      ['#e9c46a', '#264653', '#e76f51', '#22313a'],
      ['#dfe3d8', '#3a7d44', '#f2a541', '#1f2b22'],
    ],
    type: 'top',
    art: (r, [, a, b]) =>
      range(6).map((i) => {
        const w = between(r, 16, 34);
        const x = between(r, 2, 72);
        const y = between(r, 34, 72);
        return (
          <rect
            key={i}
            x={n(x)}
            y={n(y)}
            width={n(w)}
            height={n(between(r, 12, 40))}
            fill={i % 2 ? a : b}
            transform={`rotate(${n(between(r, -14, 14))} ${n(x + w / 2)} ${n(y)})`}
          />
        );
      }),
  },
  // A twelve-inch's label, blown up: rings round an off-centre hole.
  House: {
    inks: [
      ['#f2b134', '#1c1b1a', '#e4572e', '#1c1b1a'],
      ['#ee6352', '#fdf0d5', '#17313e', '#fdf0d5'],
      ['#3454d1', '#f4f1de', '#f2a65a', '#f4f1de'],
    ],
    type: 'foot',
    art: (r, [ground, a, b]) => {
      const x = n(between(r, 30, 70));
      const y = n(between(r, 28, 48));
      const step = between(r, 6, 9);
      return (
        <>
          {range(6).map((i) => (
            <circle key={i} cx={x} cy={y} r={n((6 - i) * step)} fill={i % 2 ? ground : i % 4 ? b : a} />
          ))}
          <circle cx={x} cy={y} r="2" fill={ground} />
        </>
      );
    },
  },
  // One bar, repeated, with a single fault in the run.
  Techno: {
    inks: [
      ['#101214', '#e8e8e3', '#ff4b33', '#e8e8e3'],
      ['#d9dad4', '#15181a', '#f04e23', '#15181a'],
      ['#16211d', '#b9f56c', '#e8efe2', '#e8efe2'],
    ],
    type: 'foot',
    art: (r, [, a, b]) => {
      const fault = Math.floor(between(r, 2, 11));
      const lean = between(r, -10, 10);
      return range(13).map((i) => (
        <rect
          key={i}
          x={5 + i * 7}
          y={n(i === fault ? 6 : 14 + Math.abs(Math.sin(i * 0.5 + lean)) * 12)}
          width="3.6"
          height={i === fault ? 66 : 48}
          fill={i === fault ? b : a}
        />
      ));
    },
  },
  // Rays from low down, the label's favourite Sunday.
  Soul: {
    inks: [
      ['#f4a259', '#bc4b51', '#f4e285', '#4a1f24'],
      ['#5b2a3c', '#e08e45', '#f3d9a4', '#f8e9c9'],
      ['#e6ccb2', '#7f5539', '#d9693b', '#3d2417'],
    ],
    type: 'top',
    art: (r, [, a, b]) => {
      const x = between(r, 30, 70);
      const turn = between(r, 0, 12);
      return (
        <>
          {range(15).map((i) => {
            const t = ((i * 24 + turn) * Math.PI) / 180;
            const w = 0.1;
            return (
              <path
                key={i}
                d={`M${n(x)} 74L${n(x + 130 * Math.cos(t - w))} ${n(74 + 130 * Math.sin(t - w))}L${n(x + 130 * Math.cos(t + w))} ${n(74 + 130 * Math.sin(t + w))}Z`}
                fill={a}
              />
            );
          })}
          <circle cx={n(x)} cy="74" r="19" fill={b} />
        </>
      );
    },
  },
  // Flat blocks and a few quarter-circles, set like a session date.
  Jazz: {
    inks: [
      ['#0f4c81', '#f5efe0', '#f2a900', '#f5efe0'],
      ['#f3ead7', '#c8102e', '#14213d', '#14213d'],
      ['#1f3b34', '#e9b44c', '#e4d6a7', '#f1e8cf'],
    ],
    type: 'foot',
    art: (r, [, a, b]) =>
      range(12).map((i) => {
        const x = (i % 4) * 25;
        const y = Math.floor(i / 4) * 23;
        const fill = r() < 0.55 ? a : b;
        const kind = r();
        if (kind < 0.3) return null;
        if (kind < 0.55) return <rect key={i} x={x} y={y} width="25" height="23" fill={fill} />;
        if (kind < 0.8) return <path key={i} d={`M${x} ${y}h25a25 23 0 0 1-25 23z`} fill={fill} />;
        return <circle key={i} cx={x + 12.5} cy={y + 11.5} r="7.5" fill={fill} />;
      }),
  },
  // A halftone, dots swelling toward one corner.
  'Hip-Hop': {
    inks: [
      ['#e63946', '#161616', '#f1faee', '#161616'],
      ['#f6c90e', '#1f1f1f', '#d7263d', '#1f1f1f'],
      ['#232323', '#f0a202', '#f4f1ea', '#f4f1ea'],
    ],
    type: 'foot',
    art: (r, [, a, b]) => {
      const left = r() < 0.5;
      const bx = n(between(r, 24, 68));
      return (
        <>
          <rect x={bx} y="0" width="12" height="72" fill={b} />
          {range(80).map((i) => {
            const col = i % 10;
            const row = Math.floor(i / 10);
            const swell = ((left ? 9 - col : col) + row) / 16;
            return <circle key={i} cx={5 + col * 10} cy={4 + row * 9} r={n(0.6 + swell * 4)} fill={a} />;
          })}
        </>
      );
    },
  },
};

const FALLBACK: School = SCHOOLS.House!;

export default memo(function Sleeve({
  track,
  className,
  lettered = true,
}: {
  track: ObsTrack;
  className?: string;
  /** The album and artist set on the sleeve; off at thumbnail size. */
  lettered?: boolean;
}) {
  const school = (track.genre && SCHOOLS[track.genre]) || FALLBACK;
  const r = mulberry32(hashStr(`${track.album ?? track.title}·${track.artist}`));
  const inks = school.inks[Math.floor(r() * school.inks.length)]!;
  const y = school.type === 'top' ? 13 : 85;
  return (
    <svg className={className} viewBox="0 0 100 100" aria-hidden="true" focusable="false">
      <rect width="100" height="100" fill={inks[0]} />
      {school.art(r, inks)}
      {lettered && (
        <g fill={inks[3]}>
          {/* A band of the ground, so the type never lands on the picture. */}
          <rect y={school.type === 'top' ? 0 : 75} width="100" height="25" fill={inks[0]} />
          <text x="6" y={y} fontSize="10.5" className="sleeve-name">
            {track.album ?? track.title}
          </text>
          <text x="6" y={y + 8} fontSize="6" className="sleeve-by">
            {track.artist}
          </text>
        </g>
      )}
    </svg>
  );
});
