import type { ExplorerTable } from '../core/release/explorer-data';
import type { Municipality } from '../city/municipalities';
import { municipalityYields } from './yields';

/**
 * The municipality with the most yield pips in an area (Austria or a Land): the advisors' one-line
 * yield note. Only municipalities with every yield total published take part; ties go to the first
 * unit in release order.
 */
export function topYieldMunicipality(
  table: ExplorerTable,
  rows: readonly Municipality[],
  includes: (row: Municipality) => boolean,
): { id: string; name: string; total: number; count: number } | null {
  const columns = new Map(table.columns.map((column) => [column.id, column]));
  let best: { id: string; name: string; total: number } | null = null;
  let count = 0;
  for (const row of rows) {
    if (!includes(row)) continue;
    const { entries, total } = municipalityYields(columns, row.index);
    if (!entries.length || total === null) continue;
    count++;
    if (!best || total > best.total) best = { id: row.id, name: row.name, total };
  }
  return best && { ...best, count };
}
