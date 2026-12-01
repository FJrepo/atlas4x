/** Town banner constants and geometry, kept free of Pixi so the app shell can import them. */

/** Town banners replace plain labels once hexes are at least this wide (CSS px). */
export const BANNER_MIN_HEX_PX = 9;
/** Key-value chips under the banners appear once hexes are at least this wide (CSS px). */
export const CHIP_MIN_HEX_PX = 44;
export const CHIP_HEIGHT = 17;
export const CHIP_GAP = 3;

export function hasBannerChips(tier: number): boolean {
  return tier === 1 || tier === 2;
}

export type ChipIcon = 'jobs' | 'tertiary';
export interface LabelChip {
  icon: ChipIcon;
  text: string;
}

/** Banner geometry in CSS pixels: badge and name on a plate, an optional row of chips below. */
export function bannerSize(
  nameWidth: number,
  badgeWidth: number,
  height: number,
  chipWidths: readonly number[] = [],
): { width: number; height: number } {
  const plate = badgeWidth + nameWidth + 16;
  const chips = chipWidths.length
    ? badgeWidth / 2 +
      4 +
      chipWidths.reduce((sum, width) => sum + width, 0) +
      CHIP_GAP * (chipWidths.length - 1)
    : 0;
  return {
    width: Math.ceil(Math.max(plate, chips)) + 2,
    height: height + (chipWidths.length ? CHIP_HEIGHT + CHIP_GAP : 0) + 2,
  };
}
