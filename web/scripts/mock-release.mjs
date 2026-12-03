import { mockExplorer } from './mock-explorer.mjs';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  GRID_ID,
  HEX_AREA_KM2,
  HEX_AREA_M2,
  RADIUS,
  ROW_SPACING,
  WIDTH,
  center,
  hexAt,
  neighbour,
  tileKey,
  vertices,
} from '../src/app/core/grid/grid.ts';

const isPublic = process.argv.includes('--public');
const releaseId = isPublic ? 'mock-0.1-public' : 'mock-0.1';
const directory = fileURLToPath(new URL(`../../data/releases/${releaseId}/`, import.meta.url));
const checkLinked =
  process.argv.includes('--check-linked') &&
  (
    await lstat(dirname(directory)).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    })
  )?.isSymbolicLink();
const bbox = [4_271_000, 2_631_000, 4_352_000, 2_724_000];
const [west, south, east, north] = bbox;
const label = (de, en) => ({ de, en });
const sha256 = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const round = (n, digits = 0) => Number(n.toFixed(digits));
const gauss = (x, sigma) => Math.exp(-0.5 * (x / sigma) ** 2);

// Clip a convex polygon to an axis-aligned box. Coordinates are local to
// the hex centre so shoelace products stay small at EPSG:3035 magnitudes.
function share(polygon, [minX, minY, maxX, maxY], [x, y]) {
  let points = polygon;
  for (const [axis, limit, sign] of [
    [0, minX - x, 1],
    [0, maxX - x, -1],
    [1, minY - y, 1],
    [1, maxY - y, -1],
  ]) {
    const clipped = [];
    for (let index = 0; index < points.length; index++) {
      const a = points[index];
      const b = points[(index + 1) % points.length];
      const da = (a[axis] - limit) * sign;
      const db = (b[axis] - limit) * sign;
      if (da >= 0) clipped.push(a);
      if (da >= 0 !== db >= 0) {
        const t = da / (da - db);
        clipped.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
      }
    }
    points = clipped;
  }
  const twiceArea = points.reduce((sum, a, index) => {
    const b = points[(index + 1) % points.length];
    return sum + a[0] * b[1] - b[0] * a[1];
  }, 0);
  return Math.abs(twiceArea) / (2e6 * HEX_AREA_KM2);
}

// Fixed PRNG seed and row-major traversal make the input to every file reproducible.
let seed = 0x41544c41;
function noise() {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return (seed >>> 0) / 2 ** 32;
}

const categories = [
  ['water', 'Wasser', 'Water', '#6898b1'],
  ['glacier', 'Gletscher', 'Glacier', '#98cde9'],
  ['mountains', 'Berge', 'Mountains', '#78717b'],
  ['hills', 'Hügelland', 'Hills', '#b4a373'],
  ['valley', 'Tal', 'Valley', '#699275'],
  ['plains', 'Ebene', 'Plains', '#ddcb9b'],
  ['grassland', 'Grasland', 'Grassland', '#9db282'],
].map(([code, de, en, color]) => ({ code, label: label(de, en), color }));

