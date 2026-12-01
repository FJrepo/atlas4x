import { edgeEndpoints, type CanonicalDirection } from '../core/grid/grid';
import { crossingMarks, crossingStrokes } from './crossing-style';

it.each<CanonicalDirection>(['E', 'NE', 'NW'])(
  'centres a road on the %s edge and crosses it perpendicularly',
  (dir) => {
    const q = 547;
    const r = 612;
    const [a, b] = edgeEndpoints(q, r, dir);
    const [{ from, to, pattern, mode }] = crossingStrokes(q, r, {
      tile: 0,
      dir,
      road: true,
      rail: false,
      tunnel: false,
    });
    expect((from[0] + to[0]) / 2).toBeCloseTo((a[0] + b[0]) / 2, 7);
    expect((from[1] + to[1]) / 2).toBeCloseTo((a[1] + b[1]) / 2, 7);
    const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
    expect(Math.hypot(dx, dy)).toBeCloseTo(2_300, 6);
    expect((dx * (b[0] - a[0]) + dy * (b[1] - a[1])) / 2_300).toBeCloseTo(0, 6);
    expect({ pattern, mode }).toEqual({ pattern: 'solid', mode: 'road' });
  },
);

it('gives shared road and rail separate strokes and dots both through tunnels', () => {
  const mark = { tile: 0, dir: 'E', road: true, rail: true, tunnel: false } as const;
  const [road, rail] = crossingStrokes(0, 0, mark);
  expect(road).toMatchObject({ mode: 'road', pattern: 'solid' });
  expect(rail).toMatchObject({ mode: 'rail', pattern: 'dashed' });
  expect(road.from[1]).not.toBe(rail.from[1]);
  expect(crossingStrokes(0, 0, { ...mark, tunnel: true }).map(({ pattern }) => pattern)).toEqual([
    'dotted',
    'dotted',
  ]);
});

it('prefers physical crossing data and can fall back to game corridors', () => {
  const corridors = [{ tile: 1, dir: 'NW', kind: 'road+rail', cost: 1 }] as const;
  const crossings = [
    { tile: 2, dir: 'E', road: null, rail: true, tunnel: true, bridge: false, count: 1 },
  ] as const;
  expect(crossingMarks(crossings, corridors)).toEqual([
    { tile: 2, dir: 'E', road: false, rail: true, tunnel: true },
  ]);
  expect(crossingMarks([], corridors)).toEqual([]);
  expect(crossingMarks(null, corridors)).toEqual([
    { tile: 1, dir: 'NW', road: true, rail: true, tunnel: false },
  ]);
});
