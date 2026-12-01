import { labelBox } from './place-labels';
import { placeRouteShields, routeShieldAnchors } from './route-shield-layout';

it('samples along named A and S routes through bends and ignores other names and tiny pieces', () => {
  const anchors = routeShieldAnchors([
    {
      name: 'A 1;B 1',
      class: 1,
      coords: [
        [0, 0],
        [4000, 0],
        [4000, 8000],
      ],
    },
    {
      name: 'S6',
      class: 2,
      coords: [
        [0, 0],
        [2000, 0],
      ],
    },
    {
      name: 'B1',
      class: 2,
      coords: [
        [0, 0],
        [3000, 0],
      ],
    },
    {
      name: 'A23',
      class: 1,
      coords: [
        [0, 0],
        [10, 0],
      ],
    },
  ]);
  expect(anchors.filter(({ route }) => route === 'A1')).toHaveLength(10);
  expect(
    anchors.every(({ route, point: [x, y] }) =>
      route === 'A1'
        ? (y === 0 && x > 0 && x < 4000) || (x === 4000 && y > 0 && y < 8000)
        : route === 'S6' && y === 0 && x > 0 && x < 2000,
    ),
  ).toBe(true);
  expect(new Set(anchors.map(({ route }) => route))).toEqual(new Set(['A1', 'S6']));
});

it('gives place labels priority and spaces repeat shields across pieces of the same route', () => {
  const placements = placeRouteShields(
    [
      { route: 'A1', point: [50, -50] },
      { route: 'A1', point: [100, -50] },
      { route: 'A1', point: [200, -55] },
      { route: 'A1', point: [270, -55] },
      { route: 'S6', point: [110, -50] },
      { route: 'A2', point: [350, -50] },
      { route: 'A2', point: [500, -50] },
    ],
    0,
    0,
    5000,
    { left: 0, top: 0, right: 420, bottom: 100 },
    [labelBox(50, 50, 44, 18, 2)],
    ([x]) => x < 300,
  );
  expect(placements).toEqual([
    { route: 'A1', x: 100, y: 50 },
    { route: 'A1', x: 270, y: 55 },
  ]);
});

it('uses only the signed route centres and omits roof collisions with four px clearance', () => {
  const shields = placeRouteShields(
    [
      { route: 'A1', point: [50, -50] },
      { route: 'S2', point: [53, -25] },
      { route: 'A1', point: [185, -50] },
    ],
    0,
    0,
    5000,
    { left: 0, top: 0, right: 300, bottom: 100 },
    [],
    () => true,
    ({ right, top, bottom }) => right >= 66 && top <= 56 && bottom >= 56 && right < 100,
  );
  expect(shields).toEqual([
    { route: 'S2', x: 53, y: 25 },
    { route: 'A1', x: 185, y: 50 },
  ]);
});
