import { center, RADIUS, WIDTH, type Point } from '../grid/grid';
import { ReleaseError, requireValid } from './release-error';
import type { MetricValue, TileIndex } from './release';

export const LAKE_SHAPES_FILE = 'features/lake-shapes.json';
export const MAX_LAKE_SHAPES_BYTES = 2 * 1024 * 1024;
type Ring = readonly Point[];
export type LakePolygon = readonly Ring[];

export interface LakeShape {
  readonly name: string;
  readonly areaKm2: number;
  readonly label: Point;
  readonly waterTiles: readonly number[];
  readonly overview: readonly LakePolygon[];
  readonly detail: readonly LakePolygon[];
}

function ringLocation([x, y]: Point, ring: Ring): 'inside' | 'edge' | 'outside' {
  let inside = false;
  for (let i = 1; i < ring.length; i++) {
    const [ax, ay] = ring[i - 1];
    const [bx, by] = ring[i];
    if (
      x >= Math.min(ax, bx) &&
      x <= Math.max(ax, bx) &&
      y >= Math.min(ay, by) &&
      y <= Math.max(ay, by) &&
      (x - ax) * (by - ay) === (y - ay) * (bx - ax)
    )
      return 'edge';
    if (ay > y !== by > y && x < ax + ((bx - ax) * (y - ay)) / (by - ay)) inside = !inside;
  }
  return inside ? 'inside' : 'outside';
}

export function lakeContains(point: Point, [shell, ...holes]: LakePolygon): boolean {
  return (
    ringLocation(point, shell) !== 'outside' &&
    !holes.some((hole) => ringLocation(point, hole) === 'inside')
  );
}

const valid = (condition: unknown, detail: string) =>
  requireValid(condition, `${LAKE_SHAPES_FILE} (${detail})`);

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

export function readLakeShapes(
  data: unknown,
  tiles: TileIndex,
  terrain: readonly MetricValue[],
  lakeNames: ReadonlySet<string>,
): readonly LakeShape[] {
  valid(Array.isArray(data), 'expected an array');
  const remaining = new Set(lakeNames);
  const encoder = new TextEncoder();
  let previous = new Uint8Array();
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (let i = 0; i < tiles.count; i++) {
    const [x, y] = center(tiles.q[i], tiles.r[i]);
    minX = Math.min(minX, x - WIDTH / 2);
    minY = Math.min(minY, y - RADIUS);
    maxX = Math.max(maxX, x + WIDTH / 2);
    maxY = Math.max(maxY, y + RADIUS);
  }
  const position = (value: unknown): value is Point =>
    Array.isArray(value) &&
    value.length === 2 &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1]) &&
    value[0] >= minX - 0.01 &&
    value[0] <= maxX + 0.01 &&
    value[1] >= minY - 0.01 &&
    value[1] <= maxY + 0.01;
  let budget = 100_000;
  // Publication verifies full polygon topology. Check the coordinate structure before using it in Pixi.
  const polygons = (value: readonly LakePolygon[]) => {
    valid(Array.isArray(value) && value.length > 0, 'expected a non-empty MultiPolygon');
    for (const polygon of value) {
      valid(Array.isArray(polygon) && polygon.length > 0, 'expected an exterior ring');
      for (const ring of polygon as LakePolygon) {
        valid(
          Array.isArray(ring) && ring.length >= 4,
          'expected a ring of at least four positions',
        );
        budget -= ring.length;
        valid(budget >= 0 && ring.every(position), 'invalid positions or vertex limit exceeded');
        const [originX, originY] = ring[0];
        const [lastX, lastY] = ring.at(-1)!;
        valid(originX === lastX && originY === lastY, 'unclosed ring');
        let area = 0;
        for (let i = 1; i < ring.length; i++) {
          const [ax, ay] = ring[i - 1],
            [bx, by] = ring[i];
          valid(ax !== bx || ay !== by, 'repeated consecutive ring vertex');
          area += (ax - originX) * (by - originY) - (bx - originX) * (ay - originY);
        }
        valid(area !== 0, 'zero-area ring');
      }
    }
  };
  for (const lake of data as LakeShape[]) {
    valid(
      typeof lake?.name === 'string' && remaining.delete(lake.name),
      'unknown or duplicate name',
    );
    const key = encoder.encode(lake.name);
    valid(compareBytes(previous, key) < 0, 'names must be in UTF-8 byte order');
    previous = key;
    valid(Number.isFinite(lake.areaKm2) && lake.areaKm2 > 0, 'invalid areaKm2');
    valid(position(lake.label), 'invalid label position');
    valid(
      Array.isArray(lake.waterTiles) &&
        lake.waterTiles.every(
          (tile, i) =>
            Number.isInteger(tile) &&
            tile > (lake.waterTiles[i - 1] ?? -1) &&
            terrain[tile] === 'water',
        ),
      'invalid waterTiles',
    );
    polygons(lake.overview);
    polygons(lake.detail);
    valid(
      lake.detail.some((polygon) => lakeContains(lake.label, polygon)),
      'label outside detail geometry',
    );
  }
  valid(remaining.size === 0, 'missing geometry for a lake name');
  return data as LakeShape[];
}

export const LAKE_OVERVIEW_FILE = 'features/lake-overview.json';

/** A ring starts at (0,0). Alternating zigzag-varint x/y deltas are in centimetres. */
export function unpackLakeOverview(data: unknown): unknown {
  requireValid(Array.isArray(data), LAKE_OVERVIEW_FILE);
  let remaining = 100_000;
  function ring(encoded: string): Point[] {
    requireValid(typeof encoded === 'string', LAKE_OVERVIEW_FILE);
    let bytes: string;
    try {
      bytes = atob(encoded);
    } catch {
      throw new ReleaseError('invalid', LAKE_OVERVIEW_FILE);
    }
    requireValid(btoa(bytes) === encoded, LAKE_OVERVIEW_FILE);
    let offset = 0;
    function delta(): number {
      let value = 0;
      for (let shift = 0; shift <= 28; shift += 7) {
        const octet = bytes.charCodeAt(offset++);
        requireValid(Number.isFinite(octet) && (shift < 28 || octet < 16), LAKE_OVERVIEW_FILE);
        value |= (octet & 127) << shift;
        if (octet < 128) {
          requireValid(shift === 0 || octet !== 0, LAKE_OVERVIEW_FILE);
          return (value >>> 1) ^ -(value & 1);
        }
      }
      throw new ReleaseError('invalid', LAKE_OVERVIEW_FILE);
    }
    const points: Point[] = [];
    let x = 0,
      y = 0;
    while (offset < bytes.length) {
      requireValid(--remaining >= 0, LAKE_OVERVIEW_FILE);
      x += delta();
      y += delta();
      points.push([x / 100, y / 100]);
    }
    return points;
  }
  return data.map((row) => {
    requireValid(row && typeof row === 'object' && !Array.isArray(row), LAKE_OVERVIEW_FILE);
    const { lookup, ...lake } = row;
    requireValid(Array.isArray(lookup), LAKE_OVERVIEW_FILE);
    const detail = lookup.map((polygon: unknown) => {
      requireValid(Array.isArray(polygon), LAKE_OVERVIEW_FILE);
      return polygon.map(ring);
    });
    return { ...lake, detail };
  });
}