const methodText = label(
  'Deterministisches Modell einer fiktiven Landschaft. Keinerlei Messwerte.',
  'Deterministic model of a fictional landscape. Contains no measured values.',
);
const metric = (id, de, en, unit, kind, scale) => ({
  id,
  label: label(de, en),
  unit,
  kind,
  comparability: 'EU',
  method: kind === 'categorical' ? 'rule' : 'modelled',
  methodText,
  referencePeriod: '2026-01-01',
  sources: ['synthetic'],
  scale,
});
const linear = (breaks) => ({ type: 'linear', breaks });
const elevation = linear([0, 500, 1000, 1500, 2000, 3000, 4000]);
const extraMetrics = [
  [
    'pop.under18',
    'Unter 18',
    'Under 18',
    'persons',
    'extensive',
    ({ population }) => round(population * 0.18),
  ],
  [
    'pop.over64',
    'Über 64',
    'Over 64',
    'persons',
    'extensive',
    ({ population }) => round(population * 0.21),
  ],
  [
    'pop.households',
    'Haushalte',
    'Households',
    'households',
    'extensive',
    ({ population }) => round(population / 2.3),
  ],
  [
    'gdp.total',
    'Bruttoinlandsprodukt',
    'Gross domestic product',
    'EUR',
    'extensive',
    ({ population, valley }) => round(population * (31500 + valley * 11000)),
  ],
  [
    'gdp.services',
    'Wertschöpfung im Dienstleistungssektor',
    'Services output',
    'EUR',
    'extensive',
    ({ population }) => population * 21000,
  ],
  [
    'gdp.industry',
    'Wertschöpfung der Industrie',
    'Industrial output',
    'EUR',
    'extensive',
    ({ population }) => population * 9500,
  ],
  [
    'elev.range',
    'Höhenspanne',
    'Elevation range',
    'm',
    'intensive',
    ({ relief }) => round(relief * 2),
  ],
  [
    'slope.mean',
    'Mittlere Hangneigung',
    'Mean slope',
    '°',
    'intensive',
    ({ relief }) => round(relief / 12, 1),
  ],
  [
    'slope.steepshare',
    'Steilhanganteil',
    'Steep slopes',
    '0–1',
    'intensive',
    ({ relief }) => round(Math.min(1, relief / 500), 3),
  ],
  [
    'lowland.share',
    'Tieflandanteil',
    'Lowland share',
    '0–1',
    'intensive',
    ({ valley }) => round(valley, 3),
  ],
  [
    'water.share',
    'Wasseranteil',
    'Water share',
    '0–1',
    'intensive',
    ({ terrain, valley }) => (terrain === 'water' ? 1 : round(valley * 0.02, 3)),
  ],
  [
    'glacier.share',
    'Gletscheranteil',
    'Glacier share',
    '0–1',
    'intensive',
    ({ terrain, ridge }) => (terrain === 'glacier' ? round(ridge, 3) : 0),
  ],
  [
    'forest.share',
    'Waldanteil',
    'Forest share',
    '0–1',
    'intensive',
    ({ terrain, ridge }) => (terrain === 'hills' ? round(ridge * 0.8, 3) : 0),
  ],
  ['terrain.relief', 'Relief', 'Relief', 'm', 'intensive', ({ relief }) => round(relief)],
  [
    'built.residential',
    'Wohnbaufläche',
    'Residential built-up area',
    'm²',
    'extensive',
    ({ builtShare }) => round(builtShare * HEX_AREA_M2 * 0.7),
  ],
];
const metrics = [
  metric('elev.mean', 'Mittlere Höhe', 'Mean elevation', 'm', 'intensive', elevation),
  metric('elev.min', 'Tiefster Punkt', 'Minimum elevation', 'm', 'intensive', elevation),
  metric('elev.max', 'Höchster Punkt', 'Maximum elevation', 'm', 'intensive', elevation),
  metric('terrain.class', 'Geländeklasse', 'Terrain class', '', 'categorical', {
    type: 'categorical',
    categories,
  }),
  metric('pop.total', 'Bevölkerung', 'Population', 'persons', 'extensive', {
    type: 'quantile',
    breaks: [0, 100, 400, 1500, 6000, 12000],
  }),
  metric(
    'pop.density',
    'Bevölkerungsdichte',
    'Population density',
    'persons/km²',
    'intensive',
    linear([0, 10, 40, 100, 300, 600]),
  ),
  metric(
    'built.share',
    'Bebauter Anteil',
    'Built-up share',
    '0–1',
    'intensive',
    linear([0, 0.03, 0.1, 0.25, 0.5, 1]),
  ),
  metric('built.area', 'Bebaute Fläche', 'Built-up area', 'm²', 'extensive', {
    type: 'quantile',
  }),
];
const extraCatalogue = extraMetrics.map(([id, de, en, unit, kind]) =>
  metric(id, de, en, unit, kind, { type: 'quantile' }),
);
const lenses = [
  ['terrain', 'Gelände', 'Terrain', 'terrain.class', 'categorical'],
  ['elevation', 'Höhe', 'Elevation', 'elev.mean', 'sequential'],
  ['population', 'Bevölkerung', 'Population', 'pop.total', 'sequential'],
  ['built', 'Bebauung', 'Built-up', 'built.share', 'sequential'],
  [
    'built-per-capita',
    'Bebauung pro Kopf',
    'Built-up per capita',
    'built.area',
    'sequential',
    'pop.total',
  ],
].map(([id, de, en, metric, palette, perCapitaOf]) => ({
  id,
  label: label(de, en),
  metric,
  palette,
  perCapitaOf,
}));

