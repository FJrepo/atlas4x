import type { LakePolygon } from '../core/release/lake-shapes';

/** Even-odd scan across the shell and islands, in projected metres. */
export function waterSpans(polygon: LakePolygon, y: number): [number, number][] {
  const crossings: number[] = [];
  for (const ring of polygon) {
    for (let i = 1; i < ring.length; i++) {
      const [ax, ay] = ring[i - 1];
      const [bx, by] = ring[i];
      if (ay > y !== by > y) crossings.push(ax + ((y - ay) * (bx - ax)) / (by - ay));
    }
  }
  crossings.sort((a, b) => a - b);
  const spans: [number, number][] = [];
  for (let i = 1; i < crossings.length; i += 2) spans.push([crossings[i - 1], crossings[i]]);
  return spans;
}
