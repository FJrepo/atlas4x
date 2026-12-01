import { describe, expect, it } from 'vitest';
import type { AdminUnit, Corridor } from '../core/release/release';
import { closureImpact } from './closure-impact';
import { kleinwalsertal } from './kleinwalsertal';
import {
  buildMovementGraph,
  edgeId,
  REACH,
  reachability,
  ShortestPaths,
  townBetweenness,
} from './movement-graph';
import type { Settlement } from './strategy-data';

function graph(rows: readonly (readonly [number, number, string])[], corridors: Corridor[] = []) {
  return buildMovementGraph(
    Int32Array.from(rows, ([q]) => q),
    Int32Array.from(rows, ([, r]) => r),
    rows.map(([, , terrain]) => terrain),
    rows.map(([, , terrain]) => (['mountains', 'water'].includes(terrain) ? 'no' : 'yes')),
    corridors,
  );
}

function town(tile: number, population = 100): Settlement {
  return {
    id: String(tile),
    name: `Town ${tile}`,
    tile,
    population,
    gdp: population / 100,
    full: true,
    iso: 'fixture',
  };
}

describe('movement graph', () => {
  it('uses bilateral terrain costs and canonical corridor costs through impassable tiles', () => {
    const data = graph(
      [
        [0, 0, 'plains'],
        [1, 0, 'mountains'],
        [2, 0, 'hills'],
        [2, 1, 'plains'],
        [1, 1, 'mountains'],
        [3, 1, 'plains'],
      ],
      [
        { tile: 0, dir: 'E', kind: 'road', cost: 3 },
        { tile: 1, dir: 'E', kind: 'rail', cost: 1 },
        { tile: 3, dir: 'E', kind: 'road+rail', cost: 1 },
      ],
    );
    expect(Array.from(data.usable)).toEqual([1, 1, 1, 1, 0, 1]);
    expect(data.neighbour[0]).toBe(1);
    expect(data.neighbour[1 * 6 + 3]).toBe(0);
    expect(data.edge[1 * 6 + 3]).toBe(edgeId(0, 'E'));
    expect(data.cost[2 * 6 + 1]).toBe(3);
    expect(data.cost[3 * 6]).toBe(1);
    expect(data.neighbour[1 * 6 + 1]).toBe(-1);
  });

  it('rounds weighted shortest costs up to whole turns and distinguishes inaccessible tiles', () => {
    const data = graph(
      [
        ...Array.from({ length: 17 }, (_, q) => [q, 0, 'plains'] as const),
        [30, 0, 'plains'],
        [1, -1, 'water'],
      ],
      [{ tile: 1, dir: 'E', kind: 'rail', cost: 1 }],
    );
    const run = new ShortestPaths(data);
    run.run(0);
    expect([...run.distance.slice(0, 5)]).toEqual([0, 2, 3, 5, 7]);
    const reach = reachability(data, 0);
    expect([...reach.slice(0, 5)]).toEqual([REACH.origin, 1, 1, 2, 3]);
    expect([...reach.slice(15)]).toEqual([10, REACH.beyond, REACH.disconnected, REACH.impassable]);
    expect(reachability(data, 18)[18]).toBe(REACH.impassable);
  });

  it('splits tied routes and excludes endpoints and disconnected town pairs', () => {
    const data = graph([
      [0, 0, 'plains'],
      [1, 0, 'plains'],
      [0, 1, 'plains'],
      [1, 1, 'plains'],
      [8, 8, 'plains'],
    ]);
    const result = townBetweenness(data, [0, 3, 4]);
    expect(result.pairs).toBe(1);
    expect([...result.tiles]).toEqual([0, 0.5, 0.5, 0, 0]);
    expect(result.edges[edgeId(0, 'E')]).toBe(0.5);
    expect(result.edges[edgeId(0, 'NE')]).toBe(0.5);
    expect(result.edges[edgeId(1, 'NW')]).toBe(0);
  });

  it('closes a corridor in both directions, measuring only newly cut off places', () => {
    const data = graph(
      [
        [0, 0, 'plains'],
        [1, 0, 'mountains'],
        [2, 0, 'plains'],
        [8, 8, 'plains'],
      ],
      [
        { tile: 0, dir: 'E', kind: 'road', cost: 2 },
        { tile: 1, dir: 'E', kind: 'rail', cost: 1 },
      ],
    );
    const closure = { tile: 1, dir: 'E' } as const;
    const run = new ShortestPaths(data);
    run.run(2, closure);
    expect(run.distance[0]).toBe(Infinity);
    run.run(0);
    expect(run.distance[2]).toBe(3);
    const places = [town(0, 500), town(2), town(3)];
    const impact = closureImpact(data, closure, places, places, places);
    expect(impact.reference).toBe('Town 0');
    expect(impact.cut).toMatchObject({ count: 1, population: 100, gdp: 1 });
    expect(impact.places).toEqual([{ id: '2', name: 'Town 2', tile: 2, extraCost: null }]);
  });

  it('keeps small and non-nearest detours in the list without inflating the headline', () => {
    const data = graph(
      [
        [0, 0, 'mountains'],
        [1, 0, 'mountains'],
        [0, 1, 'mountains'],
        [1, 1, 'mountains'],
        [2, 1, 'mountains'],
        [3, 1, 'mountains'],
      ],
      [
        { tile: 0, dir: 'E', kind: 'rail', cost: 1 },
        { tile: 1, dir: 'NE', kind: 'rail', cost: 1 },
        { tile: 0, dir: 'NE', kind: 'rail', cost: 2 },
        { tile: 2, dir: 'E', kind: 'rail', cost: 3 },
        { tile: 3, dir: 'E', kind: 'rail', cost: 1 },
        { tile: 4, dir: 'E', kind: 'rail', cost: 3 },
      ],
    );
    const towns = [town(0, 500), town(5, 200)];
    const destinations = [town(3), town(4, 150)];
    const closure = { tile: 1 };
    const oneMajor = closureImpact(data, closure, towns, towns.slice(0, 1), destinations);
    const twoMajors = closureImpact(data, closure, towns, towns, destinations);
    expect(oneMajor.cut.count).toBe(0);
    expect(oneMajor.noticeable).toMatchObject({ count: 2, population: 250 });
    // Town 3 switches to Town 5 (+2), and Town 4 still has a 3-point route to Town 5.
    expect(twoMajors.noticeable.count).toBe(0);
    expect(twoMajors.places.map(({ tile, extraCost }) => [tile, extraCost])).toEqual([
      [3, 3],
      [4, 3],
    ]);
  });

  it('includes a longer trip when the closest major town is cut off on the other side', () => {
    const data = graph(
      [
        [0, 0, 'mountains'],
        [1, 0, 'mountains'],
        [2, 0, 'mountains'],
        [3, 0, 'mountains'],
      ],
      [
        { tile: 0, dir: 'E', kind: 'road', cost: 2 },
        { tile: 1, dir: 'E', kind: 'road', cost: 2 },
        { tile: 2, dir: 'E', kind: 'road', cost: 1 },
      ],
    );
    const towns = [town(0, 500), town(3)];
    const impact = closureImpact(data, { tile: 2, dir: 'E' }, towns, towns, [town(2), town(3)]);
    expect(impact.cut).toMatchObject({ count: 1, population: 100 });
    expect(impact.noticeable).toMatchObject({ count: 1, population: 100 });
    expect(impact.places.map(({ tile, extraCost }) => [tile, extraCost])).toEqual([
      [3, null],
      [2, 3],
    ]);
  });

  it('shows the valley sign in both directions only when Germany is required', () => {
    const mittelberg = {
      id: 'AT:gem:2026:80228',
      iso: 'AT',
      level: 'municipality',
      code: '80228',
      name: 'Mittelberg',
      parents: [],
      centroid: [0, 0],
      tile: 0,
    } satisfies AdminUnit;
    const places = [
      { ...town(0), id: mittelberg.id, iso: 'AT' },
      { ...town(2), iso: 'AT' },
    ];
    const rows = [
      [0, 0, 'plains'],
      [1, 0, 'plains'],
      [2, 0, 'plains'],
    ] as const;
    const germanRoute = graph(rows);
    const check = kleinwalsertal(germanRoute, ['AT', 'DE', 'AT'], [mittelberg], places)!;
    expect(check(0, reachability(germanRoute, 0))).toBe('strategyValleyViaGermany');
    expect(check(2, reachability(germanRoute, 2))).toBe('strategyValleyViaGermany');
    expect(check(1, reachability(germanRoute, 1))).toBeNull();

    const mixedRoutes = graph(
      [...rows, [0, 1, 'hills'], [1, 1, 'hills'], [1, -1, 'mountains']],
      [{ tile: 5, dir: 'NE', kind: 'road', cost: 1 }],
    );
    const checkMixed = kleinwalsertal(
      mixedRoutes,
      ['AT', 'DE', 'AT', 'AT', 'AT', 'AT'],
      [mittelberg],
      places,
    )!;
    expect(checkMixed(0, reachability(mixedRoutes, 0))).toBe('strategyValleyAlternative');
    expect(checkMixed(2, reachability(mixedRoutes, 2))).toBeNull();
    // This origin's only route to the valley uses Germany. The valley itself has an alternative.
    expect(checkMixed(5, reachability(mixedRoutes, 5))).toBeNull();
  });
});
