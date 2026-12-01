import { unpackLakeOverview } from './lake-shapes';
import { readReliefInventory } from './relief-inventory';
import type { Manifest } from './release';

const tile = 'relief/0/0_0.webp';
const digest = 'sha256:' + '0'.repeat(64);
it.each([
  [{ [tile]: digest }, { 'relief/0/1_0.webp': 1 }, {}],
  [{ [tile]: digest }, { [tile]: 1 }, { [tile]: digest }],
  [{ [tile]: 'broken' }, { [tile]: 1 }, {}],
  [{ [tile]: digest }, { [tile]: 0 }, {}],
])('rejects malformed or duplicate relief inventory entries', (files, sizes, rootFiles) => {
  expect(() => readReliefInventory({ files, sizes }, { files: rootFiles } as Manifest)).toThrow(
    'relief-tiles.json',
  );
});

it.each(['!', 'AA==', 'gAA=', 'gICAgBA=', 'gA=='])('rejects malformed lake lookup %s', (ring) => {
  expect(() => unpackLakeOverview([{ lookup: [[ring]] }])).toThrow('features/lake-overview.json');
});

it('reports a malformed lake record as invalid release data', () => {
  expect(() => unpackLakeOverview([null])).toThrow('features/lake-overview.json');
});
