import { isCityTab, type CityTab } from '../city/city-tabs';
import { isColumnSetId } from '../explorer/explorer-columns';
import type { ReliefPresetChoice } from '../map/relief/relief-style';
import { RIESENRAD_ID } from '../eggs/riesenrad-id';
import type { MapView } from '../map/map-renderer';
import {
  DEFAULT_ANALYSIS,
  DEFAULT_SCATTER,
  type ExplorerAnalysis,
} from '../explorer/explorer-analysis';
import type { ScatterRange } from '../explorer/scatter-data';
import { isExplorerLevel, type ExplorerLevel } from './release/explorer-data';

export const DEFAULT_RELEASE = 'at';

export interface LayerChoices {
  borders: boolean | null;
  corridors: boolean | null;
  transport: boolean | null;
  wonders: boolean | null;
  relief: boolean | null;
  light: ReliefPresetChoice | null;
  unesco: boolean | null;
  lakes: boolean | null;
}

export interface DeepLink {
  releaseId: string | null;
  lens: string | null;
  tile: string | null;
  view: MapView | null;
  explorer: ExplorerLevel | null;
  analysis: ExplorerAnalysis;
  unit: string | null;
  city: string | null;
  cityTab: CityTab;
  place: string | null;
  riesenrad: boolean;
  region: string | null;
  reach: string | null;
  blocked: string | null;
  strategyFog: boolean;
  layers: LayerChoices;
}

/** An administrative place needs canonical fragment membership for its outline. */
export function needsPlaceMembership(link: DeepLink, tile: number | null): boolean {
  if (link.city) return false;
  if (link.place) return !link.place.startsWith('lake:') && !link.place.startsWith('site:');
  return tile === null && !!link.region;
}

function readBrush(value: string | null, logX: boolean, logY: boolean): ScatterRange | null {
  const parts = value?.split(',');
  if (parts?.length !== 4 || parts.some((part) => !part.trim())) return null;
  const [x0, x1, y0, y1] = parts.map(Number);
  if (![x0, x1, y0, y1].every(Number.isFinite)) return null;
  if ((logX && Math.min(x0, x1) <= 0) || (logY && Math.min(y0, y1) <= 0)) return null;
  return [
    [x0, x1],
    [y0, y1],
  ];
}

function readAnalysis(query: URLSearchParams, level: ExplorerLevel | null): ExplorerAnalysis {
  if (!level) return DEFAULT_ANALYSIS;
  const showScatter = level === 'municipality' && query.get('scatter') === '1';
  const logX = query.get('logX') === '1';
  const logY = query.get('logY') === '1';
  const columnSet = query.get('columns');
  return {
    columnSet: isColumnSetId(columnSet) ? columnSet : DEFAULT_ANALYSIS.columnSet,
    query: query.get('filter') ?? '',
    parent: query.get('parent') ?? '',
    sortKey: query.get('sort') || DEFAULT_ANALYSIS.sortKey,
    descending: query.get('desc') === '1',
    scatter: showScatter
      ? {
          axisX: query.get('x') || DEFAULT_SCATTER.axisX,
          axisY: query.get('y') || DEFAULT_SCATTER.axisY,
          logX,
          logY,
          colourBy: query.get('colour') || DEFAULT_SCATTER.colourBy,
          sizeByPopulation: query.get('size') !== '0',
          brush: readBrush(query.get('brush'), logX, logY),
        }
      : null,
  };
}

