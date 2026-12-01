import { DIRECTIONS, neighbour, tileKey, type CanonicalDirection } from '../core/grid/grid';
import type { Corridor } from '../core/release/release';

export const POINTS_PER_TURN = 3;
export const MAX_TURNS = 10;
export const CANONICAL_DIRECTIONS = ['E', 'NE', 'NW'] as const;

export const REACH = {
  beyond: 0,
  disconnected: 11,
  impassable: 12,
  origin: 13,
} as const;

export interface Closure {
  tile: number;
  dir?: CanonicalDirection;
}

export interface MovementGraph {
  /** Six directed slots per tile, in the grid's fixed neighbour order. */
  neighbour: Int32Array;
  cost: Float64Array;
  edge: Int32Array;
  /** Three canonical slots per tile; zero means no published corridor. */
  corridor: Uint8Array;
  usable: Uint8Array;
}

const DEGREE = DIRECTIONS.length;
const TERRAIN_COST = new Map<string, number>([
  ['plains', 2],
  ['grassland', 2],
  ['valley', 2],
  ['hills', 3],
]);
const CORRIDOR_KIND = { road: 1, rail: 2, 'road+rail': 3 } as const;

export function edgeId(tile: number, dir: CanonicalDirection): number {
  return tile * 3 + CANONICAL_DIRECTIONS.indexOf(dir);
}

export function buildMovementGraph(
  q: Int32Array,
  r: Int32Array,
  terrain: readonly (string | number | null)[],
  passable: readonly (string | number | null)[],
  corridors: readonly Corridor[],
): MovementGraph {
  const byKey = new Map<string, number>();
  for (let tile = 0; tile < q.length; tile++) byKey.set(tileKey(q[tile], r[tile]), tile);

  const graph: MovementGraph = {
    neighbour: new Int32Array(q.length * DEGREE).fill(-1),
    cost: new Float64Array(q.length * DEGREE),
    edge: new Int32Array(q.length * DEGREE),
    corridor: new Uint8Array(q.length * 3),
    usable: Uint8Array.from(passable, (value) => Number(value === 'yes')),
  };
  const corridorCosts = new Float64Array(graph.corridor.length);
  for (const { tile, dir, kind, cost } of corridors) {
    if (!Number.isSafeInteger(cost) || cost < 1) throw new Error('Invalid corridor cost');
    const edge = edgeId(tile, dir);
    corridorCosts[edge] = cost;
    graph.corridor[edge] = CORRIDOR_KIND[kind];
  }
  const ground = Float64Array.from(terrain, (value, index) =>
    passable[index] === 'yes' ? (TERRAIN_COST.get(String(value)) ?? 3) : Infinity,
  );
  for (let tile = 0; tile < q.length; tile++) {
    for (const [direction, dir] of CANONICAL_DIRECTIONS.entries()) {
      const next = neighbour(q[tile], r[tile], dir);
      const target = byKey.get(tileKey(next.q, next.r));
      if (target === undefined) continue;
      const edge = edgeId(tile, dir);
      const cost = Math.min(
        corridorCosts[edge] || Infinity,
        Math.max(ground[tile], ground[target]),
      );
      if (!Number.isFinite(cost)) continue;
      const forward = tile * DEGREE + direction;
      const reverse = target * DEGREE + direction + 3;
      graph.neighbour[forward] = target;
      graph.neighbour[reverse] = tile;
      graph.edge[forward] = graph.edge[reverse] = edge;
      graph.cost[forward] = graph.cost[reverse] = cost;
      graph.usable[tile] = graph.usable[target] = 1;
    }
  }
  return graph;
}

/** Indexed min-heap with one entry per queued tile. Reused across Dijkstra runs. */
class DistanceQueue {
  private readonly tiles: Int32Array;
  private readonly positions: Int32Array;
  size = 0;

  constructor(private readonly distance: Float64Array) {
    this.tiles = new Int32Array(distance.length);
    this.positions = new Int32Array(distance.length).fill(-1);
  }

  update(tile: number): void {
    let index = this.positions[tile];
    if (index === -1) index = this.size++;
    while (index > 0) {
      const parent = (index - 1) >>> 1;
      const other = this.tiles[parent];
      if (this.distance[other] <= this.distance[tile]) break;
      this.tiles[index] = other;
      this.positions[other] = index;
      index = parent;
    }
    this.tiles[index] = tile;
    this.positions[tile] = index;
  }

