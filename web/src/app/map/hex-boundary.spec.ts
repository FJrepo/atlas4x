import { neighbour, DIRECTIONS, tileKey } from '../core/grid/grid';
import { hexBoundary } from './hex-boundary';

function tileIndex(coordinates: readonly { q: number; r: number }[]) {
  return {
    q: Int32Array.from(coordinates, ({ q }) => q),
    r: Int32Array.from(coordinates, ({ r }) => r),
    byKey: new Map(coordinates.map(({ q, r }, i) => [tileKey(q, r), i])),
  };
}

it('joins neighbouring hexes into a closed ring without their common edge', () => {
  const tiles = tileIndex([
    { q: -3, r: 4 },
    { q: -2, r: 4 },
  ]);
  const [ring, ...remaining] = hexBoundary([1, 0, 1], tiles);
  expect(remaining).toHaveLength(0);
  expect(ring).toHaveLength(10);
  expect(new Set(ring.map((point) => point.join(','))).size).toBe(10);
});

it('includes holes and detached parts in the selected tile union', () => {
  const tiles = tileIndex([
    ...DIRECTIONS.map((direction) => neighbour(0, 0, direction)),
    { q: 4, r: 2 },
    { q: 0, r: 0 },
  ]);
  const rings = hexBoundary([0, 1, 2, 3, 4, 5, 6], tiles);
  expect(rings.map((ring) => ring.length).sort((a, b) => a - b)).toEqual([6, 6, 18]);
  const signedAreas = rings.map((ring) =>
    ring.reduce((sum, [x, y], i) => {
      const [nextX, nextY] = ring[(i + 1) % ring.length];
      return sum + x * nextY - y * nextX;
    }, 0),
  );
  expect(signedAreas.filter((area) => area > 0)).toHaveLength(1);
});
