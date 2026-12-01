import type { AdminUnit } from '../core/release/release';
import {
  filterMunicipalities,
  municipalities,
  qualifyingCities,
  rankIn,
  terrainMix,
  type MunicipalityColumn,
} from './municipalities';

const admin = (
  id: string,
  level: AdminUnit['level'],
  parents: string[] = [],
  iso = 'XX',
): AdminUnit => ({ id, level, parents, iso, name: id, code: id, tile: 0, centroid: [0, 0] });

const admins = [
  admin('a', 'municipality', ['district']),
  admin('b', 'municipality', ['district']),
  admin('c', 'municipality', ['other district']),
  admin('d', 'municipality', ['other district']),
  admin('e', 'municipality', [], 'YY'),
  admin('f', 'municipality', ['small district']),
  admin('g', 'municipality', ['small district']),
  admin('district', 'district', ['state']),
  admin('other district', 'district', ['other state']),
  admin('small district', 'district', ['state']),
  admin('state', 'state'),
  admin('other state', 'state'),
];

const pop: MunicipalityColumn = {
  id: 'pop.total',
  column: 'pop.total',
  level: 'municipality',
  label: { en: 'Population', de: 'Bevölkerung' },
  unit: 'persons',
  kind: 'extensive',
  method: 'measured',
  aggregation: 'observation',
  sources: [],
  values: [5_000, 4_999, 5_000, null, 10_000, 10, 99_999],
  status: { 3: 'missing', 6: 'suppressed' },
};

const rows = municipalities(
  {
    units: admins
      .filter(({ level }) => level === 'municipality')
      .map(({ id, name, parents }) => ({ id, name, parents, tiles: [0], labelTile: 0 })),
    columns: [pop],
  },
  admins,
);

describe('City View calculations', () => {
  it('resolves a district and its state even through indirect membership', () => {
    expect(rows[0].districts.map(({ id }) => id)).toEqual(['district']);
    expect(rows[0].states.map(({ id }) => id)).toEqual(['state']);
  });

  it('includes the population threshold and each district leader, excluding suppressed data', () => {
    expect(qualifyingCities(rows, pop).map(({ row }) => row.id)).toEqual(['e', 'a', 'c', 'f']);
    expect(qualifyingCities(rows)).toEqual([]);
    const tied = { ...pop, values: [1, 1, 2, null, 0, 0, null] };
    expect(qualifyingCities(rows, tied).map(({ row }) => row.id)).toEqual(['c', 'a', 'f']);
  });

  it('uses official status for cities and markets, even with no published population', () => {
    const official = municipalities(
      { units: rows, columns: [pop] },
      admins.map((unit): AdminUnit => {
        if (unit.id === 'a') return { ...unit, status: 'statutory-city' };
        if (unit.id === 'd') return { ...unit, status: 'market' };
        if (unit.id === 'f') return { ...unit, status: 'town' };
        return unit;
      }),
    );
    expect(filterMunicipalities(official, 'cities', pop).map(({ row }) => row.id)).toEqual([
      'a',
      'f',
    ]);
    expect(filterMunicipalities(official, 'markets', pop)).toEqual([
      { row: official[3], population: null },
    ]);
    expect(filterMunicipalities(official, 'population', pop).map(({ row }) => row.id)).toEqual([
      'e',
      'a',
      'c',
    ]);
  });

  it('searches all municipalities even when the browse filter excludes the match', () => {
    const named = rows.map((row) => (row.id === 'b' ? { ...row, name: 'Möding' } : row));
    expect(filterMunicipalities(named, 'cities', pop, ' moding ')).toEqual([
      { row: named[1], population: 4_999 },
    ]);
    expect(filterMunicipalities(named, 'population', pop, 'MÖDING')).toHaveLength(1);
    expect(filterMunicipalities(rows, 'all', pop)).toHaveLength(rows.length);
  });

  it('ranks reported observations within the matching country and state, with gaps after ties', () => {
    const national = (r: (typeof rows)[number]) => r.iso === 'XX';
    const state = (r: (typeof rows)[number]) => r.states.some(({ id }) => id === 'state');
    expect(rankIn(pop, rows[0], rows, national)).toEqual({ rank: 1, count: 4 });
    expect(rankIn(pop, rows[2], rows, national)).toEqual({ rank: 1, count: 4 });
    expect(rankIn(pop, rows[1], rows, national)).toEqual({ rank: 3, count: 4 });
    expect(rankIn(pop, rows[1], rows, state)).toEqual({ rank: 2, count: 3 });
    expect(rankIn(pop, rows[3], rows, national)).toBeNull();
    expect(rankIn(pop, rows[6], rows, state)).toBeNull();
  });

  it('counts intersecting hexes by published terrain including the unavailable group', () => {
    expect(
      terrainMix([0, 1, 2, 3, 4], {
        metric: 'terrain.class',
        values: ['water', 'hills', null, 'water', 'forest'],
        status: { 4: 'outside' },
      }),
    ).toEqual([
      ['water', 2],
      ['hills', 1],
      [null, 2],
    ]);
  });
});
