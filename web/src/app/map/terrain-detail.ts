/** Zoom thresholds of the terrain art, kept apart from the drawing code so the app shell stays small. */

/** Request the atlas manifest while approaching visible art. */
export const ART_PREFETCH_ZOOM = 12;

/** Base art fades in from this hex width (CSS px per hex) ... */
export const ART_MIN_ZOOM = 18;
/** ... and is fully opaque from this width. */
export const ART_FULL_ZOOM = 26;
/** Trees and settlement blocks need larger hexes. */
export const DETAIL_MIN_ZOOM = 30;
export const DETAIL_FULL_ZOOM = 40;

/** Hex width at which close place labels and the Population terrain backing begin. */
export const CLOSE_LABEL_MIN_HEX_PX = 90;

/** Forest share lower bounds for 1, 2 or 3 tree clusters. */
export const TREE_LEVELS = [0.2, 0.45, 0.7] as const;
/** Built-up share lower bounds for hamlet, town and city blocks. */
export const SETTLEMENT_LEVELS = [0.03, 0.07, 0.15] as const;

function level(value: unknown, bounds: readonly number[]): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  let result = 0;
  bounds.forEach((bound, index) => {
    if (value >= bound) result = index + 1;
  });
  return result;
}

export const treeLevel = (forestShare: unknown) => level(forestShare, TREE_LEVELS);
export const settlementLevel = (builtShare: unknown) => level(builtShare, SETTLEMENT_LEVELS);
