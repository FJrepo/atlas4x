export const GRID_ID = 'eu3035-hex5k-v1';
export const WIDTH = 5000;
const ORIGIN_X = 0;
const ORIGIN_Y = 0;
export const RADIUS = WIDTH / Math.sqrt(3);
export const ROW_SPACING = 1.5 * RADIUS;
export const HEX_AREA_M2 = (WIDTH * WIDTH * Math.sqrt(3)) / 2;
export const HEX_AREA_KM2 = HEX_AREA_M2 / 1_000_000;
export const TIE_TOLERANCE_METRES = 1e-6;

export type Point = readonly [x: number, y: number];
export type Bbox = readonly [minX: number, minY: number, maxX: number, maxY: number];
export interface Axial {
  readonly q: number;
  readonly r: number;
}

export const DIRECTIONS = ['E', 'NE', 'NW', 'W', 'SW', 'SE'] as const;
export type Direction = (typeof DIRECTIONS)[number];
export type CanonicalDirection = 'E' | 'NE' | 'NW';

const DELTAS: Readonly<Record<Direction, Axial>> = {
  E: { q: 1, r: 0 },
  NE: { q: 0, r: 1 },
  NW: { q: -1, r: 1 },
  W: { q: -1, r: 0 },
  SW: { q: 0, r: -1 },
  SE: { q: 1, r: -1 },
};
const VERTEX_OFFSETS: readonly Point[] = [
  [0, RADIUS],
  [WIDTH / 2, RADIUS / 2],
  [WIDTH / 2, -RADIUS / 2],
  [0, -RADIUS],
  [-WIDTH / 2, -RADIUS / 2],
  [-WIDTH / 2, RADIUS / 2],
];

export const isInt32 = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= -2_147_483_648 &&
  value <= 2_147_483_647;

export const tileKey = (q: number, r: number): string => `${q}_${r}`;

export function center(q: number, r: number): Point {
  return [ORIGIN_X + WIDTH * (q + r / 2), ORIGIN_Y + ROW_SPACING * r];
}

export function neighbour(q: number, r: number, direction: Direction): Axial {
  const delta = DELTAS[direction];
  return { q: q + delta.q, r: r + delta.r };
}

export function neighbours(q: number, r: number): Axial[] {
  return DIRECTIONS.map((direction) => neighbour(q, r, direction));
}

export function vertices(q: number, r: number): Point[] {
  const [x, y] = center(q, r);
  return VERTEX_OFFSETS.map(([dx, dy]) => [x + dx, y + dy]);
}

export function canonicalEdge(
  q: number,
  r: number,
  dir: Direction,
): Axial & { dir: CanonicalDirection } {
  switch (dir) {
    case 'W':
      return { ...neighbour(q, r, dir), dir: 'E' };
    case 'SW':
      return { ...neighbour(q, r, dir), dir: 'NE' };
    case 'SE':
      return { ...neighbour(q, r, dir), dir: 'NW' };
    default:
      return { q, r, dir };
  }
}

const EDGE_VERTEX_INDEX: Readonly<Record<CanonicalDirection, readonly [number, number]>> = {
  E: [1, 2],
  NE: [0, 1],
  NW: [5, 0],
};

export function edgeEndpoints(q: number, r: number, direction: Direction): [Point, Point] {
  const edge = canonicalEdge(q, r, direction);
  const [a, b] = EDGE_VERTEX_INDEX[edge.dir];
  const corners = vertices(edge.q, edge.r);
  return [corners[a], corners[b]];
}

export function hexAt(x: number, y: number): Axial {
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new RangeError('Grid point must be finite');
  const fractionalR = (y - ORIGIN_Y) / ROW_SPACING;
  const fractionalQ = (x - ORIGIN_X) / WIDTH - fractionalR / 2;
  const fractionalS = -fractionalQ - fractionalR;
  let q = Math.round(fractionalQ);
  let r = Math.round(fractionalR);
  const s = Math.round(fractionalS);
  const dq = Math.abs(q - fractionalQ);
  const dr = Math.abs(r - fractionalR);
  const ds = Math.abs(s - fractionalS);
  if (dq > dr && dq > ds) {
    q = -r - s;
  } else if (dr > ds) {
    r = -q - s;
  }

  // Cube rounding finds a nearest centre. Its neighbours include all candidates
  // within the absolute distance tolerance at a shared edge or vertex.
  const candidates = [{ q, r }, ...neighbours(q, r)];
  const distances = candidates.map((tile) => {
    const [cx, cy] = center(tile.q, tile.r);
    const dx = x - cx;
    const dy = y - cy;
    return Math.sqrt(dx * dx + dy * dy);
  });
  const minimum = Math.min(...distances);
  let result = candidates[distances.indexOf(minimum)];
  candidates.forEach((tile, index) => {
    if (
      distances[index] - minimum <= TIE_TOLERANCE_METRES &&
      (tile.q > result.q || (tile.q === result.q && tile.r > result.r))
    ) {
      result = tile;
    }
  });
  // Normalize signed zero for the axial address.
  return { q: result.q + 0, r: result.r + 0 };
}
