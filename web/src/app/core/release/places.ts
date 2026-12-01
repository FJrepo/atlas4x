import { center, type Point } from '../grid/grid';
import { indexPlaceName, placeNameMatcher, type PlaceNames } from '../place-name';
import { adminAncestors } from './admin-ancestry';
import {
  coveredLabelGroups,
  labelDistrict,
  labelRegion,
  rankLabels,
  type LabelTier,
} from './label-priority';
import type { AdminUnit, MetricData, Release } from './release';

export interface LakeCountries {
  foreign: readonly string[];
  partly: boolean;
}

export interface Place extends PlaceNames {
  id: string;
  iso: string;
  level: AdminUnit['level'] | 'lake' | 'site';
  tile: number;
  point: Point;
  population: number;
  state?: string;
  district?: string;
  regionTiles?: readonly number[];
  lakeCountries?: LakeCountries;
}

export interface MunicipalityLabel {
  id: string;
  name: string;
  tile: number;
  point: Point;
  population: number;
  /** Size tier (1 largest), see label-priority.ts. */
  tier: LabelTier;
  overview: boolean;
  regionWinner: boolean;
  /** Most populous municipality of its district (or NUTS 3); placed early in regional views. */
  districtWinner: boolean;
}

export const foldPlaceName = (name: string): string =>
  name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('ß', 'ss').trim();

// Local fallbacks for releases whose Austrian records only carry their canonical names.
const AUSTRIAN_EXONYMS = new Map([
  ['Wien', 'Vienna'],
  ['Niederösterreich', 'Lower Austria'],
  ['Oberösterreich', 'Upper Austria'],
  ['Steiermark', 'Styria'],
  ['Kärnten', 'Carinthia'],
  ['Tirol', 'Tyrol'],
  ['Österreich', 'Austria'],
]);
const LAKE_EXONYMS = new Map([['Bodensee', 'Lake Constance']]);

export function englishAdminName(unit: AdminUnit): string | undefined {
  const english = unit.label?.en;
  if (typeof english === 'string' && english.trim()) return english.trim();
  return unit.iso === 'AT' ? AUSTRIAN_EXONYMS.get(unit.name) : undefined;
}

export function adminSearchNames(unit: AdminUnit | undefined): Omit<PlaceNames, 'name'> {
  return unit ? { englishName: englishAdminName(unit), germanName: unit.label?.de } : {};
}

export function searchPlaceName({ name, englishName }: PlaceNames): string {
  return englishName && englishName !== name ? `${name} (${englishName})` : name;
}

/** Swiss states are cantons. */
export const placeLevelKey = ({ level, iso }: Pick<Place, 'level' | 'iso'>) =>
  level === 'state' && iso === 'CH' ? 'place_canton' : (`place_${level}` as const);

export function matchPlaces(places: readonly Place[], query: string, limit = 8): Place[] {
  const match = placeNameMatcher(query);
  if (!match) return [];
  const matches: Place[][] = [[], [], [], []];
  for (const place of places) {
    matches[match(indexPlaceName(place))]?.push(place);
  }
  return matches.flat().slice(0, limit);
}

export function indexPlaces(release: Release, population?: MetricData) {
  const index = buildIndex(release, population, false);
  let step = index.next();
  while (!step.done) step = index.next();
  return step.value;
}

/** Resolve canonical membership and fallback anchors without blocking input for the whole index. */
export async function indexSearchPlaces(release: Release, population?: MetricData) {
  const index = buildIndex(release, population, true);
  let step = index.next();
  while (!step.done) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    step = index.next();
  }
  return step.value.places;
}

