import type { AdminUnit } from './release';

// Keep these tiers and the coverage rule in sync with LabelPriority.java.
const METROPOLIS_MIN = 1_000_000;
const OVERVIEW_MIN = 20_000;
const TOWN_MIN = 10_000;

export type LabelTier = 1 | 2 | 3 | 4 | 5 | 6;

export interface LabelCandidate {
  id: string;
  name: string;
  /** First-level region key, or null when the unit gets no region guarantee. */
  region: string | null;
  /** Second-level unit key (district, else NUTS 3), or null/absent without a district guarantee. */
  district?: string | null;
  population: number;
}

export interface RankedLabel<T extends LabelCandidate> {
  candidate: T;
  regionWinner: boolean;
  districtWinner: boolean;
  tier: LabelTier;
  overview: boolean;
}

export function labelTier(
  population: number,
  regionWinner: boolean,
  districtWinner: boolean,
): LabelTier {
  if (population >= METROPOLIS_MIN) return 1;
  if (regionWinner) return 2;
  if (districtWinner) return 3;
  return population >= OVERVIEW_MIN ? 4 : population >= TOWN_MIN ? 5 : 6;
}

// Java String order, so both ports break ties identically.
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function compareCandidates(a: LabelCandidate, b: LabelCandidate): number {
  return b.population - a.population || compare(a.name, b.name) || compare(a.id, b.id);
}

/** Candidates in label priority order with their tiers. */
export function rankLabels<T extends LabelCandidate>(
  candidates: Iterable<T>,
  compare: (a: T, b: T) => number = compareCandidates,
): RankedLabel<T>[] {
  const sorted = [...candidates].sort(compare);
  const regions = new Set<string>();
  const districts = new Set<string>();
  const winners: RankedLabel<T>[] = [];
  const rest: RankedLabel<T>[] = [];
  for (const candidate of sorted) {
    const winner = candidate.region !== null && !regions.has(candidate.region);
    if (winner) regions.add(candidate.region!);
    const district = candidate.district ?? null;
    const districtWinner = district !== null && !districts.has(district);
    if (districtWinner) districts.add(district);
    (winner ? winners : rest).push({
      candidate,
      regionWinner: winner,
      districtWinner,
      tier: labelTier(candidate.population, winner, districtWinner),
      overview: winner || candidate.population >= OVERVIEW_MIN,
    });
  }
  return [...winners, ...rest];
}

/**
 * Order of a regional view: region winners, then district winners, then the rest, each group in
 * `rankLabels` order (stable). Port of `LabelPriority.regionalOrder` without a framed area.
 */
export function regionalOrder<T extends { regionWinner: boolean; districtWinner: boolean }>(
  ranked: readonly T[],
): T[] {
  const group = (label: T) => (label.regionWinner ? 0 : label.districtWinner ? 1 : 2);
  return ranked
    .map((label, index) => ({ label, index }))
    .sort((a, b) => group(a.label) - group(b.label) || a.index - b.index)
    .map(({ label }) => label);
}

type RegionUnit = Pick<AdminUnit, 'id' | 'iso' | 'level' | 'code' | 'parents'>;

/**
 * First-level region key of a unit: its first `state` ancestor (breadth-first along `parents`), else the
 * NUTS-2 prefix of its first `nuts3` ancestor, else its country. Null outside the full-coverage countries.
 */
export function labelRegion(
  unit: RegionUnit,
  byId: ReadonlyMap<string, RegionUnit>,
  fullCountries: ReadonlySet<string>,
): string | null {
  if (!unit.iso || !fullCountries.has(unit.iso)) return null;
  let nuts2: string | null = null;
  const queue = [...(Array.isArray(unit.parents) ? unit.parents : [])];
  const seen = new Set<string>();
  while (queue.length) {
    const parent = byId.get(queue.shift()!);
    if (!parent || seen.has(parent.id)) continue;
    seen.add(parent.id);
    if (parent.level === 'state') return `state:${parent.id}`;
    if (
      nuts2 === null &&
      parent.level === 'nuts3' &&
      typeof parent.code === 'string' &&
      parent.code.length >= 4
    )
      nuts2 = `nuts2:${parent.code.slice(0, 4)}`;
    if (Array.isArray(parent.parents)) queue.push(...parent.parents);
  }
  return nuts2 ?? `country:${unit.iso}`;
}

/**
 * Second-level unit key of a unit: `district:<id>` of its first `district` ancestor (breadth-first along
 * `parents`), else `nuts3:<id>` of its first `nuts3` ancestor. Null outside the full-coverage countries
 * or without such an ancestor.
 */
export function labelDistrict(
  unit: RegionUnit,
  byId: ReadonlyMap<string, RegionUnit>,
  fullCountries: ReadonlySet<string>,
): string | null {
  if (!unit.iso || !fullCountries.has(unit.iso)) return null;
  let nuts3: string | null = null;
  const queue = [...(Array.isArray(unit.parents) ? unit.parents : [])];
  const seen = new Set<string>();
  while (queue.length) {
    const parent = byId.get(queue.shift()!);
    if (!parent || seen.has(parent.id)) continue;
    seen.add(parent.id);
    if (parent.level === 'district') return `district:${parent.id}`;
    if (nuts3 === null && parent.level === 'nuts3') nuts3 = `nuts3:${parent.id}`;
    if (Array.isArray(parent.parents)) queue.push(...parent.parents);
  }
  return nuts3;
}

/**
 * Use the release's point-on-surface tiles as coverage evidence. A named unit must have its anchor
 * inside the world, and a strict majority of its published municipality anchors must be inside.
 * The fallback NUTS-2 and country groupings have no single admin record, so use the member count.
 */
export function coveredLabelGroups(
  units: ReadonlyMap<string, AdminUnit>,
  fullCountries: ReadonlySet<string>,
  hasAnchor: (unit: AdminUnit) => boolean,
): ReadonlySet<string> {
  const coverage = new Map<string, { covered: number; total: number }>();
  for (const unit of units.values()) {
    if (unit.level !== 'municipality' || !fullCountries.has(unit.iso)) continue;
    for (const group of [
      labelRegion(unit, units, fullCountries),
      labelDistrict(unit, units, fullCountries),
    ]) {
      if (group === null) continue;
      const counts = coverage.get(group) ?? { covered: 0, total: 0 };
      counts.total++;
      if (hasAnchor(unit)) counts.covered++;
      coverage.set(group, counts);
    }
  }
  const result = new Set<string>();
  for (const [group, { covered, total }] of coverage) {
    if (covered * 2 <= total) continue;
    const separator = group.indexOf(':');
    const level = group.slice(0, separator);
    const admin = units.get(group.slice(separator + 1));
    if (level === 'country' || level === 'nuts2' || (admin && hasAnchor(admin))) result.add(group);
  }
  return result;
}
