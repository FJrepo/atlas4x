import { ROW_SPACING, WIDTH, hexAt, tileKey, type Bbox } from '../core/grid/grid';
import { municipalityContext } from '../core/release/places';
import type { AdminUnit, TileIndex } from '../core/release/release';

const LEVELS = ['municipality', 'district', 'state'] as const;
type Level = (typeof LEVELS)[number];
type Location = Pick<AdminUnit, 'id' | 'level'>;

// Maximum visible span for a useful label at each administrative level, in metres.
const SPAN: Record<Level, number> = { municipality: 45_000, district: 150_000, state: 440_000 };

export function viewportLocations(
  tiles: Pick<TileIndex, 'byKey'>,
  units: readonly AdminUnit[],
  owner: (tile: number) => AdminUnit | undefined,
  fullCountries: ReadonlySet<string>,
) {
  const byId = new Map(units.map((unit) => [unit.id, unit]));
  const ancestors = new Map<string, ReturnType<typeof municipalityContext>>();
  return ([west, south, east, north]: Bbox, previous?: AdminUnit): AdminUnit | undefined => {
    const span = Math.max(east - west, north - south);
    const eligible = LEVELS.filter(
      (level) => span <= SPAN[level] * (previous?.level === level ? 1.12 : 1),
    );
    if (!eligible.length) return;

    const votes = new Map<Level, Map<AdminUnit, number>>(
      eligible.map((level) => [level, new Map()]),
    );
    let samples = 0;
    const sample = (q: number, r: number) => {
      samples++;
      const index = tiles.byKey.get(tileKey(q, r));
      const municipality = index === undefined ? undefined : owner(index);
      if (!municipality || !fullCountries.has(municipality.iso)) return;
      let parents = ancestors.get(municipality.id);
      if (!parents) {
        parents = municipalityContext(municipality, byId);
        ancestors.set(municipality.id, parents);
      }
      for (const [level, counts] of votes) {
        const unit = level === 'municipality' ? municipality : parents[level];
        if (unit) counts.set(unit, (counts.get(unit) ?? 0) + 1);
      }
    };

    // Equal-area hexes serve as viewport samples. Include fog and off-map samples in the denominator.
    for (let r = Math.ceil(south / ROW_SPACING); r <= Math.floor(north / ROW_SPACING); r++) {
      for (let q = Math.ceil(west / WIDTH - r / 2); q <= Math.floor(east / WIDTH - r / 2); q++) {
        sample(q, r);
      }
    }
    if (!samples) {
      const { q, r } = hexAt((west + east) / 2, (south + north) / 2);
      sample(q, r);
    }

    for (const counts of votes.values()) {
      const unit = dominantLocation(counts, samples, previous);
      if (unit) return unit;
    }
    return undefined;
  };
}

function dominantLocation(
  counts: ReadonlyMap<AdminUnit, number>,
  samples: number,
  previous?: Location,
): AdminUnit | undefined {
  const ranked = [...counts].sort((a, b) => b[1] - a[1]);
  const [leader, count] = ranked[0] ?? [];
  if (!leader || count === undefined) return;
  const held = ranked.find(([unit]) => unit.id === previous?.id);
  if (held && held[1] >= samples * 0.4 && count - held[1] < samples * 0.12) return held[0];
  if (count >= samples * 0.5 && count - (ranked[1]?.[1] ?? 0) >= samples * 0.1) return leader;
  return undefined;
}
