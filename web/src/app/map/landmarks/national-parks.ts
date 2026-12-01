import { neighbours, tileKey, vertices, type Point } from '../../core/grid/grid';
import type { MetricValue, TileIndex } from '../../core/release/release';

/** Tiles with at least this national park share get the tint, stronger with the share. */
export const PARK_TINT_FROM = 0.1;
/** The outline follows the edge of the tiles that are at least this much park. */
export const PARK_OUTLINE_FROM = 0.4;

export interface ParkArea {
  /** Tinted tiles and their share (0–1). */
  tint: { tile: number; share: number }[];
  /** Outline segments along the hex edges, in EPSG:3035 metres, with the park tile they belong to. */
  outline: ParkEdge[];
}

/** The park area from the published per-tile national park share (`protected.nationalpark`). */
export function parkArea(
  values: readonly MetricValue[],
  tiles: TileIndex,
  fog: readonly boolean[] = [],
): ParkArea {
  const tint: ParkArea['tint'] = [];
  const core = new Set<number>();
  values.forEach((value, tile) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || fog[tile]) return;
    const share = Math.min(1, value);
    if (share >= PARK_TINT_FROM) tint.push({ tile, share });
    if (share >= PARK_OUTLINE_FROM) core.add(tile);
  });
  return { tint, outline: perimeter(core, tiles) };
}

export interface ParkEdge {
  tile: number;
  from: Point;
  to: Point;
}

/** Hex edges between a tile of the set and a tile outside it (or beyond the release). */
export function perimeter(set: ReadonlySet<number>, tiles: TileIndex): ParkEdge[] {
  const edges: ParkEdge[] = [];
  for (const tile of set) {
    const q = tiles.q[tile];
    const r = tiles.r[tile];
    const corners = vertices(q, r);
    neighbours(q, r).forEach((other, direction) => {
      const next = tiles.byKey.get(tileKey(other.q, other.r));
      if (next !== undefined && set.has(next)) return;
      // Direction d (E, NE, NW, W, SW, SE) shares the edge from vertex (1 - d) mod 6 to the next.
      const vertex = (7 - direction) % 6;
      edges.push({ tile, from: corners[vertex], to: corners[(vertex + 1) % 6] });
    });
  }
  return edges;
}
