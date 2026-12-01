import {
  fog,
  hexColor,
  latticeFill,
  NO_VALUE,
  NO_VALUE_HATCH,
  OUTSIDE,
  rgb,
  SELECTION,
  TILE_OUTLINE,
} from './palette';

export type ThemeId = 'light' | 'dark';

/** Web map colours and neighbour treatment. See docs/map-palettes.md. */
export interface MapTheme {
  id: ThemeId;
  background: string;
  noValue: string;
  hatch: string;
  outside: string;
  outline: { color: string; alpha: number };
  selection: string;
  selectionCasing: string;
  /** Neighbour / outside-coverage transform for value colours. */
  fog(color: string): string;
  /** Fill of the decorative lattice beyond the release, from the lens's outside colour. */
  lattice(outside: string): number[];
  /**
   * Clear colour of the canvas, seen only in subpixel joints inside the opaque release cutout. It must
   * be distinct from the exterior ground and grid (the edge tests count it).
   */
  latticeSeam(fill: readonly number[]): string;
  /** Place labels: text, halo and dots. */
  labelInk: string;
  labelHalo: string;
  lakeFill: string;
  lakeMuted: string;
  lakeInk: string;
  reedBank: string;
  /** Town banners. */
  bannerPlate: string;
  bannerInk: string;
  bannerRule: string;
  badgeFill: string;
  badgeInk: string;
  chipFill: string;
  chipInk: string;
  /** Unit outline of Explorer and City View selections. */
  unitFill: { color: number; alpha: number };
  unitStroke: number;
  /** National parks: area tint (alpha scales with the tile's park share), outline and name. */
  park: {
    fill: number;
    fillAlpha: number;
    bandAlpha: number;
    line: number;
    lineAlpha: number;
    ink: string;
    halo: string;
  };
  /** Ring under a hovered or selected landmark sprite. */
  landmarkRing: number;
}

// The web basemap blends neighbours into the surrounding lattice in both themes.
const NIGHT_LATTICE = '#253244';
const NIGHT_FOG_BASE = [30, 42, 58] as const;
const NIGHT_FOG_SPAN = 0.12;

function lightMapFog(color: string): string {
  const tint = rgb(fog(color));
  const fill = latticeFill(OUTSIDE);
  const [r, g, b] = fill.map((c, i) => Math.round(c + 0.24 * (tint[i] - c)));
  return hexColor(r, g, b);
}

export function nightFog(color: string): string {
  const [r, g, b] = rgb(color);
  const luma = 0.299 * r + 0.587 * g + 0.114 * b;
  const [red, green, blue] = [r, g, b].map((value, channel) =>
    Math.round(NIGHT_FOG_BASE[channel] + NIGHT_FOG_SPAN * (0.35 * value + 0.65 * luma)),
  );
  return hexColor(red, green, blue);
}

export const LIGHT_THEME: MapTheme = {
  id: 'light',
  background: '#f4f6f8',
  noValue: NO_VALUE,
  hatch: NO_VALUE_HATCH,
  outside: OUTSIDE,
  outline: TILE_OUTLINE,
  selection: SELECTION,
  selectionCasing: '#fffef9',
  fog: lightMapFog,
  lattice: (outside) => latticeFill(outside),
  latticeSeam: () => '#b3b2b6',
  labelInk: '#182e26',
  labelHalo: '#fffef9',
  lakeFill: '#387f97',
  lakeMuted: '#668c94',
  reedBank: '#b4b789',
  lakeInk: '#123e64',
  bannerPlate: 'rgba(24, 46, 38, 0.9)',
  bannerInk: '#fbf7e8',
  bannerRule: '#d9c48a',
  badgeFill: '#2e7d6b',
  badgeInk: '#ffffff',
  chipFill: 'rgba(255, 254, 249, 0.94)',
  chipInk: '#182e26',
  unitFill: { color: 0x75c8ff, alpha: 0.28 },
  unitStroke: 0x075c9c,
  park: {
    fill: 0x2f9a58,
    fillAlpha: 0.12,
    bandAlpha: 0.42,
    line: 0x1a6b3c,
    lineAlpha: 0.85,
    ink: '#165c33',
    halo: '#fffef9',
  },
  landmarkRing: 0x075c9c,
};

export const DARK_THEME: MapTheme = {
  id: 'dark',
  background: '#0f1b2d',
  noValue: '#3a4352',
  hatch: '#8692a5',
  outside: '#0a1322',
  outline: { color: '#04070d', alpha: 0.5 },
  selection: '#ff5fa8',
  selectionCasing: '#0b1424',
  fog: nightFog,
  lattice: () => rgb(NIGHT_LATTICE),
  // A muted clear colour keeps isolated raster gaps quiet within the opaque release cutout.
  latticeSeam: () => '#172234',
  labelInk: '#eef2f7',
  labelHalo: '#0b1424',
  lakeFill: '#376b83',
  lakeMuted: '#466c79',
  reedBank: '#a4a679',
  lakeInk: '#e1f1ff',
  bannerPlate: 'rgba(10, 19, 34, 0.9)',
  bannerInk: '#f3ecd7',
  bannerRule: '#c9a85a',
  badgeFill: '#17766e',
  badgeInk: '#ffffff',
  chipFill: 'rgba(16, 28, 46, 0.92)',
  chipInk: '#e7edf5',
  unitFill: { color: 0x7fd3ff, alpha: 0.24 },
  unitStroke: 0x9fe0ff,
  park: {
    fill: 0x6fe0a0,
    fillAlpha: 0.1,
    bandAlpha: 0.4,
    line: 0x8cf0b6,
    lineAlpha: 0.8,
    ink: '#b4f5cd',
    halo: '#0b1424',
  },
  landmarkRing: 0xffe6a0,
};

export const mapTheme = (id: ThemeId): MapTheme => (id === 'dark' ? DARK_THEME : LIGHT_THEME);

/** WCAG relative luminance of an sRGB colour. */
export function luminance(color: string): number {
  const [r, g, b] = rgb(color).map((channel) => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two colours (1..21). */
export function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}
