/**
 * The yields game layer of rules editions with yields (rules-0.4.0+): six pip columns `yield.<name>` with
 * whole pips 0–5 per tile. The release publishes no yield lenses; the web app derives them from the
 * metric catalogue. Kept small: this module is on the startup path (lens picker and deep links).
 */
import type {
  Label,
  Lens,
  Metric,
  MetricData,
  Release,
  ValueStatus,
} from '../core/release/release';

export const YIELDS = ['food', 'production', 'gold', 'science', 'culture', 'tourism'] as const;
export type YieldName = (typeof YIELDS)[number];
/** The six pips of a tile or the published municipality totals. */
export const MAX_PIPS = 5;

export const yieldMetricId = (name: YieldName) => `yield.${name}`;

export function yieldNameOf(metricId: string | null | undefined): YieldName | undefined {
  const name = metricId?.startsWith('yield.') ? metricId.slice(6) : '';
  return (YIELDS as readonly string[]).includes(name) ? (name as YieldName) : undefined;
}

/** The deep-link id of the total view; single yields use `yield-<name>`. */
export const TOTAL_LENS_ID = 'yields';
export const TOTAL_METRIC_ID = 'yield.total';
const TOTAL_LABEL: Label = { de: 'Erträge gesamt', en: 'All yields' };

/**
 * Fixed class bounds of the total view (sum of the six pips, 0–30), inclusive lower bounds. The middle
 * classes follow the Austrian rules-0.4.0 distribution (median 6, 90th percentile 16).
 */
export const TOTAL_BREAKS = [0, 3, 6, 10, 14, 20] as const;

/** The pip columns a release publishes, in the fixed yield order. */
export function releaseYields(release: Release | null | undefined): YieldName[] {
  if (!release) return [];
  return YIELDS.filter((name) => {
    const metric = release.metricsById.get(yieldMetricId(name));
    return metric?.method === 'rule' && metric.kind !== 'categorical';
  });
}

export function hasYields(release: Release | null | undefined): boolean {
  return releaseYields(release).length > 0;
}

const lensCache = new WeakMap<Release, Lens[]>();

/** The derived yield lenses: the total view (with two or more yields), then one per yield. */
export function yieldLenses(release: Release | null | undefined): Lens[] {
  if (!release) return [];
  const cached = lensCache.get(release);
  if (cached) return cached;
  const names = releaseYields(release);
  const lenses: Lens[] = names.map((name) => ({
    id: `yield-${name}`,
    label: release.metricsById.get(yieldMetricId(name))!.label,
    metric: yieldMetricId(name),
    palette: 'sequential',
  }));
  if (names.length > 1) {
    lenses.unshift({
      id: TOTAL_LENS_ID,
      label: TOTAL_LABEL,
      metric: TOTAL_METRIC_ID,
      palette: 'sequential',
    });
  }
  lensCache.set(release, lenses);
  return lenses;
}

export function isYieldLens(lens: Lens | null | undefined): boolean {
  return !!lens && (lens.metric === TOTAL_METRIC_ID || !!yieldNameOf(lens.metric));
}

/** The catalogue entry the legend, hover and inspector use for the total view. */
export function totalMetric(release: Release): Metric {
  const names = releaseYields(release);
  const sources = [
    ...new Set(names.flatMap((name) => release.metricsById.get(yieldMetricId(name))!.sources)),
  ];
  return {
    id: TOTAL_METRIC_ID,
    label: TOTAL_LABEL,
    unit: 'pips',
    kind: 'extensive',
    comparability: 'NATIONAL',
    method: 'rule',
    methodText: {
      de: 'Summe der Punkte aller Erträge des Kartenfelds.',
      en: 'Sum of the tile’s pips across all yields.',
    },
    referencePeriod: '',
    sources,
    scale: { type: 'linear', breaks: [...TOTAL_BREAKS] },
  };
}

/**
 * The total view: the sum of the tile's pips. A tile without a score for any yield has no total; it
 * keeps the status of the first such yield (in yield order), so the map hatches it as missing data.
 */
export function totalPips(columns: readonly MetricData[]): MetricData {
  const count = columns[0]?.values.length ?? 0;
  const values: (number | null)[] = new Array(count);
  const status: Partial<Record<string, ValueStatus>> = {};
  for (let tile = 0; tile < count; tile++) {
    let sum = 0;
    for (const column of columns) {
      const value = column.values[tile];
      if (typeof value !== 'number') {
        sum = NaN;
        status[tile] = column.status?.[tile] ?? 'missing';
        break;
      }
      sum += value;
    }
    values[tile] = Number.isNaN(sum) ? null : sum;
  }
  return { metric: TOTAL_METRIC_ID, values, status };
}

/** A municipality's published yield total: the value, or the status that explains its absence. */
export interface YieldTotal {
  name: YieldName;
  value: number | null;
  status?: ValueStatus;
}

/**
 * City View sums from the Explorer municipality columns (`explorer/municipality/yield.<name>.json`):
 * one entry per published yield and the overall total, which needs every yield's total.
 */
export function municipalityYields(
  columns: ReadonlyMap<
    string,
    { values: readonly unknown[]; status?: Partial<Record<string, ValueStatus>> }
  >,
  row: number,
  publishedCount?: number,
): { entries: YieldTotal[]; total: number | null } {
  const entries = YIELDS.flatMap((name): YieldTotal[] => {
    const column = columns.get(yieldMetricId(name));
    if (!column) return [];
    const status = column.status?.[row];
    const value = column.values[row];
    return [
      {
        name,
        value: !status && typeof value === 'number' && Number.isFinite(value) ? value : null,
        status,
      },
    ];
  });
  const total =
    entries.length &&
    entries.length === (publishedCount ?? entries.length) &&
    entries.every(({ value }) => value !== null)
      ? entries.reduce((sum, { value }) => sum + value!, 0)
      : null;
  return { entries, total };
}
