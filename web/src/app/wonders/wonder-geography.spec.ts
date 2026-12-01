import { expect, it } from 'vitest';
import { center, tileKey } from '../core/grid/grid';
import type { AdminUnit, TileIndex } from '../core/release/release';
import type { WonderFeature } from '../core/release/wonder-features';
import { austriaLocator, parkFootprints } from './wonder-geography';

const q = [2, 3, 4, 5, 6, 7, 8];
const r = q.map(() => 0);
const tiles: TileIndex = {
  count: q.length,
  q: Int32Array.from(q),
  r: Int32Array.from(r),
  country: ['AT', 'AT', 'AT', 'AT', 'AT', 'CH', 'AT'],
  role: ['full', 'full', 'full', 'full', 'full', 'fog', 'full'],
  byKey: new Map(q.map((x, i) => [tileKey(x, r[i]), i])),
};
const state = (code: string): AdminUnit => ({
  id: code,
  code,
  iso: 'AT',
  level: 'state',
  name: code,
  parents: [],
  centroid: [0, 0],
  tile: null,
});

it('uses connected Austrian cells with at least 10% park share and ignores a stray border assignment', () => {
  const upperAustria = state('4');
  const styria = state('6');
  const release = {
    tiles,
    fogTiles: [],
    units: [
      { ...state('in'), level: 'municipality' as const },
      { ...state('border'), level: 'municipality' as const },
    ],
    placeSummary: {
      dominantMunicipality: [0, 0, 1, 0, 0, 0, 0],
      settlementTile: [null, null],
      settlementPopulation: [null, null],
      populationRank: [null, null],
    },
  };
  const park = { id: 'park', sites: [{ tile: 0 }] } as WonderFeature;
  const footprints = parkFootprints(
    [park],
    release,
    [0.1, 0.4, 0.1, 0.099, 0.6, 1, 0.7],
    new Map([
      ['in', upperAustria],
      ['border', styria],
    ]),
  );
  const { picture, states } = footprints.get('park')!;
  expect(picture.path.split('M')).toHaveLength(4);
  expect(states).toEqual([upperAustria]);
});

it('projects the Austrian tiles and projected site points into the same locator', () => {
  const locator = austriaLocator(tiles)!;
  expect(locator.path.split('M')).toHaveLength(7);
  expect(locator.project(center(2, 0))[0]).toBe(5);
  expect(locator.project(center(8, 0))[0]).toBe(35);
  expect(austriaLocator(tiles)).toBe(locator);
});
