import { indexPlaceName, placeNameMatcher, type PlaceNames } from '../core/place-name';
import { adminAncestors } from '../core/release/admin-ancestry';
import type { ExplorerTable, ExplorerUnit } from '../core/release/explorer-data';
import { adminSearchNames } from '../core/release/places';
import type { AdminUnit, MetricValue } from '../core/release/release';

export interface ExplorerRow extends ExplorerUnit, PlaceNames {
  index: number;
  searchName: ReturnType<typeof indexPlaceName>;
  filterParents: string[];
}

export function explorerRows(
  units: ExplorerUnit[],
  admins: ReadonlyMap<string, AdminUnit>,
): ExplorerRow[] {
  return units.map((unit, index) => {
    const names = { name: unit.name, ...adminSearchNames(admins.get(unit.id)) };
    return {
      ...unit,
      ...names,
      index,
      searchName: indexPlaceName(names),
      filterParents: [...adminAncestors(unit, admins)].filter((id) => {
        const level = admins.get(id)?.level;
        return level === 'district' || level === 'state';
      }),
    };
  });
}

export function explorerScope(
  rows: readonly ExplorerRow[],
  admins: ReadonlyMap<string, AdminUnit>,
  fullCountries: ReadonlySet<string>,
): { countries: string[]; neighbours: boolean } {
  const countries = [...new Set(rows.map(({ id }) => admins.get(id)?.iso ?? id.split(':')[0]))];
  if (countries.length <= 1) return { countries, neighbours: false };
  const full = countries.filter((iso) => fullCountries.has(iso));
  return full.length
    ? { countries: full, neighbours: full.length < countries.length }
    : { countries, neighbours: false };
}

export function ambiguousNames(rows: readonly ExplorerRow[]): Set<string> {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const { name } of rows) {
    if (seen.has(name)) duplicates.add(name);
    seen.add(name);
  }
  return duplicates;
}

export function visibleRows(
  rows: ExplorerRow[],
  query: string,
  parent: string,
  values: ExplorerTable['columns'][number]['values'] | undefined,
  descending: boolean,
  collator: Intl.Collator,
  brush?: ReadonlySet<string> | null,
): ExplorerRow[] {
  const valueOf = (row: ExplorerRow) => (values ? values[row.index] : row.name);
  const compare = (a: MetricValue, b: MetricValue) =>
    typeof a === 'number' && typeof b === 'number' ? a - b : collator.compare(String(a), String(b));
  return matchingRows(rows, query, parent)
    .filter(({ row }) => !brush || brush.has(row.id))
    .sort(({ row: a, rank: rankA }, { row: b, rank: rankB }) => {
      if (rankA !== rankB) return rankA - rankB;
      const x = valueOf(a);
      const y = valueOf(b);
      if (x === null || y === null)
        return Number(x === null) - Number(y === null) || a.index - b.index;
      return compare(x, y) * (descending ? -1 : 1) || a.index - b.index;
    })
    .map(({ row }) => row);
}

export function filterRows(rows: ExplorerRow[], query: string, parent: string): ExplorerRow[] {
  return matchingRows(rows, query, parent).map(({ row }) => row);
}

function matchingRows(rows: ExplorerRow[], query: string, parent: string) {
  const match = placeNameMatcher(query);
  return rows.flatMap((row) => {
    if (parent && !row.filterParents.includes(parent)) return [];
    const rank = match?.(row.searchName) ?? 0;
    return rank < 4 ? [{ row, rank }] : [];
  });
}
