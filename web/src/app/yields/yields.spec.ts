import type { ExplorerTable } from '../core/release/explorer-data';
import type { Municipality } from '../city/municipalities';
import type { Metric, MetricData, Release } from '../core/release/release';
import { topYieldMunicipality } from './yield-leader';
import { loadYieldLens, thresholdLabels } from './yield-map';
import {
  TOTAL_LENS_ID,
  TOTAL_METRIC_ID,
  hasYields,
  isYieldLens,
  municipalityYields,
  releaseYields,
  totalMetric,
  totalPips,
  yieldLenses,
  yieldNameOf,
} from './yields';

const label = (text: string) => ({ de: text, en: text });

function pipMetric(id: string, sources = ['src']): Metric {
  return {
    id,
    label: label(id),
    unit: 'pips',
    kind: 'extensive',
    comparability: 'NATIONAL',
    method: 'rule',
    methodText: label(id),
    referencePeriod: '2026',
    sources,
    scale: { type: 'linear', breaks: [0, 1, 2, 3, 4, 5] },
  };
}

function release(ids: string[], columns: Record<string, MetricData> = {}): Release {
  const metrics = ids.map((id, index) => pipMetric(id, [`src-${index % 2}`]));
  return {
    metrics,
    metricsById: new Map(metrics.map((metric) => [metric.id, metric])),
    metric: async (id: string) => columns[id],
  } as unknown as Release;
}

describe('yield lenses', () => {
  it('derives the total view and one lens per published yield in the fixed order', () => {
    const subject = release(['yield.tourism', 'pop.total', 'yield.food', 'yield.gold']);
    expect(releaseYields(subject)).toEqual(['food', 'gold', 'tourism']);
    const lenses = yieldLenses(subject);
    expect(lenses.map(({ id }) => id)).toEqual([
      TOTAL_LENS_ID,
      'yield-food',
      'yield-gold',
      'yield-tourism',
    ]);
    expect(lenses[1].metric).toBe('yield.food');
    // Stable identities: the scene compares lenses by reference.
    expect(yieldLenses(subject)).toBe(lenses);
    expect(lenses.every(isYieldLens)).toBe(true);
    expect(
      isYieldLens({
        id: 'population',
        metric: 'pop.total',
        label: label('x'),
        palette: 'sequential',
      }),
    ).toBe(false);
  });

  it('offers no total for a single yield and nothing for releases without yields', () => {
    expect(yieldLenses(release(['yield.culture'])).map(({ id }) => id)).toEqual(['yield-culture']);
    expect(yieldLenses(release(['pop.total']))).toEqual([]);
    expect(hasYields(release(['pop.total']))).toBe(false);
    expect(hasYields(null)).toBe(false);
    // Only rule outputs count: a measured column named yield.* is not a pip column.
    const measured = release(['yield.food']);
    (measured.metricsById.get('yield.food') as { method: string }).method = 'measured';
    expect(hasYields(measured)).toBe(false);
  });

  it('names yields from metric ids', () => {
    expect(yieldNameOf('yield.science')).toBe('science');
    expect(yieldNameOf('yield.total')).toBeUndefined();
    expect(yieldNameOf('yield.weather')).toBeUndefined();
    expect(yieldNameOf(null)).toBeUndefined();
  });

  it('describes the total view with the union of the yields’ sources', () => {
    const metric = totalMetric(release(['yield.food', 'yield.gold', 'yield.science']));
    expect(metric.id).toBe(TOTAL_METRIC_ID);
    expect(metric.unit).toBe('pips');
    expect(metric.sources).toEqual(['src-0', 'src-1']);
  });
});

describe('total pips', () => {
  it('sums the pips and keeps the first unavailable yield’s status', () => {
    const food: MetricData = {
      metric: 'yield.food',
      values: [1, 5, null, 0],
      status: { 2: 'not_reported' },
    };
    const gold: MetricData = { metric: 'yield.gold', values: [2, 5, 3, null] };
    const total = totalPips([food, gold]);
    expect(total.metric).toBe(TOTAL_METRIC_ID);
    expect(total.values).toEqual([3, 10, null, null]);
    expect(total.status).toEqual({ 2: 'not_reported', 3: 'missing' });
  });

  it('loads every pip column for the total view and one column for a single yield', async () => {
    const columns = {
      'yield.food': { metric: 'yield.food', values: [1, 2] },
      'yield.gold': { metric: 'yield.gold', values: [3, 0] },
    };
    const subject = release(['yield.food', 'yield.gold'], columns);
    const [total, food] = yieldLenses(subject);
    expect((await loadYieldLens(subject, total)).values).toEqual([4, 2]);
    expect(await loadYieldLens(subject, food)).toBe(columns['yield.food']);
  });

  it('labels the legend swatches with the rule thresholds', () => {
    const labels = thresholdLabels('tourism', [5000, 25000, 100000, 250000, 500000]);
    expect(labels.map(({ de }) => de)).toEqual([
      '0: < 5.000',
      '1: ≥ 5.000',
      '2: ≥ 25.000',
      '3: ≥ 100.000',
      '4: ≥ 250.000',
      '5: ≥ 500.000',
    ]);
    expect(thresholdLabels('gold', [5, 25])[1].en).toBe('1: ≥ €5 million');
  });
});

describe('municipality yield sums', () => {
  it('reads the published totals and sums them only when every yield has one', () => {
    const columns = new Map([
      ['yield.food', { values: [6, 3, null] }],
      ['yield.gold', { values: [30, 1, 4], status: { 1: 'missing' as const } }],
    ]);
    expect(municipalityYields(columns, 0)).toEqual({
      entries: [
        { name: 'food', value: 6, status: undefined },
        { name: 'gold', value: 30, status: undefined },
      ],
      total: 36,
    });
    const partial = municipalityYields(columns, 1);
    expect(partial.entries[1]).toEqual({ name: 'gold', value: null, status: 'missing' });
    expect(partial.total).toBeNull();
    expect(municipalityYields(columns, 2).total).toBeNull();
    const interrupted = new Map(columns);
    interrupted.delete('yield.food');
    expect(municipalityYields(interrupted, 0, columns.size)).toMatchObject({ total: null });
    expect(municipalityYields(interrupted, 0, columns.size).entries).toHaveLength(columns.size - 1);
    expect(municipalityYields(new Map(), 0)).toEqual({ entries: [], total: null });
  });
});

describe('the advisors’ yield line', () => {
  it('names the municipality with the most pips among those with every total', () => {
    const column = (id: string, values: (number | null)[]) =>
      ({ id, values }) as unknown as ExplorerTable['columns'][number];
    const table = {
      units: [],
      columns: [column('yield.food', [5, 9, 30, 9]), column('yield.gold', [4, 1, null, 1])],
    } as ExplorerTable;
    const rows = ['A', 'B', 'C', 'D'].map(
      (name, index) =>
        ({ id: name, name, index, iso: 'AT', states: [] }) as unknown as Municipality,
    );
    // C has the most food but no gold total; B and D tie, and B comes first.
    expect(topYieldMunicipality(table, rows, () => true)).toEqual({
      id: 'B',
      name: 'B',
      total: 10,
      count: 3,
    });
    expect(topYieldMunicipality(table, rows, ({ name }) => name === 'A')).toEqual({
      id: 'A',
      name: 'A',
      total: 9,
      count: 1,
    });
    expect(topYieldMunicipality(table, rows, () => false)).toBeNull();
  });
});