function* buildIndex(release: Release, population: MetricData | undefined, searchOnly: boolean) {
  const { units, placeSummary, tiles } = release;
  const fragments = placeSummary ? undefined : release.fragments;
  const byId = new Map(
    units
      .filter((unit) => typeof unit?.name === 'string' && unit.name.trim())
      .map((unit) => [unit.id, unit]),
  );
  const isRegion = (unit: AdminUnit) => unit.level === 'state' || unit.level === 'district';
  const regionIdsByUnit = new Map<string, string[]>();
  const regionTiles = new Map<string, Set<number>>();
  const municipalityGroups = new Map<string, Place[]>();
  const strongest = new Map<string, { tile: number; area: number }>();
  const populations = new Map<string, number>();
  const settlements = new Map<string, { tile: number; peak: number; population: number }>();
  const municipality = new Map<number, { unit: AdminUnit; area?: number }>();
  const validTile = (tile: number | null): tile is number =>
    tile !== null && Number.isInteger(tile) && tile >= 0 && tile < tiles.count;

  placeSummary?.dominantMunicipality.forEach((unit, tile) => {
    if (unit !== null) municipality.set(tile, { unit: units[unit] });
  });
  const fragmentTiles = Array.isArray(fragments?.tile) ? fragments.tile : [];
  for (let row = 0; row < fragmentTiles.length; row++) {
    if (searchOnly && row % 512 === 0) yield;
    const tile = fragmentTiles[row];
    const unit = byId.get(fragments?.unit?.[row] ?? '');
    const area = fragments?.areaShare?.[row] ?? 0;
    if (!unit || !validTile(tile)) continue;
    const persons = fragments?.pop?.[row];
    if (unit.level === 'municipality' && typeof persons === 'number' && Number.isFinite(persons)) {
      const previous = settlements.get(unit.id);
      if (!previous) {
        settlements.set(unit.id, { tile, peak: persons, population: persons });
      } else {
        previous.population += persons;
        if (persons > previous.peak || (persons === previous.peak && tile < previous.tile)) {
          previous.tile = tile;
          previous.peak = persons;
        }
      }
    }
    if (!Number.isFinite(area) || area <= 0) continue;
    let regions = regionIdsByUnit.get(unit.id);
    if (!regions) {
      regions = [...adminAncestors(unit, byId)].filter((id) => {
        const parent = byId.get(id);
        return parent && isRegion(parent);
      });
      if (isRegion(unit) || unit.level === 'municipality') regions.unshift(unit.id);
      regionIdsByUnit.set(unit.id, regions);
    }
    for (const id of regions) {
      let members = regionTiles.get(id);
      if (!members) regionTiles.set(id, (members = new Set()));
      members.add(tile);
    }
    if (area > (strongest.get(unit.id)?.area ?? 0)) strongest.set(unit.id, { tile, area });
    if (unit.level !== 'municipality') continue;
    if (area > (municipality.get(tile)?.area ?? 0)) municipality.set(tile, { unit, area });

    const tilePopulation = population?.values[tile];
    const weight = fragments?.popWeight?.[row];
    const allocated =
      persons ??
      (typeof tilePopulation === 'number' && typeof weight === 'number' && Number.isFinite(weight)
        ? tilePopulation * weight
        : null);
    if (typeof allocated === 'number' && Number.isFinite(allocated))
      populations.set(unit.id, (populations.get(unit.id) ?? 0) + allocated);
  }

  const places: Place[] = [];
  const candidates: (Omit<
    MunicipalityLabel,
    'tier' | 'overview' | 'regionWinner' | 'districtWinner'
  > & {
    region: string | null;
    district: string | null;
  })[] = [];
  const fullCountries = new Set(
    (release.manifest?.countries ?? []).filter(({ role }) => role === 'full').map(({ iso }) => iso),
  );
  const coveredGroups = searchOnly
    ? new Set<string>()
    : coveredLabelGroups(byId, fullCountries, (unit) => validTile(unit.tile));
  const covered = (group: string | null) => (group && coveredGroups.has(group) ? group : null);
  const adminRow = placeSummary ? new Map(units.map(({ id }, row) => [id, row])) : undefined;
  let checked = 0;
  for (const unit of byId.values()) {
    if (searchOnly && checked++ % 256 === 0) yield;
    const hasCentroid = validTile(unit.tile);
    const settlement = settlements.get(unit.id);
    const row = adminRow?.get(unit.id) ?? -1;
    const anchor = placeSummary
      ? placeSummary.settlementTile[row]
      : (settlement?.tile ?? unit.tile);
    if (
      !searchOnly &&
      unit.level === 'municipality' &&
      fullCountries.has(unit.iso) &&
      validTile(anchor)
    ) {
      candidates.push({
        id: unit.id,
        name: unit.name,
        tile: anchor,
        point: center(tiles.q[anchor], tiles.r[anchor]),
        population: placeSummary?.settlementPopulation[row] ?? settlement?.population ?? 0,
        region: covered(labelRegion(unit, byId, fullCountries)),
        district: covered(labelDistrict(unit, byId, fullCountries)),
      });
    }
    // The sidecar supplies a provisional anchor and rank. Search selection resolves fragments.
    const members = regionTiles.get(unit.id);
    const tile = hasCentroid
      ? unit.tile
      : ((placeSummary ? anchor : strongest.get(unit.id)?.tile) ?? members?.values().next().value);
    if (tile == null) continue;
    const tilePopulation = population?.values[tile];
    const place: Place = {
      id: unit.id,
      iso: unit.iso,
      level: unit.level,
      name: unit.name,
      ...adminSearchNames(unit),
      tile,
      point:
        hasCentroid &&
        Array.isArray(unit.centroid) &&
        unit.centroid.length === 2 &&
        unit.centroid.every(Number.isFinite)
          ? unit.centroid
          : center(tiles.q[tile], tiles.r[tile]),
      population:
        placeSummary?.settlementPopulation[row] ??
        populations.get(unit.id) ??
        (typeof tilePopulation === 'number' ? tilePopulation : 0),
    };
    if (!placeSummary && (isRegion(unit) || unit.level === 'municipality')) {
      place.regionTiles = members ? [...members] : [tile];
    }
    if (unit.level === 'municipality') {
      const { state, district } = municipalityContext(unit, byId);
      place.state = state?.name;
      const key = `${state?.id ?? unit.iso}/${foldPlaceName(unit.name)}`;
      let group = municipalityGroups.get(key);
      if (!group) municipalityGroups.set(key, (group = []));
      group.push(place);
      place.district = district?.name;
    }
    places.push(place);
  }
  for (const group of municipalityGroups.values()) {
    if (group.length === 1 && group[0].state) group[0].district = undefined;
  }
  places.sort((a, b) => b.population - a.population || a.id.localeCompare(b.id));
  const lakes = new Map<string, { tile: number; areaKm2: number; extent: number[] }>();
  for (const entries of release.lakes?.values() ?? []) {
    for (const { name, tile, areaKm2 } of entries) {
      let lake = lakes.get(name);
      if (!lake) lakes.set(name, (lake = { tile, areaKm2, extent: [] }));
      lake.extent.push(tile);
      if (areaKm2 > lake.areaKm2) Object.assign(lake, { tile, areaKm2 });
    }
  }
  const addFeature = (
    id: string,
    level: 'lake' | 'site',
    name: string,
    englishName: string | undefined,
    tile: number,
    regionTiles?: readonly number[],
    lakeCountries?: LakeCountries,
  ) => {
    places.push({
      id,
      level,
      name,
      englishName,
      tile,
      iso: tiles.country?.[tile] ?? '',
      regionTiles,
      lakeCountries,
      point: center(tiles.q[tile], tiles.r[tile]),
      population: 0,
    });
  };
  for (const [name, { tile, extent }] of lakes) {
    const countries = new Set(extent.flatMap((index) => tiles.country?.[index] ?? []));
    const foreign = [...countries].filter((iso) => !fullCountries.has(iso)).sort();
    const lakeCountries = foreign.length
      ? { foreign, partly: [...countries].some((iso) => fullCountries.has(iso)) }
      : undefined;
    addFeature(`lake:${name}`, 'lake', name, LAKE_EXONYMS.get(name), tile, extent, lakeCountries);
  }
  const unescoSites = new Set<string>();
  for (const feature of release.wonders ?? []) {
    const site = feature.sites[0];
    if (site) {
      addFeature(`site:${feature.id}`, 'site', feature.name.de, feature.name.en, site.tile, [
        ...new Set(feature.sites.map(({ tile }) => tile)),
      ]);
      if (feature.kind === 'unesco') for (const { id } of feature.sites) unescoSites.add(id);
    }
  }
  for (const entries of release.unesco?.values() ?? []) {
    for (const { id, name, tile } of entries) {
      if (!unescoSites.has(id))
        addFeature(`site:unesco-marker:${id}`, 'site', name.de, name.en, tile);
    }
  }
  // Region winners of the full-coverage countries first, then by population (same rule as atlas render).
  const rank = (id: string) => placeSummary!.populationRank[adminRow!.get(id)!]!;
  const labels: MunicipalityLabel[] = rankLabels(
    candidates,
    placeSummary ? (a, b) => rank(a.id) - rank(b.id) : undefined,
  ).map(
    ({
      candidate: { region: _region, district: _district, ...label },
      tier,
      overview,
      regionWinner,
      districtWinner,
    }) => ({
      ...label,
      tier,
      overview,
      regionWinner,
      districtWinner,
    }),
  );
  return { places, municipality, labels, unitsById: byId };
}

export function municipalityContext(unit: AdminUnit, unitsById: ReadonlyMap<string, AdminUnit>) {
  const ancestors = [...adminAncestors(unit, unitsById)].map((id) => unitsById.get(id));
  return {
    state: ancestors.find((parent) => parent?.level === 'state'),
    district: ancestors.find((parent) => parent?.level === 'district'),
  };
}
