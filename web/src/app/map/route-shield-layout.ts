import { WIDTH, type Point } from '../core/grid/grid';
import type { LineFeature } from '../core/release/release';
import { labelBox, labelFits, type ScreenArea } from './place-labels';

export const ROUTE_SHIELD_ZOOM = 32;
export const ROUTE_SHIELD_HEIGHT = 17;
const REPEAT_PX = 132;

export interface RouteShieldAnchor {
  route: string;
  point: Point;
}

export const routeShieldWidth = (route: string) => 13 + 7 * route.length;

/** Sample along the line, including a midpoint for short pieces. Chunk and carriageway
 * duplicates are resolved in screen space, where their distance actually matters. */
export function routeShieldAnchors(features: Iterable<LineFeature>): RouteShieldAnchor[] {
  const anchors: RouteShieldAnchor[] = [];
  for (const { name, coords } of features) {
    const routes = name
      ?.split(';')
      .map((part) => part.replace(/\s/g, ''))
      .filter((ref) => /^[AS]\d{1,3}[A-Z]?$/.test(ref));
    if (!routes?.length) continue;
    const lengths = [0];
    for (let i = 1; i < coords.length; i++) {
      lengths.push(
        lengths[i - 1] +
          Math.hypot(coords[i][0] - coords[i - 1][0], coords[i][1] - coords[i - 1][1]),
      );
    }
    const length = lengths.at(-1)!;
    if (length < 600 || !Number.isFinite(length)) continue;
    const count = Math.min(256, Math.ceil(length / 1250));
    let segment = 1;
    for (let i = 0; i < count; i++) {
      const target = ((i + 0.5) * length) / count;
      while (lengths[segment] < target) segment++;
      const t = (target - lengths[segment - 1]) / (lengths[segment] - lengths[segment - 1]);
      const [x, y] = coords[segment - 1];
      const [endX, endY] = coords[segment];
      const point: Point = [x + t * (endX - x), y + t * (endY - y)];
      for (const route of routes) anchors.push({ route, point });
    }
  }
  return anchors;
}

export function placeRouteShields(
  anchors: Iterable<RouteShieldAnchor>,
  offsetX: number,
  offsetY: number,
  zoom: number,
  area: ScreenArea,
  exclusions: ScreenArea[],
  covered: (point: Point) => boolean,
  art: (box: ScreenArea) => boolean = () => false,
): { route: string; x: number; y: number }[] {
  const placed: { route: string; x: number; y: number }[] = [];
  const scale = zoom / WIDTH;
  for (const { route, point } of anchors) {
    const x = offsetX + point[0] * scale;
    const y = offsetY - point[1] * scale;
    const box = labelBox(x, y, routeShieldWidth(route), ROUTE_SHIELD_HEIGHT, 4);
    if (
      !labelFits(box, area, exclusions) ||
      placed.some(
        (other) =>
          other.route === route && (x - other.x) ** 2 + (y - other.y) ** 2 < REPEAT_PX ** 2,
      ) ||
      !covered(point) ||
      art(box)
    )
      continue;
    placed.push({ route, x, y });
    exclusions.push(box);
  }
  return placed;
}
