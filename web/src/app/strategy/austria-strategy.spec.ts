import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { tileKey } from '../core/grid/grid';
import type { PlaceSummary } from '../core/release/map-view';
import type { AdminUnit, Corridor, Manifest, MetricData } from '../core/release/release';
import { readCorridors, type EdgeColumns } from '../core/release/release-validation';
import { kleinwalsertal } from './kleinwalsertal';
import {
  buildMovementGraph,
  edgeId,
  MAX_TURNS,
  REACH,
  reachability,
  townBetweenness,
} from './movement-graph';
import { strategyPlaces, strategyTowns, type StrategyFragments } from './strategy-data';

const release = resolve(process.cwd(), '../data/releases/at-2026.8+rules-0.3.0.r2');
const read = <T>(name: string): T => JSON.parse(readFileSync(resolve(release, name), 'utf8'));

it('shows the valley route note only when another Austrian settlement is within ten turns', () => {
  const q = Int32Array.from({ length: 12 }, (_, tile) => tile);
  const graph = buildMovementGraph(
    q,
    new Int32Array(q.length),
    Array.from(q, () => 'hills'),
    Array.from(q, () => 'yes'),
    [],
  );
  const unit: AdminUnit = {
    id: 'AT:80228',
    iso: 'AT',
    level: 'municipality',
    code: '80228',
    name: 'Mittelberg',
    parents: [],
    centroid: [0, 0],
    tile: 0,
  };
  const place = (id: string, tile: number) => ({
    id,
    tile,
    name: id,
    iso: 'AT',
    population: null,
    gdp: null,
    full: true,
  });
  const country = Array.from(q, (tile) => (tile === 0 || tile >= 10 ? 'AT' : 'DE'));
  const bands = reachability(graph, 0);
  expect(bands[11]).toBe(REACH.beyond);
  expect(bands[10]).toBe(MAX_TURNS);
  const anchor = place(unit.id, 0);
  const note = (tile: number) =>
    kleinwalsertal(graph, country, [unit], [anchor, place('AT:town', tile)])!(0, bands);
  expect(note(11)).toBeNull();
  expect(note(10)).toBe('strategyValleyViaGermany');
});

it.skipIf(!existsSync(resolve(release, 'manifest.json')))(
  'finds high passes without adding them to the graph',
  () => {
    const { q, r, count } = read<{ q: number[]; r: number[]; count: number }>('tiles/index.json');
    const byKey = new Map(q.map((value, i) => [tileKey(value, r[i]), i]));
    const corridorPath = 'edges/corridors.json';
    const corridors = readCorridors(read<EdgeColumns<Corridor>>(corridorPath), count, corridorPath);
    const graph = buildMovementGraph(
      Int32Array.from(q),
      Int32Array.from(r),
      read<MetricData>('tiles/terrain.class.json').values,
      read<MetricData>('tiles/terrain.passable.json').values,
      corridors,
    );
    const units = read<AdminUnit[]>('admin/units.json');
    const places = strategyPlaces(
      units,
      read<Manifest>('manifest.json').countries,
      count,
      read<StrategyFragments>('tiles/fragments.json'),
      read<PlaceSummary>('view/places.json'),
    );
    const { chokepoints: domestic } = strategyTowns(units, places, count, false);
    const { tiles, edges, pairs } = townBetweenness(
      graph,
      domestic.map(({ tile }) => tile),
    );
    expect(pairs).toBeGreaterThan(4_000);

    // More than 4% of connected town pairs put these crossings in the upper map bands.
    for (const [key, dir] of [
      ['558_616', 'E'], // Arlberg west
      ['559_616', 'E'], // Arlberg east
      ['605_615', 'NW'], // Tauern railway
      ['635_633', 'NE'], // Semmering railway
    ] as const) {
      const id = edgeId(byKey.get(key)!, dir);
      expect(graph.corridor[id], key).toBeGreaterThan(0);
      expect(edges[id], key).toBeGreaterThan(0.04);
    }
    // A10, Pyhrn and the Danube have parallel paths and use lower, stable floors.
    expect(edges[edgeId(byKey.get('607_619')!, 'NW')]).toBeGreaterThan(0.015);
    expect(tiles[byKey.get('613_633')!]).toBeGreaterThan(0.04); // Spital am Pyhrn
    expect(tiles[byKey.get('619_648')!]).toBeGreaterThan(0.1); // Melk
    const brenner = edgeId(byKey.get('581_613')!, 'NW');
    expect(graph.corridor[brenner]).toBe(3);
    expect(edges[brenner]).toBeGreaterThan(0.001);
    expect(edges[brenner]).toBeLessThan(0.015);
  },
);
