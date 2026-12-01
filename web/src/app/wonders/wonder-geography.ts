import {
  center,
  neighbours,
  RADIUS,
  tileKey,
  vertices,
  WIDTH,
  type Point,
} from '../core/grid/grid';
import type { AdminUnit, MetricValue, Release, TileIndex } from '../core/release/release';
import type { WonderFeature } from '../core/release/wonder-features';
import { parkArea } from '../map/landmarks/national-parks';

export interface HexPicture {
  path: string;
  width: number;
  height: number;
}

function austria(tiles: TileIndex, tile: number): boolean {
  return tiles.country[tile] === 'AT' && tiles.role[tile] === 'full';
}

function hexPicture(tiles: TileIndex, indices: ReadonlySet<number>, padding: Point) {
  const centres = [...indices].map((tile) => center(tiles.q[tile], tiles.r[tile]));
  const xs = centres.map(([x]) => x);
  const ys = centres.map(([, y]) => y);
  const left = Math.min(...xs) - padding[0];
  const top = Math.max(...ys) + padding[1];
  const km = (metres: number) => Math.round(metres / 100) / 10;
  const project = ([x, y]: Point): Point => [km(x - left), km(top - y)];
  const width = km(Math.max(...xs) + padding[0] - left);
  const height = km(top - Math.min(...ys) + padding[1]);
  const path = [...indices]
    .map((tile) => 'M' + vertices(tiles.q[tile], tiles.r[tile]).map(project).join('L') + 'Z')
    .join('');
  return { path, width, height, project };
}

const locatorByTiles = new WeakMap<TileIndex, ReturnType<typeof hexPicture>>();

export function austriaLocator(tiles: TileIndex) {
  const cached = locatorByTiles.get(tiles);
  if (cached) return cached;
  const indices = new Set([...tiles.q.keys()].filter((tile) => austria(tiles, tile)));
  if (!indices.size) return undefined;
  const locator = hexPicture(tiles, indices, [WIDTH, 1.5 * RADIUS]);
  locatorByTiles.set(tiles, locator);
  return locator;
}

export function parkFootprints(
  parks: readonly WonderFeature[],
  release: Pick<Release, 'tiles' | 'units' | 'fogTiles' | 'placeSummary' | 'fragments'>,
  shares: readonly MetricValue[],
  stateByMunicipality: ReadonlyMap<string, AdminUnit>,
) {
  const { tiles, units, placeSummary, fragments } = release;
  const eligible = new Set(
    parkArea(shares, tiles, release.fogTiles)
      .tint.map(({ tile }) => tile)
      .filter((tile) => austria(tiles, tile)),
  );
  const municipalityByTile = new Map<number, { id: string; share: number }>();
  if (!placeSummary && fragments) {
    fragments.tile.forEach((tile, row) => {
      const id = fragments.unit[row];
      const share = fragments.areaShare[row];
      if (
        eligible.has(tile) &&
        stateByMunicipality.has(id) &&
        share > (municipalityByTile.get(tile)?.share ?? 0)
      ) {
        municipalityByTile.set(tile, { id, share });
      }
    });
  }
  const result = new Map<string, { picture: HexPicture; states: AdminUnit[] }>();
  if (!eligible.size) return result;

  for (const park of parks) {
    const anchor = park.sites[0].tile;
    let seed = anchor;
    if (!eligible.has(anchor)) {
      // A published point can fall on a cell just outside the tint.
      const [x, y] = center(tiles.q[anchor], tiles.r[anchor]);
      let closest = Infinity;
      for (const tile of eligible) {
        const [cx, cy] = center(tiles.q[tile], tiles.r[tile]);
        const distance = (cx - x) ** 2 + (cy - y) ** 2;
        if (distance < closest) {
          seed = tile;
          closest = distance;
        }
      }
    }
    const footprint = new Set([seed]);
    const stateCounts = new Map<AdminUnit, number>();
    for (const tile of footprint) {
      for (const { q, r } of neighbours(tiles.q[tile], tiles.r[tile])) {
        const next = tiles.byKey.get(tileKey(q, r));
        if (next !== undefined && eligible.has(next)) footprint.add(next);
      }
      const row = placeSummary?.dominantMunicipality[tile];
      const id = row == null ? municipalityByTile.get(tile)?.id : units[row].id;
      const state = id && stateByMunicipality.get(id);
      if (state) stateCounts.set(state, (stateCounts.get(state) ?? 0) + 1);
    }
    // A single border cell can be assigned to a state neighbouring the park.
    const coreStates = [...stateCounts].filter(([, count]) => count >= 2).map(([state]) => state);
    result.set(park.id, {
      picture: hexPicture(tiles, footprint, [3000, 3500]),
      states: coreStates.length ? coreStates : [...stateCounts.keys()],
    });
  }
  return result;
}
