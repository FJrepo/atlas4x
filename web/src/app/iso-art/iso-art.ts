/**
 * The isotype figure atlas (`src/assets/iso-art/`, made by `tools/iso-art/build.py`): manifest types,
 * tier choice and the sprite rectangle of a figure, ready for a CSS background or a canvas draw.
 *
 * Every tier page holds three layer bands with the same packing: `colour` (ready to draw),
 * `neutral` (accent parts grey) and `accent` (grey shading, alpha = accent coverage). To recolour a
 * figure, draw `neutral`, then `accent` multiplied by the category colour (see tools/iso-art/README.md).
 */

/** Where the atlas is served (needs an `angular.json` assets entry for `src/assets/iso-art/`). */
export const ISO_ART_DIR = 'assets/iso-art/';
export const ISO_ART_MANIFEST = 'iso-art.json';

export type IsoLayer = 'colour' | 'neutral' | 'accent';
export type IsoGroup = 'occupation' | 'generation' | 'education' | 'commute' | 'origin';

export interface IsoLabel {
  de: string;
  en: string;
}

export interface IsoTier {
  image: string;
  width: number;
  height: number;
  bytes: number;
  /** Every cell of the tier is exactly this many px tall. */
  cellHeight: number;
  /** Row (px from the cell top) where figures stand on the ground. */
  baseline: number;
  /** y offset of each layer band in the page. */
  layers: Record<IsoLayer, number>;
}

export interface IsoFigure {
  group: IsoGroup;
  /** Default accent colour (sRGB hex) used by the `colour` layer. */
  accent: string;
  label: IsoLabel;
  /** Per tier: [x, y, w, h] in the layer band. */
  tiers: Record<string, [number, number, number, number]>;
}

export interface IsoManifest {
  formatVersion: 1;
  tiers: Record<string, IsoTier>;
  groups: Record<IsoGroup, { accent: string | null; label: IsoLabel; figures: string[] }>;
  figures: Record<string, IsoFigure>;
}

/** The sprite of one figure in one layer, in page pixels plus the CSS scale to draw it at. */
export interface IsoSprite {
  image: string;
  tier: number;
  x: number;
  y: number;
  w: number;
  h: number;
  pageWidth: number;
  pageHeight: number;
  /** CSS px per page px. */
  scale: number;
}

export function isoTiers(manifest: IsoManifest): number[] {
  return Object.keys(manifest.tiers)
    .map(Number)
    .sort((a, b) => a - b);
}

/** The smallest tier at least as tall as the figure in device pixels, else the largest. */
export function pickIsoTier(manifest: IsoManifest, cssHeight: number, dpr = 1): number {
  const tiers = isoTiers(manifest);
  const need = cssHeight * dpr - 0.01;
  return tiers.find((t) => t >= need) ?? tiers[tiers.length - 1];
}

export function isoSprite(
  manifest: IsoManifest,
  key: string,
  layer: IsoLayer,
  cssHeight: number,
  dpr = 1,
): IsoSprite | null {
  const figure = manifest.figures[key];
  if (!figure) return null;
  const tier = pickIsoTier(manifest, cssHeight, dpr);
  const page = manifest.tiers[String(tier)];
  const [x, y, w, h] = figure.tiers[String(tier)];
  return {
    image: ISO_ART_DIR + page.image,
    tier,
    x,
    y: y + page.layers[layer],
    w,
    h,
    pageWidth: page.width,
    pageHeight: page.height,
    scale: cssHeight / page.cellHeight,
  };
}

/** CSS for an element showing the sprite (also usable as a mask: replace `background` by `mask`). */
export function isoSpriteStyle(s: IsoSprite): Record<string, string> {
  const px = (v: number) => `${+(v * s.scale).toFixed(3)}px`;
  return {
    width: px(s.w),
    height: px(s.h),
    'background-image': `url(${s.image})`,
    'background-size': `${px(s.pageWidth)} ${px(s.pageHeight)}`,
    'background-position': `${px(-s.x)} ${px(-s.y)}`,
    'background-repeat': 'no-repeat',
  };
}

export function isIsoManifest(value: unknown): value is IsoManifest {
  const m = value as IsoManifest;
  return (
    !!m &&
    m.formatVersion === 1 &&
    typeof m.tiers === 'object' &&
    typeof m.figures === 'object' &&
    typeof m.groups === 'object'
  );
}
