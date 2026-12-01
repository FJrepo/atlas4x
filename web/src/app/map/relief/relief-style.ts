import type { ThemeId } from '../map-theme';

/**
 * Relief presentation per theme (docs/map-palettes.md, "Relief"). Kept free of Pixi so the scene can use
 * it without loading the relief module.
 */

export type ReliefPresetChoice = 'night' | 'day' | 'evening';

/** The light of each theme: cool north-west moonlight on the night map, warm daylight on the light map. */
export const THEME_LIGHT: Readonly<Record<ThemeId, ReliefPresetChoice>> = {
  dark: 'night',
  light: 'day',
};

/** In-hex strength at full zoom and the light relief under the fog ring and the outside lattice. */
export const RELIEF_STRENGTHS: Readonly<Record<ThemeId, { inside: number; outside: number }>> = {
  dark: { inside: 0.85, outside: 0.3 },
  light: { inside: 0.75, outside: 0.26 },
};

/**
 * Data lenses encode values in lightness, so the in-hex relief is weaker there than on the terrain lens.
 */
export const RELIEF_DATA_LENS_WEIGHT = 0.4;

export const RELIEF_STORAGE_KEY = 'atlas4x.relief';
