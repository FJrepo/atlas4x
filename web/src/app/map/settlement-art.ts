import { center, neighbours, tileKey, type Point } from '../core/grid/grid';
import { decodeLineLayer, type LineLayerId } from '../core/release/line-files';
import { indexPlaces } from '../core/release/places';
import type {
  AdminUnit,
  Fragments,
  LineFeature,
  MetricValue,
  Release,
} from '../core/release/release';
import { retryFetch } from '../core/release/retry-fetch';
import { closePlaceAnchors } from './close-place-anchors';
import { settlementLevel } from './terrain-detail';

export interface SettlementSlots {
  /** A string replaces ordinary built-share art. Null keeps ordinary art and marks a landmark. */
  cells: ReadonlyMap<number, string | null>;
  cityLabels: ReadonlyMap<string, number>;
  siteLabels?: ReadonlyMap<string, number>;
}

const GRUENDERZEIT_CODES = new Set(['90001', '60101', '40101']);
const GRUENDERZEIT_REGIONS = new Set(['AT130', 'AT221', 'AT312']);
// Municipal codes for statutory cities in releases predating the status field.
const STATUTORY_CITY_CODES = new Set([
  '10101',
  '10201',
  '20101',
  '20201',
  '30101',
  '30201',
  '30301',
  '30401',
  '40101',
  '40201',
  '40301',
  '50101',
  '60101',
  '70101',
  '90001',
]);
const DENSE_BUILT_SHARE = 0.15;
const ALPINE_REGIONS = /^(AT21|AT32|AT33|AT34)|^AT22[236]$/;
const FARM_REGIONS = new Set(['AT121', 'AT311', 'AT313']);
const INDUSTRY_LAYERS = ['roads-major', 'rail', 'rivers'] as const;
const LENZING_SITE = '598_640';
// Known sites whose tile facts meet the hotspot floor but miss their family's cutoff.
const INDUSTRY_SITES = new Map([
  [LENZING_SITE, 'pulp-1'],
  ['610_642', 'factory-1'], // Steyr-Münichholz and Behamberg industrial area
]);
const metricNumber = (value: MetricValue | undefined) => (typeof value === 'number' ? value : null);

function hasProtectedCore({ iso, level, code, status }: AdminUnit): boolean {
  return (
    iso === 'AT' &&
    level === 'municipality' &&
    (code === '80207' || // Bregenz is the one state capital without a city statute.
      status === 'statutory-city' ||
      (status === undefined && STATUTORY_CITY_CODES.has(code)))
  );
}

function coordinateHash(q: number, r: number): number {
  return (Math.imul(q, 73_856_093) ^ Math.imul(r, 19_349_663)) >>> 0;
}

function mix(hash: number): number {
  const mixed = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b);
  return (mixed ^ (mixed >>> 16)) >>> 0;
}

function addShare(
  shares: Map<number, Map<string, number>>,
  tile: number,
  key: string,
  share: number,
) {
  const values = shares.get(tile) ?? new Map<string, number>();
  values.set(key, (values.get(key) ?? 0) + share);
  shares.set(tile, values);
}

function dominant(shares: Map<string, number> | undefined): string | undefined {
  let winner: string | undefined;
  let best = -Infinity;
  for (const [id, share] of shares ?? []) {
    if (share > best || (share === best && winner !== undefined && id < winner)) {
      winner = id;
      best = share;
    }
  }
  return winner;
}

function adminByTile(units: readonly AdminUnit[], fragments?: Fragments) {
  const byId = new Map(units.map((unit) => [unit.id, unit]));
  const regions = new Map<number, Map<string, number>>();
  const municipalities = new Map<number, Map<string, number>>();
  const regionalMunicipalities = new Map<number, Map<string, number>>();
  fragments?.tile.forEach((tile, index) => {
    const unit = byId.get(fragments.unit[index]);
    if (unit?.level !== 'municipality' || unit.iso !== 'AT') return;
    const share = fragments.areaShare[index];
    addShare(municipalities, tile, unit.id, share);
    for (const parent of unit.parents) {
      const region = byId.get(parent);
      if (region?.level !== 'nuts3') continue;
      addShare(regions, tile, region.code, share);
      addShare(regionalMunicipalities, tile, unit.code, share);
    }
  });
  return { regions, municipalities, regionalMunicipalities };
}

