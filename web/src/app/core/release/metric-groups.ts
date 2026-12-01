import type { Lens, Metric } from './release';

export const METRIC_GROUPS = [
  'yields',
  'populationSettlement',
  'economyWork',
  'education',
  'terrainLandCover',
  'climateProtectedAreas',
  'heritageTourism',
  'populationModelInputs',
  'otherMetrics',
] as const;
export type MetricGroup = (typeof METRIC_GROUPS)[number];

const GROUP_BY_PREFIX = new Map<string, MetricGroup>([
  ['pop', 'populationSettlement'],
  ['built', 'populationSettlement'],
  ['gdp', 'economyWork'],
  ['workplace', 'economyWork'],
  ['unemployment', 'economyWork'],
  ['education', 'education'],
  ['elev', 'terrainLandCover'],
  ['slope', 'terrainLandCover'],
  ['lowland', 'terrainLandCover'],
  ['water', 'terrainLandCover'],
  ['glacier', 'terrainLandCover'],
  ['forest', 'terrainLandCover'],
  ['terrain', 'terrainLandCover'],
  ['climate', 'climateProtectedAreas'],
  ['protected', 'climateProtectedAreas'],
  ['heritage', 'heritageTourism'],
  ['tourism', 'heritageTourism'],
  ['ghsl', 'populationModelInputs'],
  ['yield', 'yields'],
]);

export function metricGroup(id: string): MetricGroup {
  const [prefix, field] = id.split('.', 2);
  return (field && GROUP_BY_PREFIX.get(prefix)) || 'otherMetrics';
}

function grouped<T>(entries: readonly T[], metricId: (entry: T) => string) {
  const groups = new Map(METRIC_GROUPS.map((id) => [id, [] as T[]]));
  for (const entry of entries) groups.get(metricGroup(metricId(entry)))!.push(entry);
  return [...groups].filter(([, group]) => group.length > 0);
}

export function groupMetrics(metrics: readonly Metric[]) {
  return grouped(metrics, (metric) => metric.id).map(([id, entries]) => ({ id, metrics: entries }));
}

export function groupLenses(lenses: readonly Lens[]) {
  const groups = grouped(lenses, (lens) => lens.metric);
  // Terrain is the initial map lens when the release offers it.
  groups.sort(([a], [b]) => Number(b === 'terrainLandCover') - Number(a === 'terrainLandCover'));
  return groups.map(([id, entries]) => ({ id, lenses: entries }));
}

const QUICK_LENSES = ['terrain', 'passable', 'population'];

export function quickLenses(lenses: readonly Lens[], defaultId: string) {
  const ids = lenses.some((lens) => QUICK_LENSES.includes(lens.id)) ? QUICK_LENSES : [defaultId];
  return lenses.filter((lens) => ids.includes(lens.id));
}
