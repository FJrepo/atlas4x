import type { AdminUnit } from '../core/release/release';
import { ambiguousNames, explorerRows, explorerScope, visibleRows } from './explorer-rows';

const unit = (id: string, name: string, parents: string[] = []) => ({
  id,
  name,
  parents,
  tiles: [0],
  labelTile: 0,
});

const admins = new Map<string, AdminUnit>([
  [
    'd',
    {
      ...unit('d', 'District', ['s', 'n1', 'n2']),
      level: 'district',
      iso: 'AT',
      code: 'd',
      centroid: [0, 0],
      tile: 0,
    },
  ],
  ['s', { ...unit('s', 'State'), level: 'state', iso: 'AT', code: 's', centroid: [0, 0], tile: 0 }],
]);
const rows = explorerRows(
  [unit('a', 'Sölden', ['d', 'n1']), unit('b', 'Straß', ['d', 'n2']), unit('c', 'Vaduz')],
  admins,
);
const collator = new Intl.Collator('en', { sensitivity: 'base' });

describe('Explorer rows', () => {
  test('folds names and includes district, state and direct membership', () => {
    expect(
      visibleRows(rows, 'SOLden', 's', undefined, false, collator).map((row) => row.id),
    ).toEqual(['a']);
    expect(
      visibleRows(rows, 'strass', 'd', undefined, false, collator).map((row) => row.id),
    ).toEqual(['b']);
    expect(visibleRows(rows, '', 's', undefined, false, collator).map((row) => row.id)).toEqual([
      'a',
      'b',
    ]);
    expect(visibleRows(rows, '', 'n1', undefined, false, collator)).toEqual([]);
    expect(visibleRows(rows, 'soelden', 'd', undefined, false, collator)).toEqual([rows[0]]);
  });

  test('uses numeric or categorical order with stable ties and nulls last', () => {
    expect(visibleRows(rows, '', '', [null, 21, 3], false, collator).map((row) => row.id)).toEqual([
      'c',
      'b',
      'a',
    ]);
    expect(visibleRows(rows, '', '', [null, 21, 3], true, collator).map((row) => row.id)).toEqual([
      'b',
      'c',
      'a',
    ]);
    expect(
      visibleRows(rows, '', '', ['hills', 'alpine', 'hills'], false, collator).map((row) => row.id),
    ).toEqual(['b', 'a', 'c']);
  });
});

test('marks duplicate names only among the current results', () => {
  const sameName = { ...rows[0], id: 'other', filterParents: [] };
  expect(ambiguousNames([...rows, sameName])).toEqual(new Set(['Sölden']));
  expect(
    ambiguousNames(visibleRows([...rows, sameName], '', 'd', undefined, false, collator)),
  ).toEqual(new Set());
});

test('labels full country coverage and neighbouring areas from Explorer rows', () => {
  const rows = explorerRows([unit('AT:a', 'Sölden'), unit('LI:b', 'Vaduz')], admins);
  expect(explorerScope(rows, admins, new Set(['AT']))).toEqual({
    countries: ['AT'],
    neighbours: true,
  });
  expect(explorerScope(rows.slice(1), admins, new Set(['AT']))).toEqual({
    countries: ['LI'],
    neighbours: false,
  });
});