const countries = [
  { iso: 'AT', role: 'full' },
  { iso: 'LI', role: 'full' },
  { iso: 'CH', role: 'fog' },
  { iso: 'DE', role: 'fog' },
];
const countryRole = new Map(countries.map(({ iso, role }) => [iso, role]));
const borderX = 4_288_000;
const northBorder = 2_716_000;
const liWest = borderX - 3000;
const liSouth = 2_660_000;
const liNorth = 2_679_000;
const limit = 1e8;
const regions = [
  ['DE', [-limit, northBorder, limit, limit]],
  ['CH', [-limit, -limit, borderX, liSouth]],
  ['CH', [-limit, liNorth, borderX, northBorder]],
  ['CH', [-limit, liSouth, liWest, liNorth]],
  ['LI', [liWest, liSouth, borderX + 5000, liNorth]],
];
const adminBounds = [-limit, 2_663_000, 2_693_000, northBorder];
const adminNames = ['Tannengrund', 'Falkenried', 'Silberau'];
const adminCenters = [
  [4_316_000, 2_647_000],
  [4_310_000, 2_680_000],
  [4_305_000, 2_705_000],
];
const units = adminNames.map((name, index) => ({
  id: `AT:gem:mock:${index + 1}`,
  iso: 'AT',
  level: 'municipality',
  code: String(index + 1),
  name,
  parents: [`AT:bez:mock:${index === 0 ? 1 : 2}`],
  centroid: adminCenters[index],
  tile: -1,
}));
function adminShare(polygon, xy, minY, maxY) {
  const total = share(polygon, [borderX, minY, limit, maxY], xy);
  const inLiechtenstein = share(
    polygon,
    [borderX, Math.max(minY, liSouth), borderX + 5000, Math.min(maxY, liNorth)],
    xy,
  );
  return Math.max(0, total - inLiechtenstein);
}
const polygon = vertices(0, 0);
const index = { count: 0, q: [], r: [], country: [], role: [] };
const countryShares = { tile: [], iso: [], share: [] };
const fragments = { tile: [], unit: [], areaShare: [], popWeight: [] };
const columns = new Map(
  [...metrics, ...extraCatalogue].map(({ id }) => [id, { metric: id, values: [], status: {} }]),
);
const tileIndexes = new Map();

