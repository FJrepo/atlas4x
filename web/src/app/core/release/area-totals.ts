import { adminAncestors } from './admin-ancestry';
import { numericValue, type ExplorerTable } from './explorer-data';
import type { AdminUnit } from './release';

export const AREA_TOTALS = [
  'pop.total',
  'area.km2',
  'gdp.total',
  'workplace.total',
  'unemployment.ams',
];

export function areaTotals(
  table: ExplorerTable,
  id: string,
  level: 'district' | 'state',
  admin: readonly AdminUnit[],
) {
  const byId = new Map(admin.map((unit) => [unit.id, unit]));
  const rows = table.units.flatMap((unit, row) =>
    (level === 'district' ? unit.id === id : adminAncestors(unit, byId).has(id)) ? [row] : [],
  );
  if (!rows.length) return [];
  return AREA_TOTALS.flatMap((id) => {
    const column = table.columns.find((column) => column.id === id && column.kind === 'extensive');
    if (!column) return [];
    const values = rows.map((row) => numericValue(column, row));
    const unavailable = values.some((value) => value === null);
    const status = ['suppressed', 'missing', 'not_reported', 'outside'].find((status) =>
      rows.some((row) => column.status?.[row] === status),
    );
    return [
      {
        column,
        value: unavailable ? null : values.reduce<number>((sum, value) => sum + (value ?? 0), 0),
        status,
      },
    ];
  });
}
