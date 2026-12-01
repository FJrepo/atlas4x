import { WIDTH, type Point } from '../core/grid/grid';
import type { LineFeature } from '../core/release/release';
import { intersectsLabelBox, type ScreenArea } from './place-labels';

export interface Barrier {
  a: Point;
  b: Point;
  width: number;
  water: boolean;
}

/** Capture the same line centres that the worker tessellates, in the renderer's hex units. */
export function barrierSegments(
  features: readonly LineFeature[],
  budget: number,
): Float64Array<ArrayBuffer> {
  const count = features.reduce((total, { coords }) => total + coords.length - 1, 0);
  if (count * 32 > budget) throw new RangeError('Line staging budget');
  const segments = new Float64Array(count * 4);
  let offset = 0;
  for (const { coords } of features) {
    for (let i = 1; i < coords.length; i++) {
      const [ax, ay] = coords[i - 1];
      const [bx, by] = coords[i];
      segments[offset++] = ax / WIDTH;
      segments[offset++] = -ay / WIDTH;
      segments[offset++] = bx / WIDTH;
      segments[offset++] = -by / WIDTH;
    }
  }
  return segments;
}

export function bounds(a: Point, b: Point, pad = 0): ScreenArea {
  return {
    left: Math.min(a[0], b[0]) - pad,
    right: Math.max(a[0], b[0]) + pad,
    top: Math.min(a[1], b[1]) - pad,
    bottom: Math.max(a[1], b[1]) + pad,
  };
}

/** Sparse buckets in map space. Constructed once per set of drawn meshes, reused on pan and zoom. */
export class BarrierIndex {
  private readonly buckets = new Map<string, Barrier[]>();

  add(segments: Float64Array, width: number, water: boolean): void {
    for (let i = 0; i < segments.length; i += 4) {
      const a: Point = [segments[i], segments[i + 1]];
      const b: Point = [segments[i + 2], segments[i + 3]];
      if (a[0] === b[0] && a[1] === b[1]) continue;
      const barrier = { a, b, width, water };
      for (const key of this.cells(bounds(a, b))) {
        const bucket = this.buckets.get(key);
        if (bucket) bucket.push(barrier);
        else this.buckets.set(key, [barrier]);
      }
    }
  }

  *in(area: ScreenArea): Iterable<Barrier> {
    const seen = new Set<Barrier>();
    for (const key of this.cells(area)) {
      for (const barrier of this.buckets.get(key) ?? []) {
        if (seen.has(barrier)) continue;
        seen.add(barrier);
        const { a, b } = barrier;
        if (intersectsLabelBox(...a, ...b, area)) yield barrier;
      }
    }
  }

  private *cells({ left, top, right, bottom }: ScreenArea): Iterable<string> {
    for (let x = Math.floor(left); x <= Math.floor(right); x++) {
      for (let y = Math.floor(top); y <= Math.floor(bottom); y++) yield `${x},${y}`;
    }
  }
}

type Segment = Pick<Barrier, 'a' | 'b'>;

export function distanceToSegment([x, y]: Point, { a: [ax, ay], b: [bx, by] }: Segment): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared
    ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / lengthSquared))
    : 0;
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
}

const EPSILON = 1e-9;

function cross(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

/** Parametric intersection along the first segment. Includes end points at bends and chunk seams. */
export function transverseCrossing({ a, b }: Segment, { a: c, b: d }: Segment, minSin = 0) {
  const ax = b[0] - a[0];
  const ay = b[1] - a[1];
  const bx = d[0] - c[0];
  const by = d[1] - c[1];
  const denominator = cross(ax, ay, bx, by);
  if (!denominator) return null;
  const sin = Math.abs(denominator) / (Math.hypot(ax, ay) * Math.hypot(bx, by));
  if (sin < minSin) return null;
  const x = c[0] - a[0];
  const y = c[1] - a[1];
  const t = cross(x, y, bx, by) / denominator;
  const u = cross(x, y, ax, ay) / denominator;
  return t >= -EPSILON && t <= 1 + EPSILON && u >= -EPSILON && u <= 1 + EPSILON
    ? { t: Math.max(0, Math.min(1, t)), sin }
    : null;
}

/** The straight leader stays inside the convex site hex. Any touch, including running along a
 * barrier, means it cannot prove both ends belong to the same connected area. */
export function barrierFree(a: Point, b: Point, barriers: readonly Barrier[]): boolean {
  const leader = { a, b };
  return !barriers.some(
    (barrier) =>
      transverseCrossing(leader, barrier) ||
      distanceToSegment(a, barrier) <= EPSILON ||
      distanceToSegment(b, barrier) <= EPSILON ||
      distanceToSegment(barrier.a, leader) <= EPSILON ||
      distanceToSegment(barrier.b, leader) <= EPSILON,
  );
}

/** The atlas metadata supplies convex hulls in hex units around the same registered tile centre. */
export function polygonTouchesBox(points: readonly Point[], box: ScreenArea): boolean {
  let inside = false;
  for (const [i, a] of points.entries()) {
    const b = points[(i + 1) % points.length];
    if (intersectsLabelBox(...a, ...b, box)) return true;
    const [x, y] = a;
    const [endX, endY] = b;
    if (y > box.top !== endY > box.top && box.left < x + ((endX - x) * (box.top - y)) / (endY - y))
      inside = !inside;
  }
  return inside;
}