export function readDeepLink(href: string): DeepLink {
  const query = new URL(href).searchParams;
  const parts = query.get('view')?.split(',');
  let view: MapView | null = null;
  if (parts?.length === 3 && parts.every((part) => part.trim() !== '')) {
    const [x, y, zoom] = parts.map(Number);
    if ([x, y, zoom].every(Number.isFinite) && zoom > 0) view = { x, y, zoom };
  }
  const requestedLevel = query.get('explorer');
  const level = isExplorerLevel(requestedLevel) ? requestedLevel : null;
  const light = query.get('light');
  const city = query.get('city') || null;
  const place = city ? null : query.get('place');
  const cityTab = query.get('cityTab');
  const toggle = (name: string) => {
    const value = query.get(name);
    return value === '1' ? true : value === '0' ? false : null;
  };
  return {
    layers: {
      borders: toggle('borders'),
      corridors: toggle('corridors'),
      transport: toggle('transport'),
      wonders: toggle('wonders'),
      relief: toggle('relief'),
      light: light === 'night' || light === 'day' || light === 'evening' ? light : null,
      unesco: toggle('unesco'),
      lakes: toggle('lakes'),
    },
    releaseId: query.get('release')?.replaceAll(' ', '+') ?? null,
    lens: query.get('lens'),
    tile: query.get('tile'),
    view,
    explorer: level,
    analysis: readAnalysis(query, level),
    unit: level ? query.get('unit') : null,
    city,
    cityTab: city && isCityTab(cityTab) ? cityTab : 'overview',
    place,
    riesenrad: place === `site:${RIESENRAD_ID}` && query.get('riesenrad') === '1',
    region: query.get('region'),
    reach: query.get('reach'),
    blocked: query.get('blocked'),
    strategyFog: query.get('strategyFog') === '1',
  };
}

export function deepLinkUrl(href: string, link: DeepLink): URL {
  const url = new URL(href);
  const view = link.view;
  const analysis = link.explorer ? link.analysis : DEFAULT_ANALYSIS;
  const scatter = link.explorer === 'municipality' ? analysis.scatter : null;
  const encodeToggle = (value: boolean | null) => (value === null ? null : value ? '1' : '0');
  for (const [name, value] of [
    ['borders', encodeToggle(link.layers.borders)],
    ['corridors', encodeToggle(link.layers.corridors)],
    ['transport', encodeToggle(link.layers.transport)],
    ['wonders', encodeToggle(link.layers.wonders)],
    ['relief', encodeToggle(link.layers.relief)],
    ['light', link.layers.light],
    ['unesco', encodeToggle(link.layers.unesco)],
    ['lakes', encodeToggle(link.layers.lakes)],
    ['columns', analysis.columnSet === DEFAULT_ANALYSIS.columnSet ? null : analysis.columnSet],
    ['release', link.releaseId],
    ['lens', link.lens],
    ['tile', link.tile],
    ['explorer', link.explorer],
    ['unit', link.unit],
    ['city', link.city],
    ['cityTab', link.city && link.cityTab !== 'overview' ? link.cityTab : null],
    ['place', link.city ? null : link.place],
    [
      'riesenrad',
      !link.city && link.place === `site:${RIESENRAD_ID}` && link.riesenrad ? '1' : null,
    ],
    ['region', link.region],
    ['reach', link.reach],
    ['blocked', link.blocked],
    ['strategyFog', link.strategyFog ? '1' : null],
    ['view', view ? [view.x.toFixed(1), view.y.toFixed(1), view.zoom.toFixed(6)].join(',') : null],
    ['filter', analysis.query || null],
    ['parent', analysis.parent || null],
    ['sort', analysis.sortKey === DEFAULT_ANALYSIS.sortKey ? null : analysis.sortKey],
    ['desc', analysis.descending ? '1' : null],
    ['scatter', scatter ? '1' : null],
    ['x', scatter && scatter.axisX !== DEFAULT_SCATTER.axisX ? scatter.axisX : null],
    ['y', scatter && scatter.axisY !== DEFAULT_SCATTER.axisY ? scatter.axisY : null],
    ['logX', scatter?.logX ? '1' : null],
    ['logY', scatter?.logY ? '1' : null],
    ['colour', scatter && scatter.colourBy !== DEFAULT_SCATTER.colourBy ? scatter.colourBy : null],
    ['size', scatter?.sizeByPopulation === false ? '0' : null],
    ['brush', scatter?.brush?.flat().join(',') ?? null],
  ] as const) {
    if (value === null) url.searchParams.delete(name);
    else url.searchParams.set(name, value);
  }
  return url;
}

export function writeDeepLink(
  window: Window,
  link: DeepLink,
  mode: 'replace' | 'push' = 'replace',
): void {
  const url = deepLinkUrl(window.location.href, link);
  if (url.href === window.location.href) return;
  if (mode === 'push') window.history.pushState(window.history.state, '', url);
  else window.history.replaceState(window.history.state, '', url);
}