/** Exact finite segment distances, indexed in projected 10 km squares. */
function proximity(features: readonly LineFeature[], radius: number, signed = false) {
  interface Segment {
    x: number;
    y: number;
    dx: number;
    dy: number;
    length2: number;
    refs: string[];
  }
  const buckets = new Map<string, Segment[]>();
  const bucket = (v: number) => Math.floor(v / 10_000);
  const key = (x: number, y: number) => `${x}_${y}`;
  for (const { coords, name } of features) {
    const refs = signed
      ? [...(name ?? '').matchAll(/\b([AS])\s*0*(\d+)\b/g)].map(([, prefix, ref]) => prefix + ref)
      : [];
    for (let i = 1; i < coords.length; i++) {
      const [x, y] = coords[i - 1];
      const [ex, ey] = coords[i];
      const dx = ex - x;
      const dy = ey - y;
      const segment = { x, y, dx, dy, length2: dx * dx + dy * dy, refs };
      for (
        let bx = bucket(Math.min(x, ex) - radius);
        bx <= bucket(Math.max(x, ex) + radius);
        bx++
      ) {
        for (
          let by = bucket(Math.min(y, ey) - radius);
          by <= bucket(Math.max(y, ey) + radius);
          by++
        ) {
          const id = key(bx, by);
          const list = buckets.get(id);
          if (list) list.push(segment);
          else buckets.set(id, [segment]);
        }
      }
    }
  }
  return ([x, y]: Point) => {
    let nearest = Infinity;
    const refs = new Set<string>();
    for (const s of buckets.get(key(bucket(x), bucket(y))) ?? []) {
      const ox = x - s.x;
      const oy = y - s.y;
      const t = s.length2 ? Math.max(0, Math.min(1, (ox * s.dx + oy * s.dy) / s.length2)) : 0;
      const distance2 = (ox - t * s.dx) ** 2 + (oy - t * s.dy) ** 2;
      if (distance2 > radius ** 2) continue;
      nearest = Math.min(nearest, distance2);
      for (const ref of s.refs) refs.add(ref);
    }
    return { distance: Math.sqrt(nearest), refs: refs.size };
  };
}

interface IndustrySite {
  area: number;
  share: number;
  production: number;
  terrain: MetricValue;
  road: number;
  refs: number;
  rail: number;
  river: number;
  variant: number;
}

function industryArt({
  area,
  share,
  production,
  terrain,
  road,
  refs,
  rail,
  river,
  variant,
}: IndustrySite) {
  if (
    (area >= 1_250_000 && share >= 0.45 && rail <= 1800 && production >= 4 && road > 1200) ||
    (terrain === 'valley' && area >= 350_000 && share >= 0.25 && production >= 4 && rail <= 600)
  )
    return `steel-${variant}`;
  if (
    area >= 600_000 &&
    share >= 0.37 &&
    production >= 4 &&
    rail <= 1500 &&
    road <= 1200 &&
    river <= 650
  )
    return 'refinery-1';
  if (area >= 400_000 && (refs >= 2 || (road <= 1800 && refs && river > 900))) return 'logistics-2';
  if (river <= 900 && rail <= 2200 && share >= 0.3 && production >= 3) return 'pulp-1';
  if (area >= 500_000 || (share >= 0.4 && production >= 3)) return `factory-${variant}`;
  return undefined;
}

interface SettlementColumns {
  terrain: readonly MetricValue[];
  built: readonly MetricValue[];
  population?: readonly MetricValue[];
  density?: readonly MetricValue[];
  elevation?: readonly MetricValue[];
  industrialArea?: readonly MetricValue[];
  builtArea?: readonly MetricValue[];
  production?: readonly MetricValue[];
}

