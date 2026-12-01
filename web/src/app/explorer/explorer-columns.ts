import type { Language } from '../core/format';
import { groupMetrics, METRIC_GROUPS, type MetricGroup } from '../core/release/metric-groups';
import type { ExplorerTable } from '../core/release/explorer-data';
import type { Metric } from '../core/release/release';

type Column = ExplorerTable['columns'][number];

/** Column sets of the Explorer table: a short overview, the inspector's metric groups and all columns. */
export type ColumnSetId = 'overview' | MetricGroup | 'all';

export interface ColumnSet {
  id: ColumnSetId;
  columns: Column[];
}

/** A cross-section of the themes for a first look; each theme keeps its full set. */
const OVERVIEW = [
  'pop.total',
  'pop.density',
  'area.km2',
  'gdp.total',
  'unemployment.aest',
  'education.tertiary',
  'elev.mean',
  'terrain.dominant',
  'climate.temperature',
];

/** Area is no tile metric, so the shared grouping files it under Other; in the table it is settlement context. */
const GROUP_OVERRIDES = new Map<string, MetricGroup>([['area.km2', 'populationSettlement']]);

export const DEFAULT_COLUMN_SET: ColumnSetId = 'overview';

export function isColumnSetId(id: string | null): id is ColumnSetId {
  return id === 'overview' || id === 'all' || METRIC_GROUPS.some((group) => group === id);
}

export function columnSets(columns: readonly Column[]): ColumnSet[] {
  // The inspector's grouping only reads the id; the table columns carry the same metric ids.
  const groupOf = new Map<string, MetricGroup>();
  for (const { id, metrics } of groupMetrics(columns as unknown as readonly Metric[])) {
    for (const metric of metrics) groupOf.set(metric.id, GROUP_OVERRIDES.get(metric.id) ?? id);
  }
  const groups = new Map<MetricGroup, Column[]>();
  for (const column of columns) {
    const group = groupOf.get(column.id)!;
    groups.set(group, [...(groups.get(group) ?? []), column]);
  }
  const overview = columns.filter(({ id }) => OVERVIEW.includes(id));
  const themed = [...groups]
    .sort(([a], [b]) => groupOrder(a) - groupOrder(b))
    .map(([id, entries]) => ({ id, columns: entries }));
  return [
    ...(overview.length >= 2 && overview.length < columns.length
      ? [{ id: 'overview' as const, columns: overview }]
      : []),
    ...(themed.length > 1 ? themed : []),
    { id: 'all', columns: [...columns] },
  ];
}

/** Table order of the themes: people and work first, the game layer last. */
const ORDER: readonly MetricGroup[] = [
  'populationSettlement',
  'economyWork',
  'education',
  'terrainLandCover',
  'climateProtectedAreas',
  'heritageTourism',
  'yields',
  'populationModelInputs',
  'otherMetrics',
];
const groupOrder = (id: MetricGroup) => ORDER.indexOf(id);

/**
 * The set to show: the requested one if this level has it, else one that contains the sort column
 * (so a shared link sorted by any column shows that column), else the first set.
 */
export function chooseColumnSet(
  sets: readonly ColumnSet[],
  requested: ColumnSetId,
  sortKey: string,
): ColumnSetId {
  const has = (set: ColumnSet | undefined) =>
    !!set && (sortKey === 'name' || set.columns.some(({ id }) => id === sortKey));
  const wanted = sets.find(({ id }) => id === requested);
  if (has(wanted)) return requested;
  return (sets.find(has) ?? sets[0]).id;
}

/** Fixed decimals per unit so a column's numbers line up; unknown units follow their magnitude. */
const DIGITS: Record<string, number> = {
  persons: 0,
  nights: 0,
  monuments: 0,
  jobs: 0,
  pips: 0,
  m: 0,
  mm: 0,
  h: 0,
  'persons/km²': 1,
  'km²': 1,
  ha: 0,
  'MIO EUR': 1,
  '°C': 1,
  'nights/resident': 2,
  share: 1,
};

export function columnDigits(column: Pick<Column, 'unit' | 'values'>): number {
  const digits = DIGITS[column.unit];
  if (digits !== undefined) return digits;
  const magnitudes = column.values
    .filter((value): value is number => typeof value === 'number' && value !== 0)
    .map(Math.abs)
    .sort((a, b) => a - b);
  const median = magnitudes[Math.floor(magnitudes.length / 2)] ?? 0;
  return median >= 100 ? 0 : median >= 1 ? 1 : 2;
}

/**
 * Cell text for a numeric value: fixed decimals per column, shares as percentages in the inspector's
 * style ("3,5 %" in German, "3.5%" in English). Non-zero shares that would round to zero use "<".
 */
export function cellFormat(
  column: Pick<Column, 'unit' | 'values'>,
  language: Language,
): (value: number) => string {
  const digits = columnDigits(column);
  if (column.unit === 'share') {
    const format = new Intl.NumberFormat(language, {
      style: 'percent',
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
    const smallest = 10 ** -(digits + 2);
    return (value) =>
      value > 0 && value < smallest / 2 ? `< ${format.format(smallest)}` : format.format(value);
  }
  const format = new Intl.NumberFormat(language, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  return (value) => format.format(value);
}
