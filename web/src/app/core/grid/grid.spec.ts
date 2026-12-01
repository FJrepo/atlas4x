import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  DIRECTIONS,
  GRID_ID,
  HEX_AREA_M2,
  RADIUS,
  ROW_SPACING,
  TIE_TOLERANCE_METRES,
  WIDTH,
  canonicalEdge,
  center,
  edgeEndpoints,
  hexAt,
  neighbours,
  tileKey,
  vertices,
  type Axial,
  type CanonicalDirection,
  type Direction,
  type Point,
} from './grid';

const ax = (q: number, r: number): Axial => ({ q, r });

describe('eu3035-hex5k-v1', () => {
  it('projects centres and round-trips signed axial coordinates', () => {
    expect(center(0, 0)).toEqual([0, 0]);
    expect(center(2, 3)).toEqual([17_500, 3 * ROW_SPACING]);
    expect(center(-2, -3)).toEqual([-17_500, -3 * ROW_SPACING]);
    for (const [q, r] of [
      [0, 0],
      [520, 610],
      [-17, -5],
      [-8, 5],
      [12, -20],
    ]) {
      expect(hexAt(...center(q, r))).toEqual(ax(q, r));
    }
  });

  it('steps E, NE, NW, W, SW, SE in order', () => {
    expect(neighbours(-2, -3)).toEqual([
      ax(-1, -3),
      ax(-2, -2),
      ax(-3, -2),
      ax(-3, -3),
      ax(-2, -4),
      ax(-1, -4),
    ]);
  });

  it('lists vertices clockwise from north around the projected centre', () => {
    const [x, y] = center(-2, -3);
    vertices(-2, -3).forEach(([vx, vy], index) => {
      const theta = ((90 - 60 * index) * Math.PI) / 180;
      expect(vx - x).toBeCloseTo(RADIUS * Math.cos(theta), 9);
      expect(vy - y).toBeCloseTo(RADIUS * Math.sin(theta), 9);
    });
  });

  it('canonicalizes all edges to E, NE or NW on the correct tile', () => {
    expect(DIRECTIONS.map((dir) => canonicalEdge(-2, -3, dir))).toEqual([
      { q: -2, r: -3, dir: 'E' },
      { q: -2, r: -3, dir: 'NE' },
      { q: -2, r: -3, dir: 'NW' },
      { q: -3, r: -3, dir: 'E' },
      { q: -2, r: -4, dir: 'NE' },
      { q: -1, r: -4, dir: 'NW' },
    ]);
  });

  it('returns identical endpoints for both representations of each shared edge', () => {
    neighbours(-2, -3).forEach(({ q, r }, index) => {
      expect(edgeEndpoints(-2, -3, DIRECTIONS[index])).toEqual(
        edgeEndpoints(q, r, DIRECTIONS[(index + 3) % 6]),
      );
    });
  });

  it.each([
    [0, 0],
    [-7, -4],
    [520, 610],
  ])('breaks all six edge ties at (%s, %s)', (q, r) => {
    const [x, y] = center(q, r);
    const expected = [ax(q + 1, r), ax(q, r + 1), ax(q, r), ax(q, r), ax(q, r), ax(q + 1, r - 1)];
    neighbours(q, r).forEach(({ q: nq, r: nr }, index) => {
      const [nx, ny] = center(nq, nr);
      expect(hexAt((x + nx) / 2, (y + ny) / 2)).toEqual(expected[index]);
    });
  });

  it.each([
    [0, 0],
    [-7, -4],
    [520, 610],
  ])('breaks all six vertex ties at (%s, %s)', (q, r) => {
    expect(vertices(q, r).map(([x, y]) => hexAt(x, y))).toEqual([
      ax(q, r + 1),
      ax(q + 1, r),
      ax(q + 1, r),
      ax(q + 1, r - 1),
      ax(q, r),
      ax(q, r),
    ]);
  });

  it('measures the tolerance in metres of distance and prefers the nearest centre beyond it', () => {
    expect(hexAt(WIDTH / 2 - 0.49e-6, 0)).toEqual(ax(1, 0));
    expect(hexAt(WIDTH / 2 - 0.51e-6, 0)).toEqual(ax(0, 0));
    expect(hexAt(-WIDTH / 2 - 0.51e-6, -1)).toEqual(ax(-1, 0));
  });
});

const configuredVectors = process.env['ATLAS_GRID_VECTORS'];
const vectorsPath = resolve(configuredVectors ?? '../fixtures/grid/eu3035-hex5k-v1.vectors.json');

interface GridVectors {
  schema: string;
  grid: {
    id: string;
    widthMeters: number;
    edgeLength: number;
    rowSpacing: number;
    cellArea: number;
    tieToleranceMeters: number;
  };
  points: (Axial & { kind: string; x: number; y: number })[];
  hexes: (Axial & {
    key: string;
    center: Point;
    vertices: Point[];
    neighbours: [q: number, r: number][];
    edges: {
      dir: Direction;
      tile: [q: number, r: number];
      canonicalDir: CanonicalDirection;
      endpoints: Point[];
    }[];
  })[];
}

it.skipIf(!configuredVectors && !existsSync(vectorsPath))(
  'matches the Java grid vectors exactly',
  () => {
    const vectors = JSON.parse(readFileSync(vectorsPath, 'utf8')) as GridVectors;
    expect(vectors.schema).toBe('atlas4x-grid-vectors/1');
    expect(vectors.grid).toMatchObject({
      id: GRID_ID,
      widthMeters: WIDTH,
      edgeLength: RADIUS,
      rowSpacing: ROW_SPACING,
      cellArea: HEX_AREA_M2,
      tieToleranceMeters: TIE_TOLERANCE_METRES,
    });
    expect(vectors.points.length).toBeGreaterThan(0);
    expect(vectors.hexes.length).toBeGreaterThan(0);
    for (const { kind, x, y, q, r } of vectors.points) expect(hexAt(x, y), kind).toEqual(ax(q, r));
    for (const hex of vectors.hexes) {
      const { q, r } = hex;
      expect(tileKey(q, r)).toBe(hex.key);
      expect(center(q, r)).toEqual(hex.center);
      expect(vertices(q, r)).toEqual(hex.vertices);
      expect(neighbours(q, r)).toEqual(hex.neighbours.map(([nq, nr]) => ax(nq, nr)));
      expect(hex.edges.map((edge) => edge.dir)).toEqual(DIRECTIONS);
      for (const { dir, tile, canonicalDir, endpoints } of hex.edges) {
        expect(canonicalEdge(q, r, dir)).toEqual({ ...ax(...tile), dir: canonicalDir });
        expect(edgeEndpoints(q, r, dir)).toEqual(endpoints);
      }
    }
  },
);
