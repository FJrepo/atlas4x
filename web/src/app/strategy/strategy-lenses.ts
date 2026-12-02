import { isInt32, tileKey, type CanonicalDirection } from '../core/grid/grid';
import type { Lens, Release } from '../core/release/release';
import type { Closure } from './movement-graph';
import { reachLabel } from './strategy-i18n';

export const CHOKEPOINT_LENS: Lens = {
  id: 'chokepoints',
  metric: 'terrain.chokepoints',
  label: { de: 'Engstellen', en: 'Chokepoints' },
  palette: 'sequential',
};
export const REACH_LENS: Lens = {
  id: 'reachability',
  metric: 'terrain.reachability',
  label: reachLabel,
  palette: 'categorical',
};

export function hasMovement(release: Release | null): release is Release {
  return !!release?.metricsById.has('terrain.class') && release.metricsById.has('terrain.passable');
}

export function strategyLens(id: string | null): Lens | undefined {
  if (id === CHOKEPOINT_LENS.id) return CHOKEPOINT_LENS;
  if (id === REACH_LENS.id) return REACH_LENS;
  return undefined;
}

export function closureKey(release: Release, closure: Closure): string {
  const key = tileKey(release.tiles.q[closure.tile], release.tiles.r[closure.tile]);
  return closure.dir ? key + '.' + closure.dir : key;
}

export function parseClosure(release: Release, value: string | null): Closure | undefined {
  const match = value?.match(/^(-?\d+)_(-?\d+)(?:\.(E|NE|NW))?$/);
  if (!match) return undefined;
  const [, q, r, dir] = match;
  if (!isInt32(Number(q)) || !isInt32(Number(r))) return undefined;
  const tile = release.tiles.byKey.get(tileKey(Number(q), Number(r)));
  if (tile === undefined) return undefined;
  return { tile, dir: dir as CanonicalDirection | undefined };
}
