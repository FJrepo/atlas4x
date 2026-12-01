import type { AdminUnit, Fragments, Manifest } from './release';

// Java String order, as in AdminArea.assign.
const before = (a: string, b: string) => a < b;

/**
 * Port of `AdminArea.assign` (atlas render): for every tile, the unit of `level` with the largest area
 * share of the tile, or null when no unit of that level has a fragment there. A unit's share is the sum
 * of `areaShare` over the fragments of the unit and its descendants. Only units of the manifest's
 * full-coverage countries compete. Ties go to the lower unit ID.
 */
export function assignTiles(
  tileCount: number,
  units: readonly AdminUnit[],
  fragments: Pick<Fragments, 'tile' | 'unit' | 'areaShare'> | undefined,
  countries: Manifest['countries'],
  level: AdminUnit['level'],
): (string | null)[] {
  const out: (string | null)[] = new Array(tileCount).fill(null);
  if (!fragments || !Array.isArray(fragments.tile)) return out;
  const full = new Set(countries.filter(({ role }) => role === 'full').map(({ iso }) => iso));
  const byId = new Map<string, AdminUnit>();
  for (const unit of units) {
    if (full.has(unit.iso) && !byId.has(unit.id)) byId.set(unit.id, unit);
  }
  const ancestors = new Map<string, string | null>();
  const ancestorAt = (id: string): string | null => {
    const queue = [id];
    const seen = new Set<string>();
    while (queue.length) {
      const unit = byId.get(queue.shift()!);
      if (!unit || seen.has(unit.id)) continue;
      seen.add(unit.id);
      if (unit.level === level) return unit.id;
      queue.push(...(unit.parents ?? []));
    }
    return null;
  };
  const shares: (Map<string, number> | undefined)[] = new Array(tileCount);
  fragments.tile.forEach((tile, row) => {
    if (!Number.isInteger(tile) || tile < 0 || tile >= tileCount) return;
    const id = fragments.unit[row];
    let owner = ancestors.get(id);
    if (owner === undefined) {
      owner = ancestorAt(id);
      ancestors.set(id, owner);
    }
    const share = fragments.areaShare[row];
    if (owner === null || !(share > 0)) return;
    const tileShares = (shares[tile] ??= new Map());
    tileShares.set(owner, (tileShares.get(owner) ?? 0) + share);
  });
  shares.forEach((tileShares, tile) => {
    if (!tileShares) return;
    let best: string | null = null;
    let bestShare = -1;
    for (const [id, share] of tileShares) {
      if (share > bestShare || (share === bestShare && best !== null && before(id, best))) {
        best = id;
        bestShare = share;
      }
    }
    out[tile] = best;
  });
  return out;
}