interface CoreCandidate {
  tile: number;
  code: string;
  population: number;
}

type IndustryLines = readonly [LineFeature[], LineFeature[], LineFeature[]];
type SettlementPlaces = Pick<ReturnType<typeof indexPlaces>, 'labels' | 'municipality'>;

export function settlementSlots(
  release: Pick<Release, 'tiles' | 'units' | 'wonders' | 'unesco'>,
  fragments: Fragments | undefined,
  columns: SettlementColumns,
  lines?: IndustryLines,
  places?: SettlementPlaces,
): SettlementSlots {
  const { tiles, units, wonders, unesco } = release;
  const { regions, municipalities, regionalMunicipalities } = adminByTile(units, fragments);
  const cells = new Map<number, string | null>();
  const cityLabels = new Map<string, number>();
  for (const { sites } of wonders ?? []) for (const { tile } of sites) cells.set(tile, null);
  for (const tile of unesco?.keys() ?? []) cells.set(tile, null);

  const regionalCoreUnits = units.filter(
    ({ level, iso, code, tile }) =>
      level === 'municipality' && iso === 'AT' && GRUENDERZEIT_CODES.has(code) && tile !== null,
  );
  const regionalAnchors = new Set(regionalCoreUnits.map(({ tile }) => tile));
  const cities = units.filter(hasProtectedCore);
  const land = (index: number) =>
    tiles.role[index] === 'full' && !['water', 'glacier'].includes(String(columns.terrain[index]));
  const cityIds = new Set(cities.map(({ id }) => id));
  const coreAnchors = new Set<number>();
  if (places) {
    const labels = places.labels.filter(({ id }) => cityIds.has(id));
    const owners = new Map([...places.municipality].map(([tile, { unit }]) => [tile, unit.id]));
    const closeLabels = closePlaceAnchors(labels, tiles, columns.built, owners, undefined, {
      cells,
      cityLabels,
    });
    for (const { tile } of [...labels, ...closeLabels]) coreAnchors.add(tile);
  }
  for (const { id, tile } of cities) {
    if (tile === null) continue;
    coreAnchors.add(tile);
    // Reserve the strongest same-owner roof cluster as a fallback for a core without city art.
    let best = tile;
    const level = (index: number) => (land(index) ? settlementLevel(columns.built[index]) : 0);
    for (const { q, r } of neighbours(tiles.q[tile], tiles.r[tile])) {
      const next = tiles.byKey.get(tileKey(q, r));
      if (
        next !== undefined &&
        dominant(municipalities.get(next)) === id &&
        level(next) > level(best)
      ) {
        best = next;
      }
    }
    if (level(best)) {
      coreAnchors.add(best);
      cityLabels.set(id, best);
    }
  }
  const residential = new Map<number, string>();
  const alternateCores: CoreCandidate[] = [];
  const roads =
    lines &&
    proximity(
      lines[0].filter(({ class: c }) => c === 1 || c === 2),
      2500,
      true,
    );
  const rails = lines && proximity(lines[1], 2200);
  const rivers = lines && proximity(lines[2], 900);

  for (let tile = 0; tile < tiles.count; tile++) {
    if (cells.has(tile) || tiles.role[tile] !== 'full' || tiles.country[tile] !== 'AT') continue;
    const terrain = columns.terrain[tile];
    if (!terrain || terrain === 'water' || terrain === 'glacier') continue;
    const built = metricNumber(columns.built[tile]);
    const population = metricNumber(columns.population?.[tile]);
    const elevation = metricNumber(columns.elevation?.[tile]);
    const region = dominant(regions.get(tile));
    const localCode = dominant(regionalMunicipalities.get(tile));
    const municipality = dominant(municipalities.get(tile));
    const core =
      built !== null && built >= DENSE_BUILT_SHARE && population !== null && population >= 15_000;
    const hash = coordinateHash(tiles.q[tile], tiles.r[tile]);
    const mixed = mix(hash);
    const variant = 1 + ((mixed >>> 2) % 2);
    const sampled = mixed % 4 !== 0;
    const area = metricNumber(columns.industrialArea?.[tile]) ?? 0;
    const total = metricNumber(columns.builtArea?.[tile]) ?? 0;
    const share = total > 0 ? area / total : 0;
    const production = metricNumber(columns.production?.[tile]) ?? 0;
    // A mixed-use hex can have a majority of non-residential buildings and dense housing.
    const residentialCore =
      core &&
      municipality !== undefined &&
      cityIds.has(municipality) &&
      total > 0 &&
      built * (1 - share) >= DENSE_BUILT_SHARE;
    if (
      !coreAnchors.has(tile) &&
      !residentialCore &&
      municipality &&
      area >= 250_000 &&
      share >= 0.2 &&
      production >= 2 &&
      roads &&
      rails &&
      rivers
    ) {
      const point = center(tiles.q[tile], tiles.r[tile]);
      const road = roads(point);
      const art =
        INDUSTRY_SITES.get(tileKey(tiles.q[tile], tiles.r[tile])) ??
        industryArt({
          area,
          share,
          production,
          terrain,
          road: road.distance,
          refs: road.refs,
          rail: rails(point).distance,
          river: rivers(point).distance,
          variant,
        });
      if (art) {
        cells.set(tile, art);
        continue;
      }
    }
    if (!region || built === null) continue;
    const density = metricNumber(columns.density?.[tile]);
    if (localCode && GRUENDERZEIT_CODES.has(localCode) && density !== null && built >= 0.03) {
      // Use both release columns. A large industrial footprint alone cannot imply dense housing.
      residential.set(
        tile,
        density >= 6000 && built >= 0.22
          ? `gruenderzeit-${variant}`
          : density >= 1500 && built >= 0.1
            ? 'housing-estate-1'
            : `settlement-1-${variant}`,
      );
    }
    if (
      core &&
      GRUENDERZEIT_REGIONS.has(region) &&
      localCode &&
      GRUENDERZEIT_CODES.has(localCode)
    ) {
      const art = `gruenderzeit-${variant}`;
      alternateCores.push({ tile, code: localCode, population });
      if (regionalAnchors.has(tile) || sampled) cells.set(tile, art);
    } else if (
      ALPINE_REGIONS.test(region) &&
      ['valley', 'mountains', 'grassland'].includes(String(terrain)) &&
      built >= 0.005 &&
      built < 0.03 &&
      elevation !== null &&
      elevation >= 1300 &&
      population !== null &&
      population <= 1800 &&
      hash % 4 === 0
    ) {
      cells.set(tile, 'alm-1');
    } else if (sampled && built >= 0.03 && built < 0.07) {
      if (FARM_REGIONS.has(region)) cells.set(tile, 'vierkanthof-1');
      else if (region.startsWith('AT32') || region.startsWith('AT33'))
        cells.set(tile, `einhof-${variant}`);
      else if (region.startsWith('AT11')) cells.set(tile, 'streckhof-1');
      else if (region === 'AT125') cells.set(tile, 'kellergasse-1');
    }
  }

  for (const unit of regionalCoreUnits) {
    const anchor = unit.tile!;
    if (cells.get(anchor)?.startsWith('gruenderzeit-')) {
      cityLabels.set(unit.id, anchor);
      continue;
    }
    if (cells.get(anchor) !== null) continue;
    // Keep one representative regional block near the landmark and attach the close label to it,
    // even when sampling skipped all alternates.
    const [x, y] = center(tiles.q[anchor], tiles.r[anchor]);
    const distance = ({ tile }: CoreCandidate) => {
      const [cx, cy] = center(tiles.q[tile], tiles.r[tile]);
      return Math.round((cx - x) ** 2 + (cy - y) ** 2);
    };
    const candidates = alternateCores.filter(({ code }) => code === unit.code);
    candidates.sort(
      (a, b) =>
        distance(a) - distance(b) ||
        b.population - a.population ||
        tiles.q[a.tile] - tiles.q[b.tile] ||
        tiles.r[a.tile] - tiles.r[b.tile],
    );
    const best = candidates[0];
    if (!best) continue;
    for (const { tile } of candidates) cells.delete(tile);
    // Use the regional variant the published anchor would have received.
    const variant = 1 + ((mix(coordinateHash(tiles.q[anchor], tiles.r[anchor])) >>> 2) % 2);
    coreAnchors.add(best.tile);
    cells.set(best.tile, `gruenderzeit-${variant}`);
    cityLabels.set(unit.id, best.tile);
  }
  for (const { id, tile } of cities) {
    if (tile === null || !land(tile) || dominant(municipalities.get(tile)) !== id) continue;
    // Reserved landmark slots still draw the ordinary settlement art.
    if (
      cells.get(tile)?.startsWith('gruenderzeit-') ||
      (cells.get(tile) == null && settlementLevel(columns.built[tile]) === 3)
    ) {
      cityLabels.set(id, tile);
    }
  }
  for (const [tile, art] of residential) {
    if (!coreAnchors.has(tile)) cells.set(tile, art);
  }
  const siteLabels = new Map<string, number>();
  const lenzing = units.find(
    ({ iso, level, code }) => iso === 'AT' && level === 'municipality' && code === '41713',
  );
  const pulpTile = tiles.byKey.get(LENZING_SITE);
  if (lenzing && pulpTile !== undefined && cells.get(pulpTile) === 'pulp-1') {
    siteLabels.set(lenzing.id, pulpTile);
  }
  return { cells, cityLabels, siteLabels };
}

