import type { ExplorerTable } from '../core/release/explorer-data';
import type { MetricValue } from '../core/release/release';
import { explorerRows, visibleRows } from './explorer-rows';
import {
  austriaMedian,
  brushedUnits,
  defaultLogScale,
  labelCandidates,
  logAxisMaximum,
  placePlotLabel,
  populationDiameter,
  scatterData,
} from './scatter-data';

const rows = explorerRows(
  Array.from({ length: 7 }, (_, i) => ({
    id: String(i),
    name: String(i),
    parents: [],
    tiles: [i],
    labelTile: i,
  })),
  new Map(),
);
const column = (
  values: MetricValue[],
  status?: ExplorerTable['columns'][number]['status'],
): ExplorerTable['columns'][number] => ({
  id: 'value',
  column: 'value',
  level: 'municipality',
  kind: 'intensive',
  label: { en: 'Value', de: 'Wert' },
  sources: [],
  method: 'measured',
  aggregation: 'observation',
  unit: 'm',
  values,
  status,
});

const x = column([0, 1, -2, 10, null, 100, 0.01], { 5: 'suppressed' });
const y = column([1, 0, 3, 10, 25, 4, 0.1]);

describe('Explorer scatter', () => {
  it('defaults population and positive right-skewed columns to log', () => {
    expect(defaultLogScale({ ...column([200, 1_000, 1_900_000]), id: 'pop.total' })).toBe(true);
    const skewed = [1, 2, 3, 4, 5, 6, 60, 80, 100, 200];
    expect(defaultLogScale(column(skewed))).toBe(true);
    expect(defaultLogScale(column([-1, ...skewed]))).toBe(false);
    expect(defaultLogScale(column([0, 0, ...skewed]))).toBe(false);
    expect(defaultLogScale(column([1, 2, 3, 4, 5, 6]))).toBe(false);
  });

  it('plots zero and negatives on linear axes and counts unpublished rows once', () => {
    const data = scatterData(rows, x, y, false, false);
    expect(data.points.map(({ x, y }) => [x, y])).toEqual([
      [0, 1],
      [1, 0],
      [-2, 3],
      [10, 10],
      [0.01, 0.1],
    ]);
    expect(data).toMatchObject({ missing: 2, nonPositive: 0 });
  });

  it('excludes only non-positive values on the selected logarithmic axes', () => {
    expect(scatterData(rows, x, y, true, false)).toMatchObject({ missing: 2, nonPositive: 2 });
    expect(scatterData(rows, x, y, false, true)).toMatchObject({ missing: 2, nonPositive: 1 });
    const both = scatterData(rows, x, y, true, true);
    expect(both).toMatchObject({ missing: 2, nonPositive: 3 });
    expect(both.points.map(({ row }) => row.id)).toEqual(['3', '6']);
  });

  it('rounds the plotted log extent without adding a decade', () => {
    const { points } = scatterData(rows, x, y, true, true);
    expect(logAxisMaximum(points, 'x')).toBe(11);
    expect(logAxisMaximum([{ row: rows[0], x: 2_040_914, y: 0.034 }], 'x')).toBe(2_200_000);
    expect(logAxisMaximum([{ row: rows[0], x: 2_040_914, y: 0.034 }], 'y')).toBeCloseTo(0.036);
    expect(logAxisMaximum([], 'y')).toBeUndefined();
  });

  it('brushes inclusive values in either drag direction and combines the result with table filters', () => {
    const { points } = scatterData(rows, x, y, true, true);
    const brush = brushedUnits(points, [
      [10, 0.01],
      [10, 0.1],
    ]);
    expect([...brush]).toEqual(['3', '6']);
    const collator = new Intl.Collator('en');
    expect(
      visibleRows(rows, '', '', undefined, false, collator, brush).map(({ id }) => id),
    ).toEqual(['3', '6']);
    expect(
      visibleRows(rows, '6', '', undefined, false, collator, brush).map(({ id }) => id),
    ).toEqual(['6']);
    expect(visibleRows(rows, '', '', undefined, false, collator, new Set())).toEqual([]);
  });

  it('uses the published Austrian values for each median independently', () => {
    const units = rows.map((row, i) => ({ ...row, id: i === 2 ? 'LI:2' : `AT:${i}` }));
    expect(austriaMedian(units, x)).toBe(0.505);
    expect(austriaMedian(units, y)).toBe(2.5);
    expect(austriaMedian([units[2]], x)).toBeNull();
  });

  it('uses bounded area-proportional population sizes', () => {
    expect(populationDiameter(16_000, 16_000)).toBe(16);
    expect(populationDiameter(4_000, 16_000)).toBe(8);
    expect(populationDiameter(1_000, 16_000)).toBe(4);
    expect(populationDiameter(1_000_000, 16_000)).toBe(16);
    expect(populationDiameter(null, 16_000)).toBe(4);
  });

  it('adds distinct logarithmic-X and linear-Y extremes to the eight largest places', () => {
    const marks = Array.from({ length: 13 }, (_, index) => ({
      row: { ...rows[0], index },
      x: index === 11 ? 1 : 100 + index,
      y: index === 12 ? 100 : index,
      population: 100 - index,
    }));
    const names = labelCandidates(marks, true, false).map(({ row }) => row.index);
    expect(names.slice(0, 8)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(names.slice(8)).toEqual([11, 12, 10]);
  });

  it('tries the other side of a label collision and skips boxes wider than the plot', () => {
    const bounds = { x: 0, y: 0, width: 100, height: 100 };
    const first = placePlotLabel([50, 50], 5, [20, 10], bounds, [])!;
    expect(first).toEqual({ x: 55, y: 45, width: 20, height: 10 });
    expect(placePlotLabel([50, 50], 5, [20, 10], bounds, [first])).toEqual({
      x: 25,
      y: 45,
      width: 20,
      height: 10,
    });
    expect(placePlotLabel([50, 50], 5, [110, 10], bounds, [])).toBeUndefined();
  });
});