for (let r = Math.ceil((south - RADIUS) / ROW_SPACING); r <= (north + RADIUS) / ROW_SPACING; r++) {
  for (let q = Math.ceil(west / WIDTH - r / 2 - 0.5); q <= east / WIDTH - r / 2 + 0.5; q++) {
    const xy = center(q, r);
    if (share(polygon, bbox, xy) < 1e-10) continue;
    const tile = index.count++;
    index.q.push(q);
    index.r.push(r);
    tileIndexes.set(tileKey(q, r), tile);

    const localShares = new Map(countries.map(({ iso }) => [iso, 0]));
    for (const [iso, bounds] of regions) {
      localShares.set(iso, localShares.get(iso) + share(polygon, bounds, xy));
    }
    const municipalityShares = units.map((_, n) =>
      adminShare(polygon, xy, adminBounds[n], adminBounds[n + 1]),
    );
    const atShare = municipalityShares.reduce((sum, n) => sum + n, 0);
    localShares.set('AT', atShare);
    let country = null;
    let largest = 0;
    for (const [iso, n] of localShares) {
      if (n >= 1e-8) {
        countryShares.tile.push(tile);
        countryShares.iso.push(iso);
        countryShares.share.push(Math.floor(n * 1e8) / 1e8);
      }
      if (n > largest) {
        country = iso;
        largest = n;
      }
    }
    const role = countryRole.get(country) ?? null;
    index.country.push(country);
    index.role.push(role);

    const [x, y] = xy;
    const u = (x - west) / (east - west);
    const v = (y - south) / (north - south);
    const riverX = 0.27 + 0.045 * Math.sin(v * 7);
    const valley = gauss(u - riverX, 0.105);
    const ridge = gauss(u - 0.77 - 0.09 * Math.sin(v * 8), 0.22);
    const lake = ((u - 0.29) / 0.15) ** 2 + ((v - 0.83) / 0.09) ** 2 < 1;
    const mean = lake
      ? 395
      : round(420 + (1 - valley) * (620 + 2110 * ridge * (1.12 - v * 0.46)) + noise() * 200);
    const relief = lake ? 0 : 85 + 280 * (1 - valley) + 95 * noise();
    const terrain = lake
      ? 'water'
      : mean > 2690
        ? 'glacier'
        : mean > 1770
          ? 'mountains'
          : mean > 975
            ? 'hills'
            : valley > 0.86
              ? 'valley'
              : noise() > 0.44
                ? 'plains'
                : 'grassland';
    const hotspot =
      8300 * gauss(u - 0.31, 0.105) * gauss(v - 0.76, 0.095) +
      5400 * gauss(u - 0.37, 0.095) * gauss(v - 0.47, 0.11) +
      2400 * gauss(u - 0.48, 0.105) * gauss(v - 0.24, 0.09);
    const population =
      lake || terrain === 'glacier'
        ? 0
        : round(hotspot + (65 + noise() * 480) * (0.025 + valley ** 2));
    const status =
      role !== 'full' ? 'outside' : population > 0 && population < 12 ? 'suppressed' : null;
    const builtShare =
      population === 0
        ? 0
        : round(Math.min(0.65, population / 17000 + valley * noise() * 0.018), 4);
    const values = [
      mean,
      round(mean - relief),
      round(mean + relief),
      terrain,
      population,
      round(population / HEX_AREA_KM2, 2),
      builtShare,
      round(builtShare * HEX_AREA_M2),
    ];
    metrics.forEach(({ id }, n) => {
      const column = columns.get(id);
      const code = n >= 4 ? status : null;
      column.values.push(code ? null : values[n]);
      if (code) column.status[tile] = code;
    });
    for (const [id, , , , , valueFor] of extraMetrics) {
      const column = columns.get(id);
      const code = /^(pop|gdp|built)\./.test(id) ? status : null;
      column.values.push(
        code ? null : valueFor({ population, valley, relief, terrain, ridge, builtShare }),
      );
      if (code) column.status[tile] = code;
    }
    municipalityShares.forEach((n, unit) => {
      if (n < 1e-8) return;
      fragments.tile.push(tile);
      fragments.unit.push(units[unit].id);
      fragments.areaShare.push(round(n, 8));
      fragments.popWeight.push(population && !status ? round(n / atShare, 8) : 0);
    });
  }
}
for (const unit of units) {
  const { q, r } = hexAt(...unit.centroid);
  unit.tile = tileIndexes.get(tileKey(q, r));
}

const regionsForExplorer = [
  ['Südwald', 'AT:bez:mock:1', 'district', ['AT:state:mock:1'], units[0]],
  ['Nordtal', 'AT:bez:mock:2', 'district', ['AT:state:mock:1'], units[1]],
  ['Westmark', 'AT:state:mock:1', 'state', [], units[1]],
].map(([name, id, level, parents, { tile, centroid }], i) => ({
  name,
  id,
  level,
  parents,
  tile,
  centroid,
  code: String(i + 1),
  iso: 'AT',
}));
const districts = regionsForExplorer.filter(({ level }) => level === 'district');

const crossings = { tile: [], dir: [], road: [], rail: [], tunnel: [], bridge: [], count: [] };
for (let tile = 0; tile < index.count; tile += 11) {
  const mode = (tile / 11) % 3;
  const dir = ['E', 'NE', 'NW'][mode];
  const adjacent = neighbour(index.q[tile], index.r[tile], dir);
  if (!tileIndexes.has(tileKey(adjacent.q, adjacent.r))) continue;
  crossings.tile.push(tile);
  crossings.dir.push(dir);
  crossings.road.push(mode === 1 ? null : 'primary');
  crossings.rail.push(mode !== 0);
  crossings.tunnel.push(tile % 5 === 0);
  crossings.bridge.push(tile % 7 === 0);
  crossings.count.push(mode === 2 ? 2 : 1);
}

