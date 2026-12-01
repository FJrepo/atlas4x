import { formatGdpPerPerson } from './profile';
import type { ExplorerTable } from '../core/release/explorer-data';
import type { Municipality, MunicipalityColumn } from './municipalities';
import {
  allocateFigures,
  comparisonValue,
  DERIVED,
  niceStep,
  pictogramScale,
  rankAmong,
  standout,
  STANDOUT_HIGH,
  STANDOUT_LOW,
} from './profile';

describe('standout thresholds', () => {
  it('flags values at least 1.5× or at most 0.67× the national value', () => {
    expect(STANDOUT_HIGH).toBe(1.5);
    expect(STANDOUT_LOW).toBe(0.67);
    expect(standout(15, 10)).toBe('high');
    expect(standout(14.99, 10)).toBeNull();
    expect(standout(6.7, 10)).toBe('low');
    expect(standout(6.71, 10)).toBeNull();
    expect(standout(0, 10)).toBe('low');
  });

  it('never flags without a positive national value or a value', () => {
    expect(standout(5, 0)).toBeNull();
    expect(standout(null, 10)).toBeNull();
    expect(standout(5, null)).toBeNull();
    expect(standout(-1, 10)).toBeNull();
  });
});

describe('pictogram scaling', () => {
  it('rounds the scale up to 1, 2, 2.5 or 5 × 10^k', () => {
    expect(niceStep(15_349)).toBe(20_000);
    expect(niceStep(2_100)).toBe(2_500);
    expect(niceStep(4_000)).toBe(5_000);
    expect(niceStep(1_000)).toBe(1_000);
    expect(niceStep(0.4)).toBe(1);
    expect(niceStep(0)).toBe(1);
  });

  it('puts the largest value into at most 20 figures, in halves', () => {
    const scale = pictogramScale([306_971, 218_216]);
    expect(scale.perFigure).toBe(20_000);
    expect(scale.figures).toEqual([15.5, 11]);
    expect(Math.max(...pictogramScale([2_040_914, 1_200_000]).figures)).toBeLessThanOrEqual(20);
  });

  it('shows at least half a figure for small non-zero values', () => {
    expect(pictogramScale([100_000, 10]).figures).toEqual([20, 0.5]);
    expect(pictogramScale([100, 0]).figures).toEqual([20, 0]);
  });

  it('splits rows by the largest remainder so the parts add up', () => {
    expect(allocateFigures([0.31, 0.48], 20)).toEqual([6, 10, 4]);
    expect(allocateFigures([0.5, 0.5], 20)).toEqual([10, 10, 0]);
    expect(allocateFigures([0.333, 0.333], 10).reduce((a, b) => a + b)).toBe(10);
    expect(allocateFigures([0.8, 0.4], 10)).toEqual([7, 3]);
  });
});

describe('release comparisons', () => {
  const column = (
    id: string,
    kind: MunicipalityColumn['kind'],
    values: (number | null)[],
  ): MunicipalityColumn =>
    ({
      id,
      level: 'municipality',
      label: { de: id, en: id },
      unit: '',
      kind,
      method: 'measured',
      aggregation: 'sum',
      sources: [],
      column: id,
      values,
    }) as ExplorerTable['columns'][number];
  const rows = [0, 1, 2].map((index) => ({ index }) as Municipality);
  const columns = new Map(
    [
      column('pop.total', 'extensive', [100, 300, 600]),
      column('area.km2', 'extensive', [10, 10, 80]),
      column('gdp.total', 'extensive', [1, 3, null]),
      {
        ...column('education.tertiary', 'intensive', [0.5, 0.1, 0.2]),
        comparisonByCountry: { AT: 0.23, LI: 0.26 },
      },
      column('unemployment.aest', 'intensive', [0.5, 0.1, 0.2]),
      column('tourism.summer.nights', 'extensive', [10, 2000, 100]),
      column('tourism.winter.nights', 'extensive', [0, null, 600]),
      column('built.share', 'intensive', [0.5, 0.1, 0.0]),
    ].map((entry) => [entry.id, entry]),
  );

  it('sums counts and divides sums for per-person values', () => {
    expect(comparisonValue(columns, rows, 'pop.total', 'AT')).toEqual({ value: 1000, count: 3 });
    // GDP per person only over municipalities with both values: (1 + 3) M€ / 400 people
    expect(comparisonValue(columns, rows, 'gdpPerPerson', 'AT')).toEqual({
      value: 10_000,
      count: 2,
    });
    expect(comparisonValue(columns, rows, 'pop.density', 'AT')).toEqual({ value: 10, count: 3 });
  });

  it('uses published eligible-population comparisons and weights land shares by area', () => {
    expect(comparisonValue(columns, rows, 'education.tertiary', 'AT')).toEqual({
      value: 0.23,
      count: 3,
    });
    expect(comparisonValue(columns, rows, 'education.tertiary', 'LI')).toEqual({
      value: 0.26,
      count: 3,
    });
    expect(comparisonValue(columns, rows, 'unemployment.aest', 'AT')).toBeNull();
    expect(comparisonValue(columns, rows, 'built.share', 'AT')).toEqual({ value: 0.06, count: 3 });
  });

  it('uses only complete tourism reporting periods, including reported zero', () => {
    expect(DERIVED.nightsPerResident(columns, rows[0])).toBe(0.1);
    expect(DERIVED.nightsPerResident(columns, rows[1])).toBeNull();
    expect(comparisonValue(columns, rows, 'nightsPerResident', 'AT')).toEqual({
      value: 710 / 700,
      count: 2,
    });
  });

  it('ranks with shared ranks for ties', () => {
    expect(rankAmong(3, [5, 3, 3, null, 1])).toEqual({ rank: 2, count: 4 });
    expect(rankAmong(null, [1])).toBeNull();
  });
});

it('rounds allocated GDP per person for display and keeps measured precision', () => {
  expect(formatGdpPerPerson(49_906, 'de', true)).toMatch(/^50\.000\s€$/u);
  expect(formatGdpPerPerson(49_906, 'en', true)).toBe('€50,000');
  expect(formatGdpPerPerson(49_906, 'en', false)).toBe('€49,906');
});
