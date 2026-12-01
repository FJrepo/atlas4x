import type { CountryShares, Manifest, TileIndex } from './release';

/** Map fog is based on full-coverage area, independently of the majority country's role. */
export function fogTiles(
  tiles: Pick<TileIndex, 'count' | 'role'>,
  countries: Manifest['countries'],
  shares?: CountryShares,
): boolean[] {
  if (shares === undefined) return tiles.role.map((role) => role === 'fog' || role === null);
  const full = new Set(countries.filter(({ role }) => role === 'full').map(({ iso }) => iso));
  const coverage = new Float64Array(tiles.count);
  shares.tile.forEach((tile, row) => {
    if (full.has(shares.iso[row])) coverage[tile] += shares.share[row];
  });
  return Array.from(coverage, (share) => share < 0.25);
}
