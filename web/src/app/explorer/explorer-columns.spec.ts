import type { ExplorerTable } from '../core/release/explorer-data';
import { cellFormat, chooseColumnSet, columnDigits, columnSets } from './explorer-columns';

type Column = ExplorerTable['columns'][number];

const column = (id: string, unit = 'persons', values: Column['values'] = []): Column => ({
  id,
  column: id,
  level: 'municipality',
  label: { en: id, de: id },
  unit,
  kind: unit === 'class' ? 'categorical' : 'extensive',
  method: 'measured',
  aggregation: 'sum',
  sources: [],
  values,
});

const ids = (columns: readonly Column[]) => columns.map(({ id }) => id);

describe('column sets', () => {
  const columns = [
    column('pop.total'),
    column('pop.density', 'persons/km²'),
    column('area.km2', 'km²'),
    column('gdp.total', 'MIO EUR'),
    column('built.share', 'share'),
    column('unemployment.aest', 'share'),
    column('climate.temperature', '°C'),
    column('terrain.dominant', 'class'),
    column('yield.food', 'pips'),
  ];

  it('offers an overview, the inspector themes in table order and all columns', () => {
    const sets = columnSets(columns);
    expect(sets.map(({ id }) => id)).toEqual([
      'overview',
      'populationSettlement',
      'economyWork',
      'terrainLandCover',
      'climateProtectedAreas',
      'yields',
      'all',
    ]);
    expect(ids(sets[0].columns)).toEqual([
      'pop.total',
      'pop.density',
      'area.km2',
      'gdp.total',
      'unemployment.aest',
      'climate.temperature',
      'terrain.dominant',
    ]);
    // Area joins the settlement theme in catalogue order.
    expect(ids(sets[1].columns)).toEqual(['pop.total', 'pop.density', 'area.km2', 'built.share']);
    expect(sets.at(-1)!.columns).toHaveLength(columns.length);
  });

  it('skips the overview and themes when they would repeat all columns', () => {
    const sets = columnSets([column('pop.total'), column('pop.density', 'persons/km²')]);
    expect(sets.map(({ id }) => id)).toEqual(['all']);
  });

  it('keeps the requested set unless it hides the sort column', () => {
    const sets = columnSets(columns);
    expect(chooseColumnSet(sets, 'yields', 'name')).toBe('yields');
    expect(chooseColumnSet(sets, 'overview', 'pop.total')).toBe('overview');
    expect(chooseColumnSet(sets, 'overview', 'yield.food')).toBe('yields');
    expect(chooseColumnSet(sets, 'heritageTourism', 'name')).toBe('overview');
  });
});

describe('cell format', () => {
  it('uses fixed decimals per unit', () => {
    expect(columnDigits(column('a', 'persons'))).toBe(0);
    expect(columnDigits(column('a', 'MIO EUR'))).toBe(1);
    expect(columnDigits(column('a', 'nights/resident'))).toBe(2);
    expect(cellFormat(column('a', 'MIO EUR'), 'en')(198.09)).toBe('198.1');
    expect(cellFormat(column('a', 'MIO EUR'), 'en')(12)).toBe('12.0');
    expect(cellFormat(column('a', 'km²'), 'de')(1986)).toBe('1.986,0');
    expect(cellFormat(column('a', 'persons'), 'de')(2040914)).toBe('2.040.914');
  });

  it('derives decimals for unknown units from the magnitude of the values', () => {
    expect(columnDigits(column('a', 'kWh', [0, 1200, 900, 1500]))).toBe(0);
    expect(columnDigits(column('a', 'kWh', [0, 12, 9, 15]))).toBe(1);
    expect(columnDigits(column('a', 'kWh', [0, 0.12, 0.09, null]))).toBe(2);
  });

  it('formats shares like the inspector with one decimal', () => {
    const en = cellFormat(column('a', 'share'), 'en');
    const de = cellFormat(column('a', 'share'), 'de');
    expect(en(0.0347)).toBe('3.5%');
    expect(de(0.035)).toBe('3,5 %');
    expect(de(0.625)).toBe('62,5 %');
    expect(de(0)).toBe('0,0 %');
    expect(de(0.0001)).toBe('< 0,1 %');
    expect(en(0.0005)).toBe('0.1%');
  });
});
