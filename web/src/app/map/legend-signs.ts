import type { LineLayerId } from '../core/release/line-files';
import { BANNER_MIN_HEX_PX } from './label-banner';
import type { RouteSign } from './route-style';
import { ART_MIN_ZOOM } from './terrain-detail';

interface LegendLayers {
  lines: ReadonlySet<LineLayerId>;
  routes: readonly RouteSign[];
  transport: boolean;
  places: boolean;
  chips: boolean;
  wonders: boolean;
  parks: boolean;
  states: boolean;
  corridors: boolean;
  unesco: boolean;
  lakes: boolean;
  lakeShapes?: boolean;
}

export function legendSigns(zoom: number, layers: LegendLayers, terrain: boolean) {
  const banners = layers.places && zoom >= BANNER_MIN_HEX_PX;
  const highway = layers.routes.includes('highway');
  const road = layers.routes.includes('road');
  const rail = layers.routes.includes('rail');
  const art = terrain && zoom >= ART_MIN_ZOOM;
  const overview = zoom < 18;

  // Table order is reading order. Rank only decides which entries survive the cap.
  const ranked = [
    ['place', 10, layers.places],
    ['population', 1, banners],
    ['jobs', 7, layers.chips],
    ['tertiary', 8, layers.chips],
    ['wonder', 2, layers.wonders],
    ['park', 9, layers.parks && overview],
    ['highway', 3, highway],
    ['road', 3, road],
    ['rail', 4, rail],
    ['river', 11, !layers.lakeShapes && layers.lines.has('rivers')],
    ['water', 3, !!layers.lakeShapes && !terrain],
    ['border', 12, layers.lines.has('borders-country') && overview],
    ['trees', 5, art],
    ['houses', 6, art],
  ] as const;
  const visible = ranked.filter(([, , drawn]) => drawn);
  const kept = [...visible].sort((a, b) => a[1] - b[1]).slice(0, highway ? 9 : 8);
  const optional = [
    ['states', layers.states],
    ['roadCorridor', layers.corridors],
    ['railCorridor', layers.corridors],
    ['tunnel', layers.corridors],
    ['unesco', layers.unesco],
    ['lake', layers.lakes],
  ] as const;
  const hints = [
    ['legendZoomPopulation', layers.places && !banners],
    ['legendZoomRoads', layers.lines.has('roads-major') && !road],
    ['legendZoomRail', layers.transport && layers.lines.has('rail') && !rail],
    ['legendZoomArt', terrain && !art],
  ] as const;

  return {
    base: visible.filter((entry) => kept.includes(entry)).map(([sign]) => sign),
    optional: optional.filter(([, drawn]) => drawn).map(([sign]) => sign),
    hints: hints.filter(([, later]) => later).map(([hint]) => hint),
  };
}
