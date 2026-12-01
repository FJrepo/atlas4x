/**
 * Our own yield icons: a coloured token with a white (gold: dark) glyph, drawn from SVG path data in a
 * 24 × 24 box. The same paths draw the map pips (canvas `Path2D`) and the inspector, City View and
 * legend icons (inline SVG), so every view shows one icon per yield. No external images or fonts.
 */
import type { YieldName } from './yields';

export interface YieldGlyph {
  d: string;
  /** Holes (suitcase straps, coin ring) use the even-odd rule. */
  evenOdd?: boolean;
}

export interface YieldIcon {
  /** Token fill; also the legend and City View accent. */
  disc: string;
  /** Token rim, a darker shade of the fill. */
  rim: string;
  glyph: string;
  paths: readonly YieldGlyph[];
}

const grain = (y: number): YieldGlyph[] => [
  { d: `M11.4 ${y + 2.6}c-2.3 0-3.9-1.3-4.2-3.4 2.3 0 3.9 1.3 4.2 3.4z` },
  { d: `M12.6 ${y + 2.6}c2.3 0 3.9-1.3 4.2-3.4-2.3 0-3.9 1.3-4.2 3.4z` },
];

export const YIELD_ICONS: Readonly<Record<YieldName, YieldIcon>> = {
  // An ear of grain.
  food: {
    disc: '#5d9b2c',
    rim: '#2f5a12',
    glyph: '#ffffff',
    paths: [
      { d: 'M11.25 9h1.5v10.5h-1.5z' },
      { d: 'M12 3.6c1.5 1.2 1.5 3.6 0 4.8-1.5-1.2-1.5-3.6 0-4.8z' },
      ...grain(7.6),
      ...grain(10.6),
      ...grain(13.6),
    ],
  },
  // A hammer.
  production: {
    disc: '#c25f2b',
    rim: '#6e2f0e',
    glyph: '#ffffff',
    paths: [
      { d: 'M5.39 17.79 12.79 10.39 14.41 12.01 7.01 19.41z' },
      { d: 'M10.55 7.89 13.09 5.35 19.45 11.71 16.91 14.25z' },
    ],
  },
  // A coin.
  gold: {
    disc: '#e5b418',
    rim: '#7d5800',
    glyph: '#523400',
    paths: [
      {
        d: 'M12 4.8a7.2 7.2 0 1 1 0 14.4 7.2 7.2 0 1 1 0-14.4zM12 6.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 1 0 0-11z',
        evenOdd: true,
      },
      { d: 'M12 8.4l1.3 3.6-1.3 3.6-1.3-3.6z' },
    ],
  },
  // A laboratory flask.
  science: {
    disc: '#2e7cc4',
    rim: '#123f6c',
    glyph: '#ffffff',
    paths: [
      {
        d: 'M9.6 4.5h4.8v1.6h-.9v3.9l4.4 7.3c.6 1-.1 2.2-1.3 2.2H7.4c-1.2 0-1.9-1.2-1.3-2.2l4.4-7.3V6.1h-.9z',
      },
    ],
  },
  // A classical portico.
  culture: {
    disc: '#8853c6',
    rim: '#45226e',
    glyph: '#ffffff',
    paths: [
      { d: 'M4.8 9.6 12 5l7.2 4.6z' },
      { d: 'M6.6 10.6h2.2v5.6H6.6zM10.9 10.6h2.2v5.6h-2.2zM15.2 10.6h2.2v5.6h-2.2z' },
      { d: 'M5.2 17h13.6v1.8H5.2z' },
    ],
  },
  // A suitcase.
  tourism: {
    disc: '#cf437a',
    rim: '#6f1638',
    glyph: '#ffffff',
    paths: [
      { d: 'M9.4 5.4h5.2v3.2H13V7h-2v1.6H9.4z' },
      {
        d: 'M5.6 8.6h12.8a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H5.6a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1zM8.2 9.6v8h1.2v-8zM14.6 9.6v8h1.2v-8z',
        evenOdd: true,
      },
    ],
  },
};

/** Token geometry in the 24-unit icon box. */
export const ICON_BOX = 24;
export const DISC_RADIUS = 10;
export const RIM_WIDTH = 1.5;

/**
 * Draws one token centred at (x, y) with diameter `size` (canvas units). A thin light halo outside the
 * dark rim keeps the token legible on the night map; the rim does the same on the light map.
 */
export function drawYieldIcon(
  context: CanvasRenderingContext2D,
  name: YieldName,
  x: number,
  y: number,
  size: number,
): void {
  const icon = YIELD_ICONS[name];
  const scale = size / ICON_BOX;
  context.save();
  context.translate(x - size / 2, y - size / 2);
  context.scale(scale, scale);
  context.beginPath();
  context.arc(12, 12, DISC_RADIUS + RIM_WIDTH / 2 + 1.25, 0, Math.PI * 2);
  context.fillStyle = 'rgba(255, 255, 255, 0.88)';
  context.fill();
  context.beginPath();
  context.arc(12, 12, DISC_RADIUS, 0, Math.PI * 2);
  context.fillStyle = icon.disc;
  context.fill();
  context.lineWidth = RIM_WIDTH;
  context.strokeStyle = icon.rim;
  context.stroke();
  context.fillStyle = icon.glyph;
  for (const { d, evenOdd } of icon.paths)
    context.fill(new Path2D(d), evenOdd ? 'evenodd' : 'nonzero');
  context.restore();
}
