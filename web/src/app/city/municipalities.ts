import { numericValue, type ExplorerTable, type ExplorerUnit } from '../core/release/explorer-data';
import { indexPlaceName, placeNameMatcher, type PlaceNames } from '../core/place-name';
import { adminSearchNames } from '../core/release/places';
import type { AdminUnit, MetricData, Release } from '../core/release/release';

export const POPULATION = 'pop.total';
export const CITY_POPULATION = 5_000;
export type MunicipalityColumn = ExplorerTable['columns'][number];
export const CITY_FILTERS = ['cities', 'markets', 'population', 'all'] as const;
export type CityFilter = (typeof CITY_FILTERS)[number];

export interface Municipality extends ExplorerUnit, PlaceNames {
  index: number;
  iso?: string;
  status?: AdminUnit['status'];
  states: AdminUnit[];
  districts: AdminUnit[];
}

export async function municipalityTable(
  release: Release,
  columns?: readonly string[],
  allowPartial?: boolean,
) {
  const explorer = release.explorer;
  const catalog = await explorer?.catalog();
  if (catalog?.levels.some(({ id }) => id === 'municipality')) {
    return explorer!.level('municipality', columns, allowPartial);
  }
  return { units: [], columns: [] } satisfies ExplorerTable;
}

export function municipalities(table: ExplorerTable, units: readonly AdminUnit[]): Municipality[] {
  const byId = new Map(units.map((unit) => [unit.id, unit]));
  return table.units.map((unit, index) => {
    const admin = byId.get(unit.id);
    const parents = new Set([...unit.parents, ...(admin?.parents ?? [])]);
    const states: AdminUnit[] = [];
    const districts: AdminUnit[] = [];
    for (const id of parents) {
      const parent = byId.get(id);
      if (!parent) continue;
      if (parent.level === 'state') states.push(parent);
      if (parent.level === 'district') districts.push(parent);
      for (const ancestor of parent.parents) parents.add(ancestor);
    }
    return {
      ...unit,
      ...adminSearchNames(admin),
      index,
      iso: admin?.iso,
      status: admin?.status,
      states,
      districts,
    };
  });
}

export function filterMunicipalities(
  rows: Municipality[],
  filter: CityFilter,
  population?: MunicipalityColumn,
  query = '',
): { row: Municipality; population: number | null }[] {
  const match = placeNameMatcher(query);
  return rows
    .flatMap((row) => {
      const value = population ? numericValue(population, row.index) : null;
      const included =
        filter === 'population'
          ? value !== null && value >= CITY_POPULATION
          : filter === 'markets'
            ? row.status === 'market'
            : row.status === 'statutory-city' || row.status === 'town';
      const rank = match ? match(indexPlaceName(row)) : filter === 'all' || included ? 0 : 4;
      return rank < 4 ? [{ row, population: value, rank }] : [];
    })
    .sort(
      (a, b) =>
        a.rank - b.rank || (b.population ?? -1) - (a.population ?? -1) || a.row.index - b.row.index,
    )
    .map(({ row, population }) => ({ row, population }));
}

export function qualifyingCities(rows: Municipality[], population?: MunicipalityColumn) {
  if (!population) return [];
  const observed = rows.flatMap((row) => {
    const value = numericValue(population, row.index);
    return value === null ? [] : [{ row, population: value }];
  });
  observed.sort((a, b) => b.population - a.population || a.row.index - b.row.index);
  const districts = new Set<string>();
  return observed.filter(({ row, population }) => {
    const first = row.districts.some(({ id }) => !districts.has(id));
    for (const { id } of row.districts) districts.add(id);
    return population >= CITY_POPULATION || first;
  });
}

export function rankIn(
  column: MunicipalityColumn,
  city: Municipality,
  peers: readonly Municipality[],
  includes: (peer: Municipality) => boolean,
): { rank: number; count: number } | null {
  const subject = numericValue(column, city.index);
  if (subject === null) return null;
  let rank = 1;
  let count = 0;
  for (const peer of peers) {
    if (!includes(peer)) continue;
    const value = numericValue(column, peer.index);
    if (value === null) continue;
    count++;
    if (value > subject) rank++;
  }
  return count ? { rank, count } : null;
}

export function terrainMix(tiles: readonly number[], terrain: MetricData) {
  const counts = new Map<string | null, number>();
  for (const tile of tiles) {
    const value = terrain.values[tile];
    const code = !terrain.status?.[tile] && typeof value === 'string' ? value : null;
    counts.set(code, (counts.get(code) ?? 0) + 1);
  }
  return [...counts].sort(([a, x], [b, y]) => Number(a === null) - Number(b === null) || y - x);
}
