import { RADIUS, ROW_SPACING, WIDTH, tileKey, type Bbox } from '../core/grid/grid';
import type { TileIndex } from '../core/release/release';

/** Every hex touched by a rectangular label must have domestic coverage, including narrow fog tips. */
export function coveredLabel(
  [west, south, east, north]: Bbox,
  tiles: Pick<TileIndex, 'byKey'>,
  fog: readonly boolean[],
): boolean {
  const first = Math.ceil((south - RADIUS) / ROW_SPACING);
  const last = Math.floor((north + RADIUS) / ROW_SPACING);
  for (let r = first; r <= last; r++) {
    const y = r * ROW_SPACING;
    const dy = Math.max(south - y, y - north, 0);
    const half = Math.min(WIDTH / 2, Math.sqrt(3) * (RADIUS - dy));
    const start = Math.ceil((west - half) / WIDTH - r / 2);
    const end = Math.floor((east + half) / WIDTH - r / 2);
    for (let q = start; q <= end; q++) {
      const i = tiles.byKey.get(tileKey(q, r));
      if (i === undefined || fog[i]) return false;
    }
  }
  return true;
}
