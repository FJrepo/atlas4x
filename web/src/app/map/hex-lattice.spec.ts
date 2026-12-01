import { describe, expect, it } from 'vitest';
import { center, tileKey, vertices } from '../core/grid/grid';
import { HexLattice, opaqueInterior } from './hex-lattice';
import { marginGeometry } from './release-margin';
import { coverageBounds } from './map-fit';
import { OUTSIDE } from './palette';
import { mapBounds, mapPoint } from './viewport-camera';

describe('decorative margin', () => {
  it('shares a continuous gradient through exposed sides, including hole edges', () => {
    const cells = [
      [-1, -1],
      [0, -1],
      [1, -1],
      [-1, 0],
      [1, 0],
      [-1, 1],
      [0, 1],
      [1, 1],
    ];
    const q = Int32Array.from(cells.map(([x]) => x)),
      r = Int32Array.from(cells.map(([, y]) => y));
    const byKey = new Map(cells.map(([x, y], i) => [tileKey(x, y), i]));
    const geometry = marginGeometry(
      { q, r, byKey },
      cells.map(() => true),
    );
    const positions = geometry.getBuffer('aPosition').data;
    const distances = geometry.getBuffer('aDistance').data;
    const samples = new Map<string, number>();
    const key = (x: number, y: number) => [x.toFixed(4), y.toFixed(4)].join(',');
    for (let i = 0; i < positions.length; i += 2) {
      const at = key(positions[i], positions[i + 1]);
      expect(samples.has(at)).toBe(false); // Adjacent hexes use the exact same corner index.
      samples.set(at, distances[i / 2]);
    }
    for (const [x, y] of vertices(0, 0)) expect(samples.get(key(...mapPoint(x, y)))).toBe(0);
    expect(samples.get(key(...mapPoint(...center(0, 0))))).toBe(0.5);
    expect(samples.get(key(...mapPoint(...center(1, 0))))).toBe(-0.5);
    expect(samples.get(key(...mapPoint(...center(3, 0))))).toBe(1.5);
    expect(samples.get(key(...mapPoint(...center(9, 0))))).toBe(7.5);
    expect(samples.has(key(...mapPoint(...center(10, 0))))).toBe(false);
    expect(geometry.getIndex().data).toBeInstanceOf(Uint16Array);
    geometry.destroy(true);
  });

  it('draws the inside fade only on fog cells', () => {
    const q = new Int32Array([0, 1, 2]);
    const r = new Int32Array(3);
    const byKey = new Map(Array.from(q, (x, i) => [tileKey(x, 0), i]));
    const geometry = marginGeometry({ q, r, byKey }, [true, false, true]);
    const positions = geometry.getBuffer('aPosition').data;
    const distances = geometry.getBuffer('aDistance').data;
    for (let tile = 0; tile < q.length; tile++) {
      const [x, y] = mapPoint(...center(q[tile], r[tile]));
      const index = distances.findIndex(
        (_, i) => positions[i * 2] === x && positions[i * 2 + 1] === y,
      );
      if (tile === 1) expect(index).toBe(-1);
      else expect(distances[index]).toBe(-0.5);
    }
    geometry.destroy(true);
  });

  it('skips drawing behind an opaque interior using four backdrop rectangles', () => {
    const lattice = new HexLattice();
    lattice.setPalette(OUTSIDE);
    lattice.setCoveredArea({ left: 2, right: 6, top: 2, bottom: 8 });
    lattice.cover(100, 100, 0, 0, 10);
    expect(lattice.children.map(({ x, y, width, height }) => [x, y, width, height])).toEqual([
      [0, 0, 100, 20],
      [0, 80, 100, 20],
      [0, 20, 20, 60],
      [60, 20, 40, 60],
    ]);
    expect(new Set(lattice.children.map(({ texture }) => texture)).size).toBe(1);
    lattice.destroy();
  });

  it('keeps the lattice under release holes', () => {
    const tiles = (omitMiddle: boolean) => {
      const q = [];
      const r = [];
      for (let row = -3; row <= 3; row++) {
        for (let column = -3; column <= 3; column++) {
          if (omitMiddle && row === 0 && column === 0) continue;
          q.push(column - Math.floor(row / 2));
          r.push(row);
        }
      }
      return { q: Int32Array.from(q), r: Int32Array.from(r) };
    };
    const full = tiles(false);
    const bounds = mapBounds(coverageBounds(full)!);
    expect(opaqueInterior(full, bounds)).toBeDefined();
    expect(opaqueInterior(tiles(true), bounds)).toBeUndefined();
  });
});
