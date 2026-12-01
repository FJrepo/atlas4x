import type { Graphics } from 'pixi.js';
import { center, edgeEndpoints } from '../core/grid/grid';
import type { TileIndex } from '../core/release/release';
import { mapPoint } from '../map/camera-transform';
import type { Closure } from './movement-graph';

export interface StrategyMarker {
  graphic: Graphics;
  draw: (zoom: number) => void;
}

export function drawClosure(
  graphic: Graphics,
  { q, r }: TileIndex,
  { tile, dir }: Closure,
): StrategyMarker {
  const endpoints = dir
    ? edgeEndpoints(q[tile], r[tile], dir).map(([x, y]) => mapPoint(x, y))
    : undefined;
  const [x, y] = endpoints
    ? [(endpoints[0][0] + endpoints[1][0]) / 2, (endpoints[0][1] + endpoints[1][1]) / 2]
    : mapPoint(...center(q[tile], r[tile]));
  graphic.position.set(x, y);

  return {
    graphic,
    draw(zoom) {
      graphic.clear();
      const radius = Math.max(0.18, 5 / zoom);
      if (endpoints) {
        const [a, b] = endpoints;
        graphic
          .moveTo(a[0] - x, a[1] - y)
          .lineTo(b[0] - x, b[1] - y)
          .stroke({ color: 0xaf2634, width: 4 / zoom, cap: 'round' });
      }
      graphic
        .circle(0, 0, radius)
        .fill(0xaf2634)
        .stroke({ color: 0xffffff, width: 1.2 / zoom });
      const cross = radius * 0.42;
      graphic
        .moveTo(-cross, -cross)
        .lineTo(cross, cross)
        .moveTo(-cross, cross)
        .lineTo(cross, -cross)
        .stroke({ color: 0xffffff, width: 1.4 / zoom, cap: 'round' });
    },
  };
}
