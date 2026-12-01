import { RADIUS, ROW_SPACING, WIDTH, type Point } from '../core/grid/grid';
import type { LineBatch, LineGeometry } from './line-geometry';
import type { ScreenArea } from './place-labels';

const HEIGHT = RADIUS / WIDTH;
const ROW_HEIGHT = ROW_SPACING / WIDTH;
const NORMALS: readonly Point[] = [
  [1, 0],
  [-1, 0],
  [0.5, ROW_HEIGHT],
  [-0.5, ROW_HEIGHT],
  [0.5, -ROW_HEIGHT],
  [-0.5, -ROW_HEIGHT],
];

/** The release tile union in the same units and orientation as the tessellated line meshes. */
export class LineCoverage {
  private readonly rows = new Map<number, Set<number>>();

  constructor(q: Int32Array, r: Int32Array) {
    for (let i = 0; i < q.length; i++) {
      const row = r[i];
      if (!this.rows.has(row)) this.rows.set(row, new Set());
      this.rows.get(row)!.add(q[i]);
    }
  }

  /** Classify by hex bounding boxes. Only mixed cases need exact polygon intersections. */
  classify(bounds: ScreenArea, candidates?: Point[]): 'inside' | 'outside' | 'mixed' {
    // The line batches and tile positions can differ slightly after float32 rounding.
    const guard = 0.0001;
    const start = Math.ceil((-bounds.bottom - HEIGHT - guard) / ROW_HEIGHT);
    const end = Math.floor((-bounds.top + HEIGHT + guard) / ROW_HEIGHT);
    let seenRows = 0;
    let missing = false;
    let occupied = false;
    const visit = (row: Set<number>, r: number) => {
      seenRows++;
      const left = Math.ceil(bounds.left - 0.5 - r / 2 - guard);
      const right = Math.floor(bounds.right + 0.5 - r / 2 + guard);
      let found = 0;
      const record = (q: number) => {
        found++;
        candidates?.push([q + r / 2, -r * ROW_HEIGHT]);
      };
      // For long segments, scan the occupied columns instead of traversing empty space.
      if (right - left + 1 > row.size) {
        for (const q of row) if (q >= left && q <= right) record(q);
      } else {
        for (let q = left; q <= right; q++) if (row.has(q)) record(q);
      }
      occupied ||= found > 0;
      missing ||= found < right - left + 1;
    };
    if (end - start + 1 > this.rows.size) {
      for (const [r, row] of this.rows) if (r >= start && r <= end) visit(row, r);
    } else {
      for (let r = start; r <= end; r++) {
        const row = this.rows.get(r);
        if (row) visit(row, r);
      }
    }
    missing ||= seenRows < end - start + 1;
    return occupied ? (missing ? 'mixed' : 'inside') : 'outside';
  }
}

function clipTriangle(triangle: readonly Point[], [cx, cy]: Point): readonly Point[] {
  let polygon = triangle;
  for (const [nx, ny] of NORMALS) {
    if (polygon.length < 3) return [];
    const clipped: Point[] = [];
    const distance = ([x, y]: Point) => 0.5 - nx * (x - cx) - ny * (y - cy);
    let previous = polygon[polygon.length - 1];
    let before = distance(previous);
    for (const next of polygon) {
      const after = distance(next);
      if (before * after < 0) {
        const t = before / (before - after);
        clipped.push([
          previous[0] + t * (next[0] - previous[0]),
          previous[1] + t * (next[1] - previous[1]),
        ]);
      }
      if (after >= 0) clipped.push(next);
      previous = next;
      before = after;
    }
    polygon = clipped;
  }
  return polygon;
}

/** Clip the triangles after tessellation, so thick strokes and bevels stop at the tile edge. */
export function clipLineGeometry(
  geometry: LineGeometry,
  coverage: LineCoverage,
  maxBytes = Infinity,
): LineGeometry {
  const { positions, indices, batches } = geometry;
  if (maxBytes !== Infinity && batches.every((batch) => coverage.classify(batch) === 'inside')) {
    return geometry;
  }
  const clippedIndices: number[] = [];
  const extraPositions: number[] = [];
  const clippedBatches: LineBatch[] = [];
  const candidates: Point[] = [];
  for (const batch of batches) {
    const zone = coverage.classify(batch);
    if (zone === 'outside') continue;
    const start = clippedIndices.length;
    for (let i = batch.start; i < batch.end; i += 3) {
      const a = indices[i];
      const b = indices[i + 1];
      const c = indices[i + 2];
      if (zone === 'inside') {
        clippedIndices.push(a, b, c);
        continue;
      }
      const ax = positions[2 * a];
      const ay = positions[2 * a + 1];
      const bx = positions[2 * b];
      const by = positions[2 * b + 1];
      const cx = positions[2 * c];
      const cy = positions[2 * c + 1];
      candidates.length = 0;
      const location = coverage.classify(
        {
          left: Math.min(ax, bx, cx),
          right: Math.max(ax, bx, cx),
          top: Math.min(ay, by, cy),
          bottom: Math.max(ay, by, cy),
        },
        candidates,
      );
      if (location === 'inside') {
        clippedIndices.push(a, b, c);
      } else if (location === 'mixed') {
        const triangle: Point[] = [
          [ax, ay],
          [bx, by],
          [cx, cy],
        ];
        for (const center of candidates) {
          const polygon = clipTriangle(triangle, center);
          if (polygon.length < 3) continue;
          const base = (positions.length + extraPositions.length) / 2;
          for (const [x, y] of polygon) extraPositions.push(x, y);
          for (let k = 1; k + 1 < polygon.length; k++)
            clippedIndices.push(base, base + k, base + k + 1);
        }
      }
    }
    if (start !== clippedIndices.length) {
      clippedBatches.push({ ...batch, start, end: clippedIndices.length });
    }
  }
  let clippedPositions = positions;
  const newPositionBytes = extraPositions.length
    ? (positions.length + extraPositions.length) * 4
    : 0;
  if (newPositionBytes + clippedIndices.length * 4 > maxBytes) {
    throw new RangeError('Line clipping budget');
  }
  if (extraPositions.length) {
    clippedPositions = new Float32Array(positions.length + extraPositions.length);
    clippedPositions.set(positions);
    clippedPositions.set(extraPositions, positions.length);
  }
  return {
    positions: clippedPositions,
    indices: Uint32Array.from(clippedIndices),
    batches: clippedBatches,
  };
}
