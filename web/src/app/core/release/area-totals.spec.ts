import { areaTotals } from './area-totals';
import type { ExplorerTable } from './explorer-data';

it('uses exact district values and sums only the districts in the selected state', () => {
  const table = {
    units: [
      { id: 'district-1', parents: ['state-1'] },
      { id: 'district-2', parents: ['state-1'] },
      { id: 'district-3', parents: ['state-2'] },
    ],
    columns: [
      { id: 'pop.total', kind: 'extensive', values: [100, 200, 1000] },
      { id: 'gdp.total', kind: 'extensive', values: [1, null, 9], status: { 1: 'suppressed' } },
      { id: 'pop.density', kind: 'intensive', values: [10, 20, 90] },
    ],
  } as ExplorerTable;
  expect(areaTotals(table, 'district-1', 'district', []).map(({ value }) => value)).toEqual([
    100, 1,
  ]);
  expect(
    areaTotals(table, 'state-1', 'state', []).map(({ value, status }) => [value, status]),
  ).toEqual([
    [300, undefined],
    [null, 'suppressed'],
  ]);
  expect(areaTotals(table, 'state-3', 'state', [])).toEqual([]);
});
