/**
 * What the map needs once a yield lens opens: the pip columns, the fills and the legend thresholds.
 * Loaded on the first yield lens, so none of it is on the startup path.
 */
import type { Label, Lens, MetricData, Release } from '../core/release/release';
import { retryFetch } from '../core/release/retry-fetch';
import type { YieldPipMode } from '../map/pixi-yield-pips';
import { scoreValue } from './yield-explain';
import { totalLensStyle, yieldLensStyle } from './yield-style';
import { TOTAL_METRIC_ID, releaseYields, totalPips, yieldMetricId, type YieldName } from './yields';

export { totalLensStyle, yieldLensStyle };

export type YieldLensData = MetricData & {
  yieldPipColumns?: Extract<YieldPipMode, { kind: 'total' }>['columns'];
};

/** Load the total and its badges from the same columns. */
export async function loadYieldLens(release: Release, lens: Lens): Promise<YieldLensData> {
  if (lens.metric !== TOTAL_METRIC_ID) return release.metric(lens.metric);
  const names = releaseYields(release);
  const columns = await Promise.all(
    names.map((name) => retryFetch(() => release.metric(yieldMetricId(name)))),
  );
  return {
    ...totalPips(columns),
    yieldPipColumns: columns.map(({ values }, index) => ({ name: names[index], values })),
  };
}

/** Legend swatch labels from the rule's thresholds: "0: < 5.000", "1: ≥ 5.000" … */
export function thresholdLabels(name: YieldName, thresholds: readonly number[]): Label[] {
  return Array.from({ length: thresholds.length + 1 }, (_, pips) => {
    const text = (language: 'de' | 'en') =>
      pips === 0
        ? `0: < ${scoreValue(name, thresholds[0], language)}`
        : `${pips}: ≥ ${scoreValue(name, thresholds[pips - 1], language)}`;
    return { de: text('de'), en: text('en') };
  });
}