const files = {
  'tiles/index.json': index,
  'tiles/country-shares.json': countryShares,
  'tiles/fragments.json': fragments,
  'edges/corridors.json': { tile: [], dir: [], kind: [], cost: [] },
  'edges/crossings.json': crossings,
  'metrics.json': [...metrics, ...extraCatalogue],
  'lenses.json': lenses,
  'admin/units.json': [...units, ...regionsForExplorer],
  ...mockExplorer(
    units,
    districts,
    fragments,
    [...metrics, ...extraCatalogue],
    columns,
    HEX_AREA_KM2,
  ),
  'credits.json': [
    {
      source: 'synthetic',
      name: 'Atlas4X Synthetic Fixture',
      licence: 'CC0-1.0',
      attribution: 'Atlas4X · generated synthetic data',
      url: 'https://creativecommons.org/publicdomain/zero/1.0/',
    },
  ],
  'lines/rivers.json': {
    layer: 'rivers',
    features: [
      {
        name: 'Silberbach',
        class: 1,
        coords: Array.from({ length: 41 }, (_, n) => {
          const v = n / 40;
          return [
            round(west + (0.27 + 0.045 * Math.sin(v * 7)) * (east - west), 1),
            south + v * (north - south),
          ];
        }),
      },
    ],
  },
  'lines/borders-country.json': {
    layer: 'borders-country',
    features: [
      {
        name: null,
        class: 1,
        coords: [
          [borderX, south],
          [borderX, liSouth],
          [liWest, liSouth],
          [liWest, liNorth],
          [borderX, liNorth],
          [borderX, northBorder],
        ],
      },
      {
        name: null,
        class: 1,
        coords: [
          [borderX, liSouth],
          [borderX + 5000, liSouth],
          [borderX + 5000, liNorth],
          [borderX, liNorth],
        ],
      },
      {
        name: null,
        class: 1,
        coords: [
          [west, northBorder],
          [east, northBorder],
        ],
      },
    ],
  },
};
if (isPublic) {
  // The map geometry remains fictional. This credit exercises public source display.
  files['credits.json'].push({
    source: 'osm',
    name: 'OpenStreetMap',
    licence: 'ODbL-1.0',
    licenceUrl: 'https://opendatacommons.org/licenses/odbl/1-0/',
    attribution: '© OpenStreetMap contributors',
    url: 'https://www.openstreetmap.org/copyright',
    notices: ['Synthetic public fixture. No OpenStreetMap data is included.'],
    changes: 'Example change note: clipped, reprojected and aggregated by Atlas4X.',
  });
}
for (const [id, data] of columns) files[`tiles/${id}.json`] = data;
const serialize = (value) => JSON.stringify(value) + '\n';
const content = Object.entries(files)
  .sort(([a], [b]) => (a < b ? -1 : a === b ? 0 : 1))
  .map(([name, value]) => [name, serialize(value)]);
const manifest = {
  formatVersion: 1,
  releaseId,
  title: label('Vorarlberg–Liechtenstein (synthetisch)', 'Vorarlberg–Liechtenstein (synthetic)'),
  grid: {
    id: GRID_ID,
    crs: 'EPSG:3035',
    orientation: 'pointy',
    widthMeters: WIDTH,
    originX: 0,
    originY: 0,
  },
  facts: 'mock-0.1',
  ruleset: 'rules-0.1.0',
  audience: isPublic ? 'public' : 'local',
  ...(isPublic ? { databaseLicence: 'ODbL-1.0' } : {}),
  bbox,
  countries,
  defaultLens: 'terrain',
  files: Object.fromEntries(content.map(([name, bytes]) => [name, sha256(bytes)])),
  inputs: [],
  toolchain: { generator: 'atlas4x-mock-release-0.1' },
};
for (const [name, bytes] of [...content, ['manifest.json', serialize(manifest)]]) {
  const path = join(directory, name);
  if (checkLinked) {
    const installed = await readFile(path, 'utf8').catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (installed !== bytes)
      throw new Error(
        `Missing or stale mock file ${path}. Run make mock and npm --prefix web run mock-release -- --public in the data-owning checkout.`,
      );
    continue;
  }
  await mkdir(dirname(path), { recursive: true });
  const temporaryPath = `${path}.${process.pid}.tmp`;
  await writeFile(temporaryPath, bytes);
  await rename(temporaryPath, path);
}
console.log(
  `${checkLinked ? 'Verified' : 'Generated'} ${releaseId}: ${index.count} tiles, ${content.length + 1} JSON files, ${sha256(serialize(manifest))}`,
);
