import { center, hexAt, neighbours, tileKey, WIDTH, type Point } from '../core/grid/grid.ts';
import type { Label, MetricValue } from '../core/release/release';

export const CABIN_HEIGHT_M = 65;
const EARTH_RADIUS_M = 6_371_000;
const REFRACTION = 0.13;
const CURVATURE = (1 - REFRACTION) / (2 * EARTH_RADIUS_M);
const A = Math.sqrt(3) / 2;
const EDGE_NORMALS = [
  [1, 0],
  [0.5, A],
  [-0.5, A],
  [-1, 0],
  [-0.5, -A],
  [0.5, -A],
];
const EDGE_STEP_M = 0.001;

interface NamedPoint {
  name: Label;
  point: Point;
}

export interface ViewshedInput {
  observer: Point;
  observerTile: number;
  q: ArrayLike<number>;
  r: ArrayLike<number>;
  mean: readonly MetricValue[];
  max?: readonly MetricValue[];
  terrain?: readonly MetricValue[];
  municipalitiesByTile?: readonly (Label | undefined)[];
  municipalityCentres?: readonly NamedPoint[];
  landmarks?: readonly NamedPoint[];
}

interface VisiblePlace {
  name: Label;
  point: Point;
  distance: number;
}

export interface VisibleTerrain {
  tile: number;
  distance: number;
  height: number;
  terrain?: string;
  municipality?: Label;
  landmark?: Label;
}

export interface Viewshed {
  tiles: number[];
  farthest: VisibleTerrain;
  highPoints: VisibleTerrain[];
  places: VisiblePlace[];
  municipalities: number;
}

const elevation = (value: MetricValue | undefined) =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

export function computeViewshed(input: ViewshedInput): Viewshed | null {
  const {
    observer: [originX, originY],
    observerTile,
    q,
    r,
    mean,
    max,
  } = input;
  const ground = elevation(mean[observerTile]);
  if (ground === undefined) return null;
  const eye = ground + CABIN_HEIGHT_M;
  const cells = new Map<string, number>();
  const centers: Point[] = [];
  for (let i = 0; i < q.length; i++) {
    cells.set(tileKey(q[i], r[i]), i);
    centers.push(center(q[i], r[i]));
  }

  const slope = (height: number, distance: number) =>
    (height - eye) / distance - CURVATURE * distance;
  const peakHeight = (tile: number, average: number) =>
    Math.max(average, elevation(max?.[tile]) ?? average);
  const distanceTo = ([x, y]: Point) => Math.hypot(x - originX, y - originY);
  const tileAt = (point: Point) => {
    const { q, r } = hexAt(...point);
    return cells.get(tileKey(q, r));
  };

  // Walk the hexes the ray actually crosses. Treat their means as level terrain and published
  // maxima as peaks at the midpoint of each crossing. Their within-hex locations are unknown.
  function visible(point: Point, target: number, usePeak: boolean): boolean {
    if (observerTile === target) return true;
    const average = elevation(mean[target]);
    if (average === undefined) return false;
    const dx = point[0] - originX;
    const dy = point[1] - originY;
    const distance = Math.hypot(dx, dy);
    const ux = dx / distance;
    const uy = dy / distance;
    const aim = slope(usePeak ? peakHeight(target, average) : average, distance);
    const outward = EDGE_NORMALS.map(([nx, ny]) => ({ nx, ny, rate: nx * ux + ny * uy })).filter(
      ({ rate }) => rate > 1e-12,
    );

    let tile = observerTile;
    let entry = 0;
    while (true) {
      const [x, y] = centers[tile];
      const offsetX = originX - x;
      const offsetY = originY - y;
      let exit = distance;
      for (const { nx, ny, rate } of outward) {
        exit = Math.min(exit, (WIDTH / 2 - nx * offsetX - ny * offsetY) / rate);
      }

      if (tile !== observerTile) {
        const height = elevation(mean[tile]);
        if (height === undefined) return false;
        // An elevated target's facing slope is already part of the target hex.
        if (tile === target && height >= eye) return true;
        // The greatest apparent slope of level terrain lies at an endpoint or at its
        // curvature tangent. This preserves the flat-terrain horizon between sample centres.
        const tangent = height < eye ? Math.sqrt((eye - height) / CURVATURE) : entry;
        const nearestHorizon = Math.max(entry, Math.min(exit, tangent));
        if (slope(height, nearestHorizon) > aim + 1e-10) return false;
        const peak = tile === target ? undefined : elevation(max?.[tile]);
        if (peak !== undefined && slope(peak, (entry + exit) / 2) > aim + 1e-10) return false;
      }

      if (tile === target) return true;
      if (exit >= distance - EDGE_STEP_M) return false;
      const step = exit + EDGE_STEP_M;
      const next = hexAt(originX + ux * step, originY + uy * step);
      const nextTile = cells.get(tileKey(next.q, next.r));
      if (nextTile === undefined || nextTile === tile || exit < entry - EDGE_STEP_M) return false;
      tile = nextTile;
      entry = exit;
    }
  }

  const tiles = centers.flatMap((point, tile) => (visible(point, tile, true) ? [tile] : []));
  const ranked = tiles
    .map((tile) => ({ tile, distance: distanceTo(centers[tile]) }))
    .sort((a, b) => b.distance - a.distance);
  const landmarks = (input.landmarks ?? []).map((place) => ({
    ...place,
    tile: tileAt(place.point),
  }));
  const describe = ({ tile, distance }: (typeof ranked)[number]): VisibleTerrain => {
    const adjacent = new Set(
      neighbours(q[tile], r[tile]).map(({ q, r }) => cells.get(tileKey(q, r))),
    );
    const [x, y] = centers[tile];
    const candidates = landmarks.filter(
      (site) => site.tile !== undefined && (site.tile === tile || adjacent.has(site.tile)),
    );
    const landmark = candidates.sort(
      (a, b) =>
        Number(b.tile === tile) - Number(a.tile === tile) ||
        Math.hypot(a.point[0] - x, a.point[1] - y) - Math.hypot(b.point[0] - x, b.point[1] - y),
    )[0];
    const terrain = input.terrain?.[tile];
    return {
      tile,
      distance,
      height: peakHeight(tile, elevation(mean[tile])!),
      terrain: typeof terrain === 'string' ? terrain : undefined,
      municipality:
        input.municipalitiesByTile?.[tile] ??
        input.municipalityCentres?.reduce<NamedPoint | undefined>((nearest, place) => {
          const distance = ({ point }: NamedPoint) => Math.hypot(point[0] - x, point[1] - y);
          return !nearest || distance(place) < distance(nearest) ? place : nearest;
        }, undefined)?.name,
      landmark: landmark?.name,
    };
  };
  const highPoints = ranked
    .filter(({ tile }) => tile !== observerTile && peakHeight(tile, elevation(mean[tile])!) > eye)
    .slice(0, 3)
    .map(describe);
  const places = (input.municipalityCentres ?? []).flatMap(({ name, point }) => {
    const tile = tileAt(point);
    return tile !== undefined && visible(point, tile, false)
      ? [{ name, point, distance: distanceTo(point) }]
      : [];
  });
  places.sort((a, b) => b.distance - a.distance);
  return {
    tiles,
    farthest: describe(ranked[0]),
    highPoints,
    places: places.slice(0, 5),
    municipalities: places.length,
  };
}