  pop(): number {
    const first = this.tiles[0];
    const last = this.tiles[--this.size];
    this.positions[first] = -1;
    if (!this.size) return first;
    let index = 0;
    while (index * 2 + 1 < this.size) {
      let child = index * 2 + 1;
      if (
        child + 1 < this.size &&
        this.distance[this.tiles[child + 1]] < this.distance[this.tiles[child]]
      ) {
        child++;
      }
      const other = this.tiles[child];
      if (this.distance[last] <= this.distance[other]) break;
      this.tiles[index] = other;
      this.positions[other] = index;
      index = child;
    }
    this.tiles[index] = last;
    this.positions[last] = index;
    return first;
  }
}

export class ShortestPaths {
  readonly distance: Float64Array;
  readonly paths: Float64Array;
  readonly order: Int32Array;
  visited = 0;
  private readonly queue: DistanceQueue;

  constructor(private readonly graph: MovementGraph) {
    this.distance = new Float64Array(graph.usable.length);
    this.paths = new Float64Array(graph.usable.length);
    this.order = new Int32Array(graph.usable.length);
    this.queue = new DistanceQueue(this.distance);
  }

  run(source: number, closure?: Closure, countPaths = false): void {
    const { neighbour, cost, edge, usable } = this.graph;
    const { distance, paths, order, queue } = this;
    const closedTile = closure && !closure.dir ? closure.tile : -1;
    const closedEdge = closure?.dir ? edgeId(closure.tile, closure.dir) : -1;
    distance.fill(Infinity);
    this.visited = 0;
    if (countPaths) paths.fill(0);
    if (!usable[source] || source === closedTile) return;
    distance[source] = 0;
    paths[source] = 1;
    queue.update(source);
    while (queue.size > 0) {
      const tile = queue.pop();
      order[this.visited++] = tile;
      const from = distance[tile];
      for (let slot = tile * DEGREE, end = slot + DEGREE; slot < end; slot++) {
        const target = neighbour[slot];
        if (target === -1 || target === closedTile || edge[slot] === closedEdge) continue;
        const candidate = from + cost[slot];
        if (candidate < distance[target]) {
          distance[target] = candidate;
          if (countPaths) paths[target] = paths[tile];
          queue.update(target);
        } else if (countPaths && candidate === distance[target]) {
          paths[target] += paths[tile];
        }
      }
    }
  }
}

export function reachability(graph: MovementGraph, origin: number): Uint8Array<ArrayBuffer> {
  const search = new ShortestPaths(graph);
  search.run(origin);
  return Uint8Array.from(search.distance, (cost, tile) => {
    if (!graph.usable[tile]) return REACH.impassable;
    if (tile === origin) return REACH.origin;
    if (!Number.isFinite(cost)) return REACH.disconnected;
    const turn = Math.ceil(cost / POINTS_PER_TURN);
    return turn <= MAX_TURNS ? turn : REACH.beyond;
  });
}

export interface Chokepoints {
  tiles: Float64Array<ArrayBuffer>;
  edges: Float64Array<ArrayBuffer>;
  pairs: number;
}

/** Restricted Brandes. Coincident towns retain their separate pair weights. */
export function townBetweenness(graph: MovementGraph, towns: readonly number[]): Chokepoints {
  const search = new ShortestPaths(graph);
  const weight = new Uint32Array(graph.usable.length);
  const tiles = new Float64Array(weight.length);
  const edges = new Float64Array(graph.corridor.length);
  const dependency = new Float64Array(weight.length);
  for (const tile of towns) if (graph.usable[tile]) weight[tile]++;
  const { order, distance, paths } = search;
  let directedPairs = 0;
  for (let source = 0; source < weight.length; source++) {
    const sourceWeight = weight[source];
    if (!sourceWeight) continue;
    search.run(source, undefined, true);
    dependency.fill(0);
    for (let i = search.visited - 1; i > 0; i--) {
      const tile = order[i];
      const targetWeight = weight[tile];
      directedPairs += sourceWeight * targetWeight;
      tiles[tile] += sourceWeight * dependency[tile];
      const downstream = targetWeight + dependency[tile];
      if (!downstream) continue;
      for (let slot = tile * DEGREE, end = slot + DEGREE; slot < end; slot++) {
        const previous = graph.neighbour[slot];
        if (previous === -1 || distance[previous] + graph.cost[slot] !== distance[tile]) continue;
        const fraction = (paths[previous] / paths[tile]) * downstream;
        dependency[previous] += fraction;
        edges[graph.edge[slot]] += sourceWeight * fraction;
      }
    }
  }
  // Directed scores divided by directed pairs equal undirected shares.
  if (directedPairs) {
    for (let tile = 0; tile < tiles.length; tile++) tiles[tile] /= directedPairs;
    for (let edge = 0; edge < edges.length; edge++) edges[edge] /= directedPairs;
  }
  return { tiles, edges, pairs: directedPairs / 2 };
}
