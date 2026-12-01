import { tileKey } from '../core/grid/grid';
import { fadeToLattice, fogWeights, MAX_FOG_WEIGHT } from './fog-edge';

const coordinates = Array.from({ length: 41 * 41 }, (_, i) => [
  (i % 41) - 20,
  Math.floor(i / 41) - 20,
]);
const tiles = {
  q: Int32Array.from(coordinates, ([q]) => q),
  r: Int32Array.from(coordinates, ([, r]) => r),
  byKey: new Map(coordinates.map(([q, r], i) => [tileKey(q, r), i])),
};

function weight(weights: Uint8Array, q: number, r: number) {
  return weights[tiles.byKey.get(tileKey(q, r))!];
}

it('fades over eight steps from the nearest coverage tile in axial directions', () => {
  const weights = fogWeights(
    tiles,
    coordinates.map(([q, r]) => q !== 0 || r !== 0),
  );
  const east = Array.from({ length: 10 }, (_, q) => weight(weights, q, 0));
  expect(east).toEqual([40, 40, 35, 30, 25, 20, 15, 10, 5, 0]);
  expect(weight(weights, -4, 4)).toBe(east[4]);
  expect(weight(weights, 2, 2)).toBe(east[4]);
});

it('uses the nearest source and retains the lattice blend at the release cutout', () => {
  const weights = fogWeights(
    tiles,
    coordinates.map(([q, r]) => q !== 0 || ![0, 19].includes(r)),
  );
  expect(weight(weights, 0, 18)).toBe(16);
  expect(weight(weights, 0, 19)).toBe(MAX_FOG_WEIGHT);
  expect(weight(weights, 0, 20)).toBe(0);
  expect(fadeToLattice([40, 50, 60], [20, 30, 40], MAX_FOG_WEIGHT / 2)).toEqual([30, 40, 50]);
});

it('keeps full coverage at full weight and releases without coverage at lattice weight', () => {
  expect(
    new Set(
      fogWeights(
        tiles,
        coordinates.map(() => false),
      ),
    ),
  ).toEqual(new Set([MAX_FOG_WEIGHT]));
  expect(
    new Set(
      fogWeights(
        tiles,
        coordinates.map(() => true),
      ),
    ),
  ).toEqual(new Set([0]));
});
