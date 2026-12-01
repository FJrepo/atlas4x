import { tileKey } from '../core/grid/grid';
import type { AdminUnit } from '../core/release/release';
import { viewportLocations } from './viewport-location';

const unit = (id: string, level: AdminUnit['level'], parents: string[] = []): AdminUnit => ({
  id,
  iso: 'AT',
  code: id,
  name: id,
  level,
  parents,
  centroid: [0, 0],
  tile: null,
});
const state = unit('state', 'state');
const district = unit('district', 'district', [state.id]);
const west = unit('west', 'municipality', [district.id]);
const east = unit('east', 'municipality', [district.id]);

function setup() {
  const tiles = {
    byKey: new Map(Array.from({ length: 12 }, (_, q) => [tileKey(q, 0), q])),
  };
  return viewportLocations(
    tiles,
    [west, east, district, state],
    (tile) => (tile < 6 ? west : east),
    new Set(['AT']),
  );
}

it('chooses the finest defensible area and falls back across granularity and coverage', () => {
  const locate = setup();
  expect(locate([0, -1, 24_000, 1])).toBe(west);
  expect(locate([5_000, -1, 54_000, 1])).toBe(district);
  expect(locate([-100_000, -1, 100_000, 1])).toBeUndefined();
  expect(locate([110_000, -1, 140_000, 1])).toBeUndefined();
});

it('keeps the current area through a tied boundary and switches when its neighbour leads', () => {
  const locate = setup();
  expect(locate([15_000, -1, 40_000, 1], west)).toBe(west);
  expect(locate([15_000, -1, 40_000, 1])).toBe(district);
  expect(locate([20_000, -1, 45_000, 1], west)).toBe(east);
});

it('retains the current zoom level through a small change in visible span', () => {
  const locate = setup();
  expect(locate([-10_000, -1, 38_000, 1], west)).toBe(west);
  expect(locate([-10_000, -1, 38_000, 1])).toBe(district);
  expect(locate([-10_000, -1, 42_000, 1], west)).toBe(district);
});
