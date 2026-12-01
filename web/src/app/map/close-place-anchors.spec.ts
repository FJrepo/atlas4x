import { center } from '../core/grid/grid';
import type { MunicipalityLabel } from '../core/release/places';
import type { TileIndex } from '../core/release/release';
import { closePlaceAnchors } from './close-place-anchors';

const tiles: TileIndex = {
  count: 4,
  q: new Int32Array([0, 1, 0, 1]),
  r: new Int32Array([0, 0, 1, 1]),
  country: ['AT', 'AT', 'AT', 'AT'],
  role: ['full', 'full', 'full', 'full'],
  byKey: new Map([
    ['0_0', 0],
    ['1_0', 1],
    ['0_1', 2],
    ['1_1', 3],
  ]),
};

const place = (id: string, tile: number, population: number): MunicipalityLabel => ({
  id,
  name: id,
  tile,
  point: center(tiles.q[tile], tiles.r[tile]),
  population,
  tier: population > 20_000 ? 2 : 6,
  districtWinner: false,
  overview: population > 20_000,
  regionWinner: population > 20_000,
});

it('puts the city on its stronger adjacent art without claiming another municipality’s hex', () => {
  const city = place('city', 0, 120_000);
  const suburb = place('suburb', 1, 9_500);
  const result = closePlaceAnchors(
    [city, suburb],
    tiles,
    [0.14, 0.16, 0.35, 0.55],
    new Map([
      [0, 'city'],
      [1, 'city'],
      [2, 'other'],
      [3, 'city'],
    ]),
  );
  expect(result[0]).toMatchObject({ tile: 1, point: center(1, 0) });
  expect(result[1]).toBe(suburb);
  expect(city.tile).toBe(0);
});

it('places the village dot on its landmark even when the published settlement tile differs', () => {
  const village = place('village', 0, 741);
  expect(
    closePlaceAnchors([village], tiles, [], new Map(), {
      id: village.id,
      tile: 1,
      point: [-2000, -600],
    }),
  ).toEqual([{ ...village, tile: 1, point: [-2000, -600], siteArt: 'landmark' }]);
});