async function canonicalLines(release: Release, layer: LineLayerId) {
  const path = release.lines.canonical[layer];
  return path
    ? decodeLineLayer(await retryFetch(() => release.lines.bytes(layer, path)), layer, path)
        .features
    : [];
}

/** Resolve identities from canonical release data once, independent of the visible line LOD. */
export async function loadSettlementSlots(release: Release, built: readonly MetricValue[]) {
  if (!release.manifest.countries.some(({ iso, role }) => iso === 'AT' && role === 'full'))
    return undefined;
  const metric = (id: string) =>
    release.metricsById.has(id)
      ? retryFetch(() => release.metric(id)).then(({ values }) => values)
      : undefined;
  // These columns only feed region-specific housing, alpine huts or industrial sites.
  const housing = release.units.some(
    (unit) =>
      unit.iso === 'AT' && unit.level === 'municipality' && GRUENDERZEIT_CODES.has(unit.code),
  );
  const alpine = release.units.some(
    (unit) => unit.level === 'nuts3' && ALPINE_REGIONS.test(unit.code),
  );
  const industry =
    ['built.nres.area', 'built.area', 'yield.production'].every((id) =>
      release.metricsById.has(id),
    ) && INDUSTRY_LAYERS.every((layer) => release.lines.canonical[layer]);
  const [
    terrain,
    population,
    density,
    elevation,
    industrialArea,
    builtArea,
    production,
    fragments,
  ] = await Promise.all([
    metric('terrain.class'),
    metric('pop.total'),
    housing ? metric('pop.density') : undefined,
    alpine ? metric('elev.mean') : undefined,
    industry ? metric('built.nres.area') : undefined,
    industry ? metric('built.area') : undefined,
    industry ? metric('yield.production') : undefined,
    release.loadFragments?.() ?? release.fragments,
  ]);
  if (!terrain) return undefined;
  const lines =
    industrialArea?.some((value) => (metricNumber(value) ?? 0) >= 250_000) &&
    builtArea &&
    production &&
    fragments &&
    (await Promise.all([
      canonicalLines(release, 'roads-major'),
      canonicalLines(release, 'rail'),
      canonicalLines(release, 'rivers'),
    ] as const));
  return settlementSlots(
    release,
    fragments,
    { terrain, built, population, density, elevation, industrialArea, builtArea, production },
    lines || undefined,
    lines ? indexPlaces({ ...release, fragments }) : undefined,
  );
}
