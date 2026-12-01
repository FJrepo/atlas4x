import type { PopulationTrend } from '../core/release/explorer-data';
import type { ValueStatus } from '../core/release/release';

/** SVG coordinates use the published year spacing and leave padding for the stroke. */
export function populationTrendRow(data: PopulationTrend, index: number) {
  const values = data.values[index];
  const status = data.status?.[index];
  if (status || !values) {
    const reason: ValueStatus | 'unspecified' = status ?? 'unspecified';
    return { status: reason };
  }
  const startYear = data.years[0];
  const endYear = data.years[data.years.length - 1];
  const first = values[0];
  const last = values[values.length - 1];
  const minimum = Math.min(...values);
  const spread = Math.max(...values) - minimum;
  const points = values.map((value, index) => {
    const x = 2 + (116 * (data.years[index] - startYear)) / (endYear - startYear);
    const y = spread === 0 ? 17 : 30 - (26 * (value - minimum)) / spread;
    return x.toFixed(2) + ',' + y.toFixed(2);
  });
  return {
    status: null,
    startYear,
    endYear,
    points: points.join(' '),
    observations: data.years.map((year, index) => ({ year, value: values[index] })),
    change: last - first,
    relative: first > 0 ? (last - first) / first : null,
  };
}
