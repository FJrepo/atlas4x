import {
  CANONICAL_DIRECTIONS,
  POINTS_PER_TURN,
  ShortestPaths,
  type Closure,
  type MovementGraph,
} from './movement-graph';
import type { Settlement } from './strategy-data';

export interface AffectedPlace {
  id: string;
  name: string;
  tile: number;
  /** Null means the place lost access to the reference town. */
  extraCost: number | null;
}

export interface ImpactGroup {
  count: number;
  population: number | null;
  gdp: number | null;
  populationCount: number;
  gdpCount: number;
}

export interface ClosureImpact {
  reference: string | null;
  cut: ImpactGroup;
  noticeable: ImpactGroup;
  places: AffectedPlace[];
  maxExtraCost: number;
}

export function closureImpact(
  graph: MovementGraph,
  closure: Closure,
  towns: readonly Settlement[],
  majorTowns: readonly Settlement[],
  destinations: readonly Settlement[],
): ClosureImpact {
  const before = new ShortestPaths(graph);
  const after = new ShortestPaths(graph);
  const closedTile = closure.dir ? -1 : closure.tile;
  before.run(closure.tile);
  const largestConnected = (places: readonly Settlement[]) =>
    places.reduce<Settlement | null>((largest, town) => {
      if (town.tile === closedTile || !Number.isFinite(before.distance[town.tile])) return largest;
      return !largest || (town.population ?? 0) > (largest.population ?? 0) ? town : largest;
    }, null);
  const reference = largestConnected(towns) ?? largestConnected(destinations);
  const empty = (): ImpactGroup => ({
    count: 0,
    population: null,
    gdp: null,
    populationCount: 0,
    gdpCount: 0,
  });
  const cut = empty();
  const noticeable = empty();
  const places: AffectedPlace[] = [];
  const result = { reference: reference?.name ?? null, cut, noticeable, places, maxExtraCost: 0 };
  if (!reference) return result;

  before.run(reference.tile);
  after.run(reference.tile, closure);
  const disconnected = Uint8Array.from(before.distance, (distance, tile) =>
    Number(Number.isFinite(distance) && !Number.isFinite(after.distance[tile])),
  );
  const baseline = new ShortestPaths(graph);
  const delays = new Float64Array(graph.usable.length);
  const nearestBefore = new Float64Array(graph.usable.length).fill(Infinity);
  const nearestAfter = nearestBefore.slice();
  const majorSources = new Set(majorTowns.map(({ tile }) => tile));
  if (
    ![...majorSources].some((tile) => Number.isFinite(before.distance[tile]) && !disconnected[tile])
  ) {
    majorSources.add(reference.tile);
  }
  const sources = new Set([reference.tile, ...towns.map(({ tile }) => tile), ...majorSources]);
  for (const source of sources) {
    if (!Number.isFinite(before.distance[source])) continue;
    const assessMajor = majorSources.has(source);
    if (!assessMajor && disconnected[source]) continue;
    const original = source === reference.tile ? before : baseline;
    if (original === baseline) original.run(source);
    after.run(source, closure);
    for (const { tile } of destinations) {
      if (disconnected[tile]) continue;
      const originalCost = original.distance[tile];
      const newCost = after.distance[tile];
      if (assessMajor) {
        nearestBefore[tile] = Math.min(nearestBefore[tile], originalCost);
        nearestAfter[tile] = Math.min(nearestAfter[tile], newCost);
      }
      if (Number.isFinite(newCost)) {
        delays[tile] = Math.max(delays[tile], newCost - originalCost);
      }
    }
  }

  for (const { id, name, tile, population, gdp } of destinations) {
    const isCut = disconnected[tile] === 1;
    const nearestDelay = nearestAfter[tile] - nearestBefore[tile];
    // Losing the closest major town can lengthen the trip even when the route to its replacement is unchanged.
    const extraCost = Number.isFinite(nearestDelay)
      ? Math.max(delays[tile], nearestDelay)
      : delays[tile];
    if (!isCut && extraCost === 0) continue;
    if (isCut || nearestDelay >= POINTS_PER_TURN) {
      const group = isCut ? cut : noticeable;
      group.count++;
      if (population !== null) {
        group.population = (group.population ?? 0) + population;
        group.populationCount++;
      }
      if (gdp !== null) {
        group.gdp = (group.gdp ?? 0) + gdp;
        group.gdpCount++;
      }
    }
    if (!isCut) result.maxExtraCost = Math.max(result.maxExtraCost, extraCost);
    places.push({ id, name, tile, extraCost: isCut ? null : extraCost });
  }
  places.sort((a, b) => {
    if (a.extraCost === null && b.extraCost !== null) return -1;
    if (b.extraCost === null && a.extraCost !== null) return 1;
    return (b.extraCost ?? 0) - (a.extraCost ?? 0) || a.name.localeCompare(b.name);
  });
  return result;
}

export function validClosure(graph: MovementGraph, { tile, dir }: Closure): boolean {
  if (!graph.usable[tile]) return false;
  if (!dir) return true;
  const slot = CANONICAL_DIRECTIONS.indexOf(dir);
  return !!graph.corridor[tile * 3 + slot] && graph.neighbour[tile * 6 + slot] !== -1;
}
