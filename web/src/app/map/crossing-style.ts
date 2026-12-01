import { center, edgeEndpoints, type CanonicalDirection, type Point } from '../core/grid/grid';
import type { Corridor, Crossing } from '../core/release/release';

export interface CrossingMark {
  tile: number;
  dir: CanonicalDirection;
  road: boolean;
  rail: boolean;
  tunnel: boolean;
}

export interface CrossingStroke {
  from: Point;
  to: Point;
  mode: 'road' | 'rail';
  pattern: 'solid' | 'dashed' | 'dotted';
}

export function crossingMarks(
  crossings: readonly Crossing[] | null,
  corridors: readonly Corridor[],
): CrossingMark[] {
  if (crossings !== null) {
    return crossings
      .filter(({ road, rail }) => road !== null || rail)
      .map(({ tile, dir, road, rail, tunnel }) => ({
        tile,
        dir,
        road: road !== null,
        rail,
        tunnel,
      }));
  }
  return corridors.map(({ tile, dir, kind }) => ({
    tile,
    dir,
    road: kind !== 'rail',
    rail: kind !== 'road',
    tunnel: false,
  }));
}

export function crossingStrokes(q: number, r: number, mark: CrossingMark): CrossingStroke[] {
  const [a, b] = edgeEndpoints(q, r, mark.dir);
  const [x, y] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const [cx, cy] = center(q, r);
  const [dx, dy] = [(x - cx) * 0.46, (y - cy) * 0.46];
  const mixed = mark.road && mark.rail;
  const strokes: CrossingStroke[] = [];
  const add = (mode: CrossingStroke['mode'], offset: number) => {
    const mx = x + (b[0] - a[0]) * offset;
    const my = y + (b[1] - a[1]) * offset;
    strokes.push({
      from: [mx - dx, my - dy],
      to: [mx + dx, my + dy],
      mode,
      pattern: mark.tunnel ? 'dotted' : mode === 'rail' ? 'dashed' : 'solid',
    });
  };
  if (mark.road) add('road', mixed ? -0.065 : 0);
  if (mark.rail) add('rail', mixed ? 0.065 : 0);
  return strokes;
}
