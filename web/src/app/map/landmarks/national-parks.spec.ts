import { tileKey, vertices, type Point } from '../../core/grid/grid';
import type { TileIndex } from '../../core/release/release';
import { PARK_OUTLINE_FROM, PARK_TINT_FROM, parkArea, perimeter } from './national-parks';

function index(axial: [number, number][]): TileIndex {
  return {
    count: axial.length,
    q: Int32Array.from(axial.map(([q]) => q)),
    r: Int32Array.from(axial.map(([, r]) => r)),
    byKey: new Map(axial.map(([q, r], tile) => [tileKey(q, r), tile])),
  } as unknown as TileIndex;
}

const key = ([x, y]: Point) => `${x.toFixed(3)},${y.toFixed(3)}`;

describe('national park area', () => {
  // A row of three tiles and one detached tile.
  const tiles = index([
    [0, 0],
    [1, 0],
    [2, 0],
    [10, 10],
  ]);

  it('tints from the tint threshold and outlines the tiles that are mostly park', () => {
    const area = parkArea([0.05, PARK_TINT_FROM, 0.9, PARK_OUTLINE_FROM], tiles);
    expect(area.tint.map(({ tile }) => tile)).toEqual([1, 2, 3]);
    expect(new Set(area.outline.map(({ tile }) => tile))).toEqual(new Set([2, 3]));
  });

  it('skips fog tiles, missing values and caps the share at 1', () => {
    const area = parkArea([null, 'x', 1.4, 1], tiles, [false, false, false, true]);
    expect(area.tint).toEqual([{ tile: 2, share: 1 }]);
  });

  it('draws six edges around a single tile and none between neighbours', () => {
    expect(perimeter(new Set([3]), tiles)).toHaveLength(6);
    const pair = perimeter(new Set([0, 1]), tiles);
    expect(pair).toHaveLength(10);
    // The shared edge of (0,0) and (1,0) is its east edge: both vertices are absent from the outline.
    const [, east1, east2] = vertices(0, 0);
    const shared = new Set([key(east1), key(east2)]);
    expect(pair.some(({ from, to }) => shared.has(key(from)) && shared.has(key(to)))).toBe(false);
    // Every edge joins two vertices of its own tile.
    for (const { tile, from, to } of pair) {
      const corners = new Set(vertices(tiles.q[tile], tiles.r[tile]).map(key));
      expect(corners.has(key(from)) && corners.has(key(to))).toBe(true);
    }
  });
});
