import type { PlaceSummary } from '../core/release/map-view';
import {
  coveredLabelGroups,
  labelDistrict,
  labelRegion,
  rankLabels,
} from '../core/release/label-priority';
import type { AdminUnit, Fragments, TileRole } from '../core/release/release';

export type StrategyFragments = Fragments & { gdp?: (number | null)[] };

export interface Settlement {
  id: string;
  name: string;
  tile: number;
  population: number | null;
  gdp: number | null;
  full: boolean;
  iso: string;
}

export function strategyPlaces(
  units: readonly AdminUnit[],
  countries: readonly { iso: string; role: TileRole }[],
  tileCount: number,
  fragments?: StrategyFragments,
  summary?: PlaceSummary,
): Settlement[] {
  const coverage = new Map(countries.map(({ iso, role }) => [iso, role]));
  const allocations = new Map<
    string,
    { tile: number; peak: number; population: number | null; gdp: number | null }
  >();
  const validTile = (tile: number | null | undefined): tile is number =>
    tile != null && Number.isInteger(tile) && tile >= 0 && tile < tileCount;
  if (fragments) {
    fragments.tile.forEach((tile, row) => {
      if (!validTile(tile)) return;
      const id = fragments.unit[row];
      const population = fragments.pop?.[row];
      const gdp = fragments.gdp?.[row];
      let allocation = allocations.get(id);
      if (!allocation) {
        allocation = { tile, peak: -Infinity, population: null, gdp: null };
        allocations.set(id, allocation);
      }
      if (typeof population === 'number' && Number.isFinite(population)) {
        allocation.population = (allocation.population ?? 0) + population;
        if (
          population > allocation.peak ||
          (population === allocation.peak && tile < allocation.tile)
        ) {
          allocation.peak = population;
          allocation.tile = tile;
        }
      }
      if (typeof gdp === 'number' && Number.isFinite(gdp)) {
        allocation.gdp = (allocation.gdp ?? 0) + gdp;
      }
    });
  }

  return units.flatMap((unit, index) => {
    if (unit.level !== 'municipality' || !unit.name?.trim() || !coverage.has(unit.iso)) return [];
    const allocation = allocations.get(unit.id);
    const tile =
      summary?.settlementTile[index] ??
      (allocation?.population != null ? allocation.tile : unit.tile);
    if (!validTile(tile)) return [];
    return [
      {
        id: unit.id,
        name: unit.name,
        iso: unit.iso,
        tile,
        population:
          allocation?.population ??
          (fragments ? null : (summary?.settlementPopulation[index] ?? null)),
        gdp: allocation?.gdp ?? null,
        full: coverage.get(unit.iso) === 'full',
      },
    ];
  });
}

export function strategyTowns(
  units: readonly AdminUnit[],
  places: readonly Settlement[],
  count: number,
  includeFog: boolean,
): { chokepoints: Settlement[]; major: Settlement[] } {
  const selected = places.filter(({ full }) => full || includeFog);
  const countries = new Set(selected.map(({ iso }) => iso));
  const byId = new Map(units.map((unit) => [unit.id, unit]));
  const covered = coveredLabelGroups(
    byId,
    countries,
    ({ tile }) => tile !== null && tile >= 0 && tile < count,
  );
  const candidates = selected.map((place) => {
    const unit = byId.get(place.id)!;
    const region = labelRegion(unit, byId, countries);
    const district = labelDistrict(unit, byId, countries);
    return {
      id: place.id,
      name: place.name,
      population: place.population ?? 0,
      region: region && covered.has(region) ? region : null,
      district: district && covered.has(district) ? district : null,
      place,
    };
  });
  const ranked = rankLabels(candidates);
  return {
    chokepoints: ranked.filter(({ tier }) => tier <= 3).map(({ candidate }) => candidate.place),
    major: ranked.filter(({ overview }) => overview).map(({ candidate }) => candidate.place),
  };
}
