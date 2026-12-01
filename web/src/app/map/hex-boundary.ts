import { neighbours, RADIUS, tileKey, WIDTH, type Point } from '../core/grid/grid';
import type { TileIndex } from '../core/release/release';

// Integer vertex coordinates in half-widths and half-radii. Shared corners have identical keys.
const CORNERS: readonly Point[] = [
  [0, 2],
  [1, 1],
  [1, -1],
  [0, -2],
  [-1, -1],
  [-1, 1],
];

/** Closed rings of a tile union, in EPSG:3035 metres. Includes holes and disconnected components. */
export function hexBoundary(
  indices: readonly number[],
  { q, r, byKey }: Pick<TileIndex, 'q' | 'r' | 'byKey'>,
): Point[][] {
  const selected = new Set(indices);
  const edges = new Map<string, { point: Point; next: string }>();
  for (const tile of selected) {
    const x = 2 * q[tile] + r[tile];
    const y = 3 * r[tile];
    neighbours(q[tile], r[tile]).forEach((other, direction) => {
      const adjacent = byKey.get(tileKey(other.q, other.r));
      if (adjacent !== undefined && selected.has(adjacent)) return;
      // In E, NE, NW, W, SW, SE order, each edge starts at vertex (1 - direction) mod 6.
      const corner = (7 - direction) % 6;
      const [dx, dy] = CORNERS[corner];
      const [nx, ny] = CORNERS[(corner + 1) % 6];
      edges.set(tileKey(x + dx, y + dy), {
        point: [(x + dx) * (WIDTH / 2), (y + dy) * (RADIUS / 2)],
        next: tileKey(x + nx, y + ny),
      });
    });
  }

  const rings: Point[][] = [];
  for (const start of edges.keys()) {
    const ring: Point[] = [];
    let key = start;
    do {
      const { point, next } = edges.get(key)!;
      ring.push(point);
      edges.delete(key);
      key = next;
    } while (key !== start);
    rings.push(ring);
  }
  return rings;
}
