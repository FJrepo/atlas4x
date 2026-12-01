import { WIDTH, type Bbox } from '../core/grid/grid';
import type { LineFeature } from '../core/release/release';
import type { ScreenArea } from './place-labels';

export interface LineBatch extends ScreenArea {
  start: number;
  end: number;
}

export interface LineGeometry {
  positions: Float32Array<ArrayBuffer>;
  /** For adjustable strokes: the extrusion vector and signed cross-section at each vertex. */
  stroke?: Float32Array<ArrayBuffer>;
  indices: Uint32Array<ArrayBuffer>;
  /** Detail river or highway centre lines for same-bank placement and crossings. */
  barriers?: Float64Array<ArrayBuffer>;
  batches: LineBatch[];
}

/** Reserve one extra index view for viewport trimming on the main thread. */
export const residentLineBytes = ({ positions, stroke, indices, barriers }: LineGeometry) =>
  positions.buffer.byteLength +
  (stroke?.buffer.byteLength ?? 0) +
  indices.buffer.byteLength +
  indices.byteLength +
  (barriers?.byteLength ?? 0);

const BATCH_WIDTH = 8;

/** Keep whole intersecting segments for a padded view, with their original join directions. */
export function* lineFeaturesInWindow(
  features: readonly LineFeature[],
  [west, south, east, north]: Bbox,
  width: number,
): Iterable<LineFeature> {
  const pad = (width * WIDTH) / 2;
  for (const feature of features) {
    const { coords } = feature;
    let start = -1;
    for (let end = 1; end < coords.length; end++) {
      const [ax, ay] = coords[end - 1];
      const [bx, by] = coords[end];
      const intersects =
        Math.max(ax, bx) >= west - pad &&
        Math.min(ax, bx) <= east + pad &&
        Math.max(ay, by) >= south - pad &&
        Math.min(ay, by) <= north + pad;
      if (intersects) {
        if (start === -1) start = end - 1;
      } else if (start >= 0) {
        yield {
          ...feature,
          coords: coords.slice(start, end),
          previous: coords[start - 1] ?? feature.previous,
        };
        start = -1;
      }
    }
    if (start === 0) yield feature;
    else if (start > 0)
      yield { ...feature, coords: coords.slice(start), previous: coords[start - 1] };
  }
}

/** EPSG metres in, indexed bevel-joined strips in map units out. */
export function lineGeometry(
  features: Iterable<LineFeature>,
  width: number,
  maxBytes = Infinity,
  adjustable = false,
): LineGeometry {
  const groups = new Map<string, LineFeature[]>();
  let segments = 0;
  let bends = 0;
  let seamJoins = 0;
  for (const feature of features) {
    const { coords } = feature;
    if (coords.length < 2) continue;
    segments += coords.length - 1;
    bends += coords.length - 2;
    if (feature.previous) seamJoins++;
    const [x, y] = coords[0];
    const key = `${Math.floor(x / (WIDTH * BATCH_WIDTH))}_${Math.floor(y / (WIDTH * BATCH_WIDTH))}`;
    const group = groups.get(key);
    if (group) group.push(feature);
    else groups.set(key, [feature]);
  }
  const positionCount = segments * 8 + bends * 2 + seamJoins * 4;
  const indexCount = segments * 6 + (bends + seamJoins) * 3;
  const strokeCount = adjustable ? positionCount * 1.5 : 0;
  if ((positionCount + indexCount + strokeCount) * 4 > maxBytes)
    throw new RangeError('Line geometry budget');
  const positions = new Float32Array(positionCount);
  const stroke = adjustable ? new Float32Array(strokeCount) : undefined;
  const indices = new Uint32Array(indexCount);
  const batches: LineBatch[] = [];
  let vertex = 0;
  let index = 0;
  const half = width / 2;
  for (const group of groups.values()) {
    const start = index;
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const { coords, previous } of group) {
      let x = coords[0][0] / WIDTH;
      let y = -coords[0][1] / WIDTH;
      let previousBase = -1;
      let previousDX = previous ? x - previous[0] / WIDTH : 0;
      let previousDY = previous ? y + previous[1] / WIDTH : 0;
      for (let i = 1; i < coords.length; i++) {
        const endX = coords[i][0] / WIDTH;
        const endY = -coords[i][1] / WIDTH;
        const dx = endX - x;
        const dy = endY - y;
        if (dx === 0 && dy === 0) continue;
        const length = Math.hypot(dx, dy);
        const nx = (-dy / length) * half;
        const ny = (dx / length) * half;
        const base = vertex;
        left = Math.min(left, x, endX);
        right = Math.max(right, x, endX);
        top = Math.min(top, y, endY);
        bottom = Math.max(bottom, y, endY);

        let p = vertex * 2;
        positions[p++] = x + nx;
        positions[p++] = y + ny;
        positions[p++] = x - nx;
        positions[p++] = y - ny;
        positions[p++] = endX + nx;
        positions[p++] = endY + ny;
        positions[p++] = endX - nx;
        positions[p] = endY - ny;
        stroke?.set([nx, ny, 1, -nx, -ny, -1, nx, ny, 1, -nx, -ny, -1], vertex * 3);
        vertex += 4;

        indices[index++] = base;
        indices[index++] = base + 1;
        indices[index++] = base + 2;
        indices[index++] = base + 1;
        indices[index++] = base + 3;
        indices[index++] = base + 2;

        const turn = previousDX * dy - previousDY * dx;
        if (turn !== 0) {
          const outer = turn > 0 ? 1 : 0;
          let incoming = previousBase + 2 + outer;
          if (previousBase === -1) {
            // A source vertex on a seam owns one bevel, in the outgoing piece.
            // Interpolated cuts have no incoming direction or cap.
            const signedHalf = (outer === 0 ? half : -half) / Math.hypot(previousDX, previousDY);
            incoming = vertex++;
            positions[incoming * 2] = x - previousDY * signedHalf;
            positions[incoming * 2 + 1] = y + previousDX * signedHalf;
            stroke?.set(
              [-previousDY * signedHalf, previousDX * signedHalf, outer === 0 ? 1 : -1],
              incoming * 3,
            );
          }
          positions[vertex * 2] = x;
          positions[vertex * 2 + 1] = y;
          indices[index++] = incoming;
          indices[index++] = base + outer;
          indices[index++] = vertex++;
        }
        previousBase = base;
        previousDX = dx;
        previousDY = dy;
        x = endX;
        y = endY;
      }
    }
    if (start !== index) {
      batches.push({
        start,
        end: index,
        left: left - half,
        right: right + half,
        top: top - half,
        bottom: bottom + half,
      });
    }
  }
  return {
    positions: positions.subarray(0, vertex * 2),
    stroke: stroke?.subarray(0, vertex * 3),
    indices: indices.subarray(0, index),
    batches,
  };
}
