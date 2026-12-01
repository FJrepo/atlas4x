import { DIRECTIONS, neighbour, tileKey } from '../core/grid/grid';
import type { TileIndex } from '../core/release/release';

const FOG_FADE_HEXES = 8;
const RELEASE_EDGE_HEXES = 5;
export const MAX_FOG_WEIGHT = FOG_FADE_HEXES * RELEASE_EDGE_HEXES;

/** Preblend fog into the lattice by distance from coverage and at the release cutout. */
export function fogWeights(
  { q, r, byKey }: Pick<TileIndex, 'q' | 'r' | 'byKey'>,
  fog: readonly boolean[],
): Uint8Array<ArrayBuffer> {
  const weights = new Uint8Array(q.length);
  if (!fog.some(Boolean)) return weights.fill(MAX_FOG_WEIGHT);

  // Seed the search with every full-coverage tile. Each fog tile is visited at most once.
  const queue = new Int32Array(q.length);
  const coverage = new Uint8Array(q.length);
  let end = 0;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (let i = 0; i < q.length; i++) {
    if (!fog[i]) {
      queue[end++] = i;
      coverage[i] = FOG_FADE_HEXES + 1;
    }
    const x = q[i] + r[i] / 2;
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, r[i]);
    bottom = Math.max(bottom, r[i]);
  }
  for (let start = 0; start < end; start++) {
    const tile = queue[start];
    const nextWeight = coverage[tile] - 1;
    if (nextWeight === 0) break;
    for (const direction of DIRECTIONS) {
      const other = neighbour(q[tile], r[tile], direction);
      const adjacent = byKey.get(tileKey(other.q, other.r));
      if (adjacent === undefined || coverage[adjacent]) continue;
      coverage[adjacent] = nextWeight;
      queue[end++] = adjacent;
    }
  }
  for (let i = 0; i < q.length; i++) {
    if (!fog[i]) {
      weights[i] = MAX_FOG_WEIGHT;
      continue;
    }
    const x = q[i] + r[i] / 2;
    const edge = Math.min(
      RELEASE_EDGE_HEXES,
      Math.floor(Math.min(x - left, right - x, r[i] - top, bottom - r[i])),
    );
    weights[i] = coverage[i] * edge;
  }
  return weights;
}

export function fadeToLattice(
  channels: readonly number[],
  lattice: readonly number[],
  weight: number,
): readonly number[] {
  return weight >= MAX_FOG_WEIGHT
    ? channels
    : channels.map((channel, i) =>
        Math.round(lattice[i] + ((channel - lattice[i]) * weight) / MAX_FOG_WEIGHT),
      );
}
