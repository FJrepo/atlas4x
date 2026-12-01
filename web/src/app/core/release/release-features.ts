import { hexAt } from '../grid/grid';
import { fogTiles } from './tile-coverage';
import { requireValid } from './release-error';
import { validateWonders, WONDER_FILE } from './wonder-features';
import type { AdminUnit, CountryShares, Manifest, TileIndex, UnescoFeature } from './release';

export function featureData(
  optional: Map<string, unknown>,
  sourceIds: Set<string>,
  tiles: TileIndex,
  units: AdminUnit[],
  manifest: Manifest,
) {
  const unescoPath = 'tiles/unesco-features.json';
  const unesco = new Map<number, UnescoFeature[]>();
  if (optional.has(unescoPath)) {
    const rows = optional.get(unescoPath) as UnescoFeature[];
    requireValid(Array.isArray(rows), unescoPath);
    const ids = new Set<string>();
    const qids = new Set<string>();
    for (const row of rows) {
      requireValid(
        row &&
          Number.isInteger(row.tile) &&
          row.tile >= 0 &&
          row.tile < tiles.count &&
          typeof row.id === 'string' &&
          /^[0-9]+[a-z]*(-[0-9]{3})?$/.test(row.id) &&
          !ids.has(row.id) &&
          typeof row.qid === 'string' &&
          /^Q[1-9][0-9]*$/.test(row.qid) &&
          !qids.has(row.qid) &&
          typeof row.name?.de === 'string' &&
          row.name.de.trim().length > 0 &&
          typeof row.name?.en === 'string' &&
          row.name.en.trim().length > 0 &&
          Number.isFinite(row.x) &&
          Number.isFinite(row.y),
        unescoPath,
      );
      const { q, r } = hexAt(row.x, row.y);
      requireValid(q === tiles.q[row.tile] && r === tiles.r[row.tile], unescoPath);
      ids.add(row.id);
      qids.add(row.qid);
      const onTile = unesco.get(row.tile) ?? [];
      onTile.push(row);
      unesco.set(row.tile, onTile);
    }
  }
  const countrySharesPath = 'tiles/country-shares.json';
  const shares = optional.get(countrySharesPath) as CountryShares | undefined;
  if (optional.has(countrySharesPath)) {
    requireValid(
      shares &&
        Array.isArray(shares.tile) &&
        Array.isArray(shares.iso) &&
        Array.isArray(shares.share) &&
        shares.iso.length === shares.tile.length &&
        shares.share.length === shares.tile.length &&
        shares.tile.every((tile) => Number.isInteger(tile) && tile >= 0 && tile < tiles.count) &&
        shares.iso.every((iso) => typeof iso === 'string') &&
        shares.share.every((share) => typeof share === 'number' && share > 0 && share <= 1),
      countrySharesPath,
    );
    const sums = new Float64Array(tiles.count);
    shares.tile.forEach((tile, row) => {
      sums[tile] += shares.share[row];
    });
    requireValid(
      sums.every((sum) => sum <= 1 + 1e-6),
      countrySharesPath,
    );
  }
  return {
    fogTiles: fogTiles(tiles, manifest.countries ?? [], shares),
    wonders: optional.has(WONDER_FILE)
      ? validateWonders(optional.get(WONDER_FILE), tiles, units, sourceIds, unesco)
      : undefined,
    unesco: optional.has(unescoPath) ? unesco : undefined,
  };
}
