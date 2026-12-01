import { describe, expect, it } from 'vitest';
import type { ExplorerLevel, ExplorerTable } from './explorer-data';
import { formatHeaderGdp, headerTotals } from './header-totals';
import type { AdminUnit, Manifest } from './release';

const label = { en: 'Test', de: 'Test' };

function table(
  level: ExplorerLevel,
  rows: { id: string; parents?: string[]; pop: number | null; gdp: number | null }[],
): ExplorerTable {
  return {
    units: rows.map(({ id, parents = [] }) => ({
      id,
      name: id,
      parents,
      tiles: [0],
      labelTile: 0,
    })),
    columns: [
      { id: 'pop.total', unit: 'persons', values: rows.map(({ pop }) => pop) },
      { id: 'gdp.total', unit: 'MIO EUR', values: rows.map(({ gdp }) => gdp) },
    ].map((column) => ({
      ...column,
      column: column.id,
      level,
      label,
      kind: 'extensive',
      method: 'measured',
      aggregation: level === 'municipality' && column.id === 'pop.total' ? 'observation' : 'sum',
      sources: [],
    })),
  };
}

function release(countries: Manifest['countries'], ...tables: ExplorerTable[]) {
  return {
    manifest: { countries },
    units: tables.flatMap(({ units, columns }) =>
      units.map(({ id, name, parents }): AdminUnit => ({
        id,
        name,
        iso: id.slice(0, 2),
        parents,
        level: columns[0].level,
        code: id,
        centroid: [0, 0],
        tile: 0,
      })),
    ),
  };
}

describe('header totals', () => {
  it('uses exact Austria-like observations and coarser published GDP while excluding fog rows', () => {
    const municipalities = table('municipality', [
      { id: 'AT-a', parents: ['AT-d1', 'AT-nuts'], pop: 5_000_000, gdp: 270_102.36 },
      { id: 'AT-b', parents: ['AT-d2'], pop: 4_215_956, gdp: 207_571.31 },
      { id: 'CH-a', parents: ['CH-d'], pop: 170_000, gdp: 9000 },
    ]);
    const districts = table('district', [
      { id: 'AT-d1', pop: 5_000_000, gdp: 270_102.43 },
      { id: 'AT-d2', pop: 4_215_956, gdp: 207_571.37 },
      { id: 'CH-d', pop: 170_000, gdp: 9000 },
    ]);
    const world = release(
      [
        { iso: 'AT', role: 'full' },
        { iso: 'CH', role: 'fog' },
      ],
      municipalities,
      districts,
    );
    expect(headerTotals(world, municipalities, districts)).toEqual({
      population: 9_215_956,
      populationPartial: false,
      gdp: { value: 477_673.8, unit: 'MIO EUR', partial: false },
    });
  });

  it('includes fixture countries without districts and rounds fractional people after summing', () => {
    const municipalities = table('municipality', [
      { id: 'AT-a', parents: ['AT-d'], pop: 434_152.3, gdp: 23_793.54 },
      { id: 'LI-a', pop: 41_228.3, gdp: null },
      { id: 'CH-a', pop: 3000.5, gdp: 200 },
    ]);
    const districts = table('district', [{ id: 'AT-d', pop: 434_152.3, gdp: 23_793.57 }]);
    const world = release(
      [
        { iso: 'AT', role: 'full' },
        { iso: 'LI', role: 'full' },
        { iso: 'CH', role: 'fog' },
      ],
      municipalities,
      districts,
    );
    expect(headerTotals(world, municipalities, districts)).toEqual({
      population: 475_381,
      populationPartial: false,
      gdp: { value: 23_793.57, unit: 'MIO EUR', partial: true },
    });
  });

  it('uses municipalities when districts miss a municipality or count it twice', () => {
    const municipalities = table('municipality', [
      { id: 'AT-a', parents: ['AT-d1', 'AT-d2'], pop: 1, gdp: 1.22 },
      { id: 'AT-b', pop: 2, gdp: 1.35 },
    ]);
    const districts = table('district', [
      { id: 'AT-d1', pop: 1, gdp: 1.22 },
      { id: 'AT-d2', pop: 1, gdp: 1.22 },
    ]);
    const world = release([{ iso: 'AT', role: 'full' }], municipalities, districts);
    expect(headerTotals(world, municipalities, districts)).toEqual({
      population: 3,
      populationPartial: false,
      gdp: { value: 2.57, unit: 'MIO EUR', partial: false },
    });
  });

  it('marks each total partial when a reporting country has missing or suppressed observations', () => {
    const municipalities = table('municipality', [
      { id: 'AT-a', parents: ['AT-d'], pop: 100, gdp: 8 },
      { id: 'AT-b', parents: ['AT-d'], pop: null, gdp: 5 },
      { id: 'LI-a', pop: 50, gdp: 2 },
    ]);
    municipalities.columns[0].status = { '1': 'missing' };
    municipalities.columns[1].status = { '1': 'suppressed' };
    const districts = table('district', [{ id: 'AT-d', pop: 100, gdp: 8 }]);
    const world = release(
      [
        { iso: 'AT', role: 'full' },
        { iso: 'LI', role: 'full' },
      ],
      municipalities,
      districts,
    );
    expect(headerTotals(world, municipalities, districts)).toEqual({
      population: 150,
      populationPartial: true,
      gdp: { value: 10, unit: 'MIO EUR', partial: true },
    });
  });

  it('keeps an observed zero and omits unpublished totals', () => {
    const municipalities = table('municipality', [{ id: 'AT-a', pop: 0, gdp: null }]);
    municipalities.columns[1].status = { '0': 'suppressed' };
    const world = release([{ iso: 'AT', role: 'full' }], municipalities);
    expect(headerTotals(world, municipalities)).toEqual({
      population: 0,
      populationPartial: false,
      gdp: null,
    });
    expect(headerTotals(world)).toEqual({ population: null, populationPartial: false, gdp: null });
  });
});

it('formats billions compactly and preserves the exact euro total and partial flag', () => {
  const gdp = { value: 477_699.52, unit: 'MIO EUR', partial: true };
  expect(formatHeaderGdp(gdp, 'en')).toEqual({
    display: '€477.7 bn',
    exact: '€477,699,520,000',
    partial: true,
  });
  expect(formatHeaderGdp(gdp, 'de')).toEqual({
    display: '477,7 Mrd. €',
    exact: '477.699.520.000 €',
    partial: true,
  });
  expect(formatHeaderGdp({ ...gdp, value: 734.17 }, 'en').display).toBe('€734.2 m');
});
