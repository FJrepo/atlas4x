import type { LineLayerId } from '../core/release/line-files';

export type RouteLineId = 'roads-major' | 'rail';
export const ROUTE_SIGNS = ['highway', 'road', 'rail'] as const;
export type RouteSign = (typeof ROUTE_SIGNS)[number];

export const ROUTE_LINE_PAINT = {
  'roads-major': { color: 0xe6c477, width: 0.018, visibleFrom: 0.5 / 0.032 },
  rail: { color: 0x4c606d, width: 0.016, visibleFrom: 0.5 / 0.036 },
} as const;

export const PRIMARY_ROAD_ZOOM = ROUTE_LINE_PAINT['roads-major'].visibleFrom * Math.sqrt(3);
export const HIGHWAY_CASING_PX = 2;
export const HIGHWAY_WIDTH = {
  1: { min: 2, hex: 0.027, max: 4.5 },
  2: { min: 1.45, hex: 0.022, max: 3.5 },
} as const;
export const HIGHWAY_PAINT = {
  light: { motorway: 0xe5b55d, trunk: 0xd3a052, casing: 0x66401f },
  dark: { motorway: 0xf3bd6d, trunk: 0xe0a75d, casing: 0x634322 },
} as const;

export function highwayClass(layer: LineLayerId, importance: number): boolean {
  return layer === 'roads-major' && (importance === 1 || importance === 2);
}

export const CROSSING_PAINT = {
  road: 0x536477,
  rail: 0x714652,
  width: 0.023,
  dotRadius: 0.016,
} as const;

/** Transport lines recede as the hexes fill the screen. */
export function routeLineOpacity(layer: RouteLineId, zoom: number): number {
  const regional = Math.max(0, Math.min(1, (zoom - 50) / 40));
  const close = Math.max(0, Math.min(1, (zoom - 90) / 70));
  return 0.58 + 0.27 * regional - (layer === 'rail' ? 0.27 : 0.09) * close;
}

export function isRouteLine(layer: LineLayerId): layer is RouteLineId {
  return layer === 'roads-major' || layer === 'rail';
}

export function routeLinePaint(layer: LineLayerId) {
  return isRouteLine(layer) ? ROUTE_LINE_PAINT[layer] : undefined;
}
