import type { PlaceSummary } from '../core/release/map-view';
import type { AdminUnit } from '../core/release/release';
import { MAX_TURNS, ShortestPaths, type MovementGraph } from './movement-graph';
import type { Settlement, StrategyFragments } from './strategy-data';

export type ValleyNote = 'strategyValleyViaGermany' | 'strategyValleyAlternative';

export function kleinwalsertal(
  graph: MovementGraph,
  country: readonly (string | null)[],
  units: readonly AdminUnit[],
  places: readonly Settlement[],
  fragments?: StrategyFragments,
  summary?: PlaceSummary,
) {
  const index = units.findIndex(
    ({ iso, level, code }) => iso === 'AT' && level === 'municipality' && code === '80228',
  );
  if (index === -1) return null;
  const id = units[index].id;
  const anchor = places.find((place) => place.id === id)?.tile;
  if (anchor === undefined || country[anchor] !== 'AT' || !graph.usable[anchor]) return null;

  // Compare municipal area shares when the release predates the place sidecar.
  const valleyTiles = new Set([anchor]);
  if (summary) {
    summary.dominantMunicipality.forEach((dominant, tile) => {
      if (dominant === index && country[tile] === 'AT') valleyTiles.add(tile);
    });
  } else if (fragments) {
    const municipalities = new Set(
      units.filter(({ level }) => level === 'municipality').map(({ id }) => id),
    );
    const dominant = new Map<number, number>();
    fragments.tile.forEach((tile, row) => {
      if (country[tile] !== 'AT' || !municipalities.has(fragments.unit[row])) return;
      const share = fragments.areaShare[row];
      if (!Number.isFinite(share) || share <= (dominant.get(tile) ?? 0)) return;
      dominant.set(tile, share);
      if (fragments.unit[row] === id) valleyTiles.add(tile);
      else if (tile !== anchor) valleyTiles.delete(tile);
    });
  }

  const restOfAustria = places
    .filter(
      (place) => place.iso === 'AT' && country[place.tile] === 'AT' && !valleyTiles.has(place.tile),
    )
    .map(({ tile }) => tile);
  if (!restOfAustria.length) return null;

  // An unrestricted route establishes reachability. Removing German tiles also checks whether
  // a longer route or a tied shortest route can avoid Germany.
  const neighbour = graph.neighbour.map((tile) => (country[tile] === 'DE' ? -1 : tile));
  const withoutGermany = new ShortestPaths({ ...graph, neighbour });
  const reachesRest = () =>
    restOfAustria.some((tile) => Number.isFinite(withoutGermany.distance[tile]));
  withoutGermany.run(anchor);
  const anchorHasAlternative = reachesRest();
  const fromAnchor = withoutGermany.distance.slice();
  return (origin: number, bands: Uint8Array): ValleyNote | null => {
    if (country[origin] !== 'AT') return null;
    if (valleyTiles.has(origin)) {
      if (!restOfAustria.some((tile) => bands[tile] >= 1 && bands[tile] <= MAX_TURNS)) return null;
      if (anchorHasAlternative) return 'strategyValleyAlternative';
      if (origin === anchor) return 'strategyValleyViaGermany';
      withoutGermany.run(origin);
      return reachesRest() ? 'strategyValleyAlternative' : 'strategyValleyViaGermany';
    }
    if (anchorHasAlternative || bands[anchor] < 1 || bands[anchor] > MAX_TURNS) return null;
    return Number.isFinite(fromAnchor[origin]) ? null : 'strategyValleyViaGermany';
  };
}
