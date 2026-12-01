import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { center, HEX_AREA_KM2, neighbour, tileKey } from '../src/app/core/grid/grid.ts';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const javaSupport = fileURLToPath(new URL('DachReleaseSupport.java', import.meta.url));
const facts = 'dach-synthetic-2026.1';
export const DACH_RELEASE = `${facts}+rules-0.3.0`;
export const DACH_MAP_VIEW_RELEASE = `${DACH_RELEASE}.r2`;
export const DACH_SEED = 0x41544c41;
const austriaArea = 83_884;
// An EPSG:3035 envelope for the proxy, with room for the DACH outline and surrounding fog.
const bbox = [3_950_000, 2_575_000, 4_870_000, 3_505_000];

// Approximate outlines in normalized bbox coordinates. Signed distance ranks the hexes
// around each outline so that the selected full-coverage counts match the target areas.
const countries = [
  {
    iso: 'AT',
    area: austriaArea,
    municipalities: 2_100,
    districts: 94,
    states: 9,
    outline: [
      [0.32, 0.12],
      [0.42, 0.16],
      [0.49, 0.22],
      [0.59, 0.21],
      [0.69, 0.3],
      [0.92, 0.29],
      [0.96, 0.2],
      [0.86, 0.12],
      [0.71, 0.08],
      [0.59, 0.1],
      [0.43, 0.1],
    ],
  },
  {
    iso: 'CH',
    area: 41_290,
    municipalities: 2_100,
    districts: 26,
    states: 26,
    outline: [
      [0.08, 0.12],
      [0.14, 0.19],
      [0.23, 0.22],
      [0.32, 0.21],
      [0.43, 0.17],
      [0.41, 0.1],
      [0.31, 0.03],
      [0.18, 0.06],
    ],
  },
  {
    iso: 'DE',
    area: 356_826,
    municipalities: 10_800,
    districts: 280,
    states: 16,
    outline: [
      [0.13, 0.27],
      [0.12, 0.4],
      [0.07, 0.56],
      [0.15, 0.7],
      [0.33, 0.7],
      [0.36, 0.86],
      [0.42, 0.98],
      [0.52, 0.94],
      [0.58, 0.87],
      [0.67, 0.91],
      [0.78, 0.9],
      [0.84, 0.8],
      [0.8, 0.69],
      [0.86, 0.56],
      [0.81, 0.46],
      [0.71, 0.48],
      [0.67, 0.39],
      [0.72, 0.29],
      [0.57, 0.22],
      [0.4, 0.22],
      [0.28, 0.2],
    ],
  },
];

const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const write = (dir, path, data) => {
  const file = join(dir, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data) + '\n');
};
const columns = (keys, rows) =>
  Object.fromEntries(keys.map((key) => [key, rows.map((row) => row[key])]));
const byId = (a, b) => (a.id > b.id) - (a.id < b.id);
const range = (count) => Array.from({ length: count }, (_, i) => i);
const round = (value, scale) => Math.round(value * scale) / scale;

function seeded(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

function shuffle(values, random) {
  for (let i = values.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [values[i], values[j]] = [values[j], values[i]];
  }
  return values;
}

function java(...args) {
  const app = join(repo, 'atlas-cli/target/quarkus-app');
  if (!existsSync(join(app, 'quarkus-run.jar'))) {
    throw new Error('Build the Atlas CLI first with ./mvnw -B -DskipTests package.');
  }
  const classpath = ['app', 'lib/main', 'lib/boot']
    .flatMap((dir) =>
      readdirSync(join(app, dir))
        .filter((file) => file.endsWith('.jar'))
        .map((file) => join(app, dir, file)),
    )
    .join(delimiter);
  return execFileSync('java', ['-Xmx2g', '-cp', classpath, javaSupport, ...args], {
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
  });
}

function outlineDistance(x, y, outline) {
  let inside = false;
  let distance = Infinity;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const [ax, ay] = outline[j];
    const [bx, by] = outline[i];
    const dx = bx - ax;
    const dy = by - ay;
    if (ay > y !== by > y && x < ax + (dx * (y - ay)) / dy) inside = !inside;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
    distance = Math.min(distance, Math.hypot(x - ax - t * dx, y - ay - t * dy));
  }
  return inside ? -distance : distance;
}

function worldGrid() {
  const { q, r } = JSON.parse(java('grid', ...bbox.map(String)));
  const points = q.map((col, tile) => center(col, r[tile]));
  const country = points.map(() => null);
  const [west, south, east, north] = bbox;
  const locations = countries.map((spec) => {
    const tiles = points
      .flatMap(([x, y], tile) =>
        country[tile]
          ? []
          : [
              {
                tile,
                distance: outlineDistance(
                  (x - west) / (east - west),
                  (y - south) / (north - south),
                  spec.outline,
                ),
              },
            ],
      )
      .sort((a, b) => a.distance - b.distance || a.tile - b.tile)
      .slice(0, Math.round(spec.area / HEX_AREA_KM2))
      .map(({ tile }) => tile);
    for (const tile of tiles) country[tile] = spec.iso;
    // A sweep in bands keeps neighbouring municipalities and districts spatially local.
    tiles.sort(
      (a, b) => Math.floor(r[a] / 8) - Math.floor(r[b] / 8) || points[a][0] - points[b][0] || a - b,
    );
    return { ...spec, tiles };
  });
  const role = country.map((iso) => (iso ? 'full' : null));
  const lookup = new Map(q.map((col, i) => [tileKey(col, r[i]), i]));
  const adjacent = (tile, dir) => {
    const other = neighbour(q[tile], r[tile], dir);
    return lookup.get(tileKey(other.q, other.r));
  };
  return { q, r, country, role, points, locations, adjacent };
}

function metricColumns(from, metrics, country, random) {
  const { role } = from('tiles/index.json');
  const referenceFull = range(role.length).filter((tile) => role[tile] === 'full');
  const referenceFog = range(role.length).filter((tile) => role[tile] !== 'full');
  // Sample runs of up to eight source tiles for local continuity. Use the same
  // reference tile in every column to preserve correlations and precision.
  let offset = 0;
  const referenceTiles = country.map((iso, tile) => {
    const pool = iso ? referenceFull : referenceFog;
    if (tile % 8 === 0 || iso !== country[tile - 1]) {
      offset = Math.floor(random() * pool.length);
    }
    return pool[offset++ % pool.length];
  });
  const coverageMetrics = new Set(['pop.total', 'pop.density', 'gdp.total']);
  return Object.fromEntries(
    metrics.map(({ id }) => {
      const reference = from(`tiles/${id}.json`);
      const status = {};
      const values = referenceTiles.map((tile, index) => {
        const sourceStatus = reference.status?.[tile];
        if (!country[index] && coverageMetrics.has(id)) {
          status[index] = 'outside';
          return null;
        }
        if (sourceStatus) status[index] = sourceStatus;
        return reference.values[tile];
      });
      return [id, { metric: id, values, ...(Object.keys(status).length && { status }) }];
    }),
  );
}

function adminData(world, metrics, sourceUnits, random) {
  const units = [];
  const districts = [];
  const municipalities = [];
  const fragmentsByTile = new Map();
  const namePool = sourceUnits
    .filter(({ level }) => level === 'municipality')
    .map(({ name }) => name);
  const prefixes = ['Alt', 'Neu', 'Ober', 'Unter', 'Klein', 'Gross', 'Hinter', 'Vorder'];
  const addUnit = (iso, kind, level, index, tile, name, parents) => {
    const code = String(index + 1).padStart(5, '0');
    const unit = {
      id: `${iso}:${kind}:synth:${code}`,
      iso,
      level,
      code,
      name,
      parents,
      centroid: world.points[tile],
      tile,
    };
    units.push(unit);
    return unit;
  };
  for (const location of world.locations) {
    const { iso, tiles } = location;
    const districtCount = location.districts;
    const municipalityCount = location.municipalities;
    const anchor = (index, count) => tiles[Math.floor(((index + 0.5) * tiles.length) / count)];
    const national = addUnit(iso, 'country', 'country', 0, anchor(0, 1), iso, []);
    const states = range(location.states).map((i) =>
      addUnit(iso, 'state', 'state', i, anchor(i, location.states), `${iso} Region ${i + 1}`, [
        national.id,
      ]),
    );
    const parents = range(districtCount).map((i) => {
      const state = states[Math.floor((i * states.length) / districtCount)];
      const district = addUnit(
        iso,
        'bez',
        'district',
        i,
        anchor(i, districtCount),
        `${iso} District ${i + 1}`,
        [state.id, national.id],
      );
      districts.push(district);
      return district;
    });
    const local = range(municipalityCount).map((i) => {
      const district = parents[Math.floor((i * districtCount) / municipalityCount)];
      const place = namePool[Math.floor(random() * namePool.length)];
      const modifier = prefixes[Math.floor(random() * prefixes.length)];
      const municipality = addUnit(
        iso,
        'gem',
        'municipality',
        i,
        anchor(i, municipalityCount),
        `${modifier}-${place} ${i + 1}`,
        [district.id, ...district.parents],
      );
      municipalities.push(municipality);
      return municipality;
    });
    for (const [i, tile] of tiles.entries()) {
      const owner = Math.floor(((i + 0.5) * local.length) / tiles.length);
      const part = (offset) => local[Math.max(0, Math.min(local.length - 1, owner + offset))];
      const members = [...new Set([part(0), part(-1), part(1), part(2)])];
      const pop = Math.round(metrics['pop.total'].values[tile] * 10);
      const gdp = Math.round(metrics['gdp.total'].values[tile] * 100);
      let allocatedPop = 0;
      let allocatedGdp = 0;
      let allocatedArea = 0;
      let weightUnits = 0;
      const rows = members.map((unit, index) => {
        const last = index === members.length - 1;
        const weight =
          index === 0
            ? 0.58 + round(random() * 0.22, 10_000)
            : (1 - allocatedArea) / (members.length - index);
        const share = last ? round(1 - allocatedArea, 10_000) : round(weight, 10_000);
        const people = last ? pop - allocatedPop : Math.floor(pop * share);
        const product = last ? gdp - allocatedGdp : Math.floor(gdp * share);
        allocatedPop += people;
        allocatedGdp += product;
        allocatedArea += share;
        const nextWeight = pop ? Math.round((allocatedPop / pop) * 10_000) : 0;
        const popWeight = (nextWeight - weightUnits) / 10_000;
        weightUnits = nextWeight;
        return {
          tile,
          unit: unit.id,
          areaShare: share,
          popWeight,
          pop: people / 10,
          gdp: product / 100,
        };
      });
      fragmentsByTile.set(
        tile,
        rows.sort((a, b) => (a.unit > b.unit) - (a.unit < b.unit)),
      );
    }
  }
  const fragments = world.points.flatMap((_, tile) => fragmentsByTile.get(tile) ?? []);
  return {
    units: units.sort(byId),
    municipality: municipalities.sort(byId),
    district: districts.sort(byId),
    fragments,
  };
}

function explorer(writeRelease, from, admin, random) {
  const catalog = from('explorer/catalog.json');
  const municipal = new Map(admin.municipality.map(({ id, parents }) => [id, parents[0]]));
  const stats = new Map(
    [...admin.municipality, ...admin.district].map(({ id }) => [id, new Map()]),
  );
  for (const { tile, unit, areaShare, pop, gdp } of admin.fragments) {
    for (const id of [unit, municipal.get(unit)]) {
      const tiles = stats.get(id);
      const data = tiles.get(tile) ?? { pop: 0, gdp: 0, area: 0 };
      data.pop += pop;
      data.gdp += gdp;
      data.area += areaShare * HEX_AREA_KM2;
      tiles.set(tile, data);
    }
  }
  for (const level of catalog.levels) {
    const rows = admin[level.id];
    const originalCount = level.count;
    level.count = rows.length;
    const totals = rows.map(({ id }) => {
      const memberships = [...stats.get(id)];
      if (!memberships.length) throw new Error(`Missing fragments for ${id}`);
      const totals = { pop: 0, gdp: 0, area: 0, labelTile: memberships[0][0], largest: -1 };
      for (const [tile, data] of memberships) {
        totals.pop += data.pop;
        totals.gdp += data.gdp;
        totals.area += data.area;
        if (data.pop > totals.largest) {
          totals.largest = data.pop;
          totals.labelTile = tile;
        }
      }
      return { ...totals, tiles: memberships.map(([tile]) => tile) };
    });
    const path = `explorer/${level.id}`;
    writeRelease(`${path}/units.json`, {
      ...columns(['id', 'name', 'parents'], rows),
      ...columns(['tiles', 'labelTile'], totals),
    });
    const referenceRows = rows.map(() => Math.floor(random() * originalCount));
    const computed = {
      'pop.total': ({ pop }) => round(pop, 10),
      'gdp.total': ({ gdp }) => round(gdp, 100),
      'pop.density': ({ pop, area }) => round(pop / area, 10),
      'area.km2': ({ area }) => round(area, 100),
    };
    for (const { id } of catalog.columns.filter((column) => column.level === level.id)) {
      const reference = from(`${path}/${id}.json`);
      const status = {};
      const values = computed[id]
        ? totals.map(computed[id])
        : referenceRows.map((row, index) => {
            const value = reference.status?.[row];
            if (value) status[index] = value;
            return reference.values[row];
          });
      writeRelease(`${path}/${id}.json`, {
        column: id,
        level: level.id,
        values,
        ...(Object.keys(status).length && { status }),
      });
    }
  }
  writeRelease('explorer/catalog.json', catalog);
}

function edgeData(world, metrics, from, density, random) {
  const directions = ['E', 'NE', 'NW'];
  const candidates = world.points.flatMap((_, tile) =>
    directions.flatMap((dir) => {
      const other = world.adjacent(tile, dir);
      return other === undefined ? [] : [{ tile, dir, other }];
    }),
  );
  const canonical = (a, b) =>
    a.tile - b.tile || directions.indexOf(a.dir) - directions.indexOf(b.dir);
  const reference = from('edges/crossings.json');
  const crossings = shuffle(candidates, random)
    .slice(0, Math.round(reference.tile.length * density))
    .sort(canonical)
    .map((edge) => {
      const row = Math.floor(random() * reference.tile.length);
      return {
        ...edge,
        ...Object.fromEntries(
          ['road', 'rail', 'tunnel', 'bridge', 'count'].map((key) => [key, reference[key][row]]),
        ),
      };
    });
  const passable = metrics['terrain.passable'].values;
  const corridors = crossings.flatMap(({ road, rail, tile, dir, other }) => {
    const major = road && road !== 'tertiary';
    const passRoad = road === 'tertiary' && (passable[tile] === 'no' || passable[other] === 'no');
    if (!rail && !major && !passRoad) return [];
    return [
      {
        tile,
        dir,
        kind: rail ? (major || passRoad ? 'road+rail' : 'rail') : 'road',
        cost: rail || road === 'motorway' || road === 'trunk' ? 1 : major ? 2 : 3,
      },
    ];
  });
  return {
    crossings: columns(['tile', 'dir', 'road', 'rail', 'tunnel', 'bridge', 'count'], crossings),
    corridors: columns(['tile', 'dir', 'kind', 'cost'], corridors),
  };
}

function scaledLines(source, world, density, random) {
  const full = range(world.points.length).filter((tile) => world.country[tile]);
  const border = full.filter((tile) =>
    ['E', 'NE', 'NW', 'W', 'SW', 'SE'].some(
      (dir) => world.country[world.adjacent(tile, dir)] !== world.country[tile],
    ),
  );
  const fog = range(world.points.length).filter((tile) => !world.country[tile]);
  const count = Math.round(source.features.length * density);
  const refs = shuffle(range(source.features.length), random);
  const [west, south, east, north] = bbox;
  return {
    layer: source.layer,
    features: range(count).map((i) => {
      const template = source.features[refs[i % refs.length]];
      const pool =
        source.layer === 'borders-country'
          ? border
          : source.layer !== 'borders-municipality' && random() < 0.2
            ? fog
            : full;
      const [x, y] = world.points[pool[Math.floor(random() * pool.length)]];
      const [ox, oy] = template.coords[0];
      const [cos, sin] = [
        [1, 0],
        [0, 1],
        [-1, 0],
        [0, -1],
      ][Math.floor(random() * 4)];
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      const offsets = template.coords.map(([px, py]) => {
        const dx = (px - ox) * cos - (py - oy) * sin;
        const dy = (px - ox) * sin + (py - oy) * cos;
        minX = Math.min(minX, dx);
        maxX = Math.max(maxX, dx);
        minY = Math.min(minY, dy);
        maxY = Math.max(maxY, dy);
        return [dx, dy];
      });
      const tx = round(Math.max(west - minX, Math.min(x, east - maxX)), 10);
      const ty = round(Math.max(south - minY, Math.min(y, north - maxY)), 10);
      return {
        ...(template.name && { name: `${template.name} proxy ${i + 1}` }),
        class: template.class,
        coords: offsets.map(([dx, dy]) => [round(tx + dx, 10), round(ty + dy, 10)]),
      };
    }),
  };
}

function features(world, terrain, from, density, random) {
  const full = shuffle(
    range(world.points.length).filter(
      (tile) => world.country[tile] && terrain[tile] !== 'water' && terrain[tile] !== null,
    ),
    random,
  );
  const sourceLakes = from('tiles/lake-features.json');
  const lakes = range(Math.round(sourceLakes.length * density))
    .map((i) => ({
      tile: full[i],
      name: `Synthetic lake ${i + 1}`,
      areaKm2: sourceLakes[i % sourceLakes.length].areaKm2,
    }))
    .sort((a, b) => a.tile - b.tile);
  const unesco = range(Math.round(from('tiles/unesco-features.json').length * density)).map((i) => {
    const tile = full[lakes.length + i];
    const [x, y] = world.points[tile];
    return {
      tile,
      id: String(900_001 + i),
      qid: `Q${900_000_001 + i}`,
      name: { de: `Synthetisches Welterbe ${i + 1}`, en: `Synthetic heritage ${i + 1}` },
      x: round(x + 1_500 * (random() - 0.5), 1000),
      y: round(y + 1_500 * (random() - 0.5), 1000),
    };
  });
  return { lakes, unesco };
}

export function generateDach(template, dataDir = join(repo, 'data'), revision = 'baseline') {
  if (revision !== 'baseline' && revision !== 'r2') {
    throw new Error('Expected DACH revision baseline or r2.');
  }
  const mapView = revision === 'r2';
  const releaseId = mapView ? DACH_MAP_VIEW_RELEASE : DACH_RELEASE;
  const from = (path) => read(join(template, path));
  const sourceManifest = from('manifest.json');
  const metrics = from('metrics.json');
  const lenses = from('lenses.json');
  if (
    sourceManifest.facts !== 'at-2026.6' ||
    sourceManifest.ruleset !== 'rules-0.3.0' ||
    sourceManifest.formatVersion !== 1 ||
    lenses.length !== 26
  ) {
    throw new Error('Expected the at-2026.6 rules-0.3.0 release with its 26 lenses.');
  }
  const random = seeded(DACH_SEED);
  const density = countries.reduce((sum, { area }) => sum + area, 0) / austriaArea;
  const world = worldGrid();
  const values = metricColumns(from, metrics, world.country, random);
  const admin = adminData(world, values, from('admin/units.json'), random);
  const releases = join(dataDir, 'releases');
  mkdirSync(releases, { recursive: true });
  const scratch = mkdtempSync(join(releases, '.dach-'));
  const release = join(releases, releaseId);
  try {
    const output = (path, content) => write(scratch, path, content);
    output('metrics.json', metrics);
    output('lenses.json', lenses);
    output('credits.json', from('credits.json'));
    output('tiles/index.json', {
      count: world.q.length,
      q: world.q,
      r: world.r,
      country: world.country,
      role: world.role,
    });
    const full = range(world.q.length).filter((tile) => world.country[tile]);
    output('tiles/country-shares.json', {
      tile: full,
      iso: full.map((tile) => world.country[tile]),
      share: full.map(() => 1),
    });
    for (const [id, payload] of Object.entries(values)) output(`tiles/${id}.json`, payload);
    output('admin/units.json', admin.units);
    output(
      'tiles/fragments.json',
      columns(['tile', 'unit', 'areaShare', 'popWeight', 'pop', 'gdp'], admin.fragments),
    );
    explorer(output, from, admin, random);
    const { crossings, corridors } = edgeData(world, values, from, density, random);
    output('edges/crossings.json', crossings);
    output('edges/corridors.json', corridors);
    for (const path of Object.keys(sourceManifest.files)
      .filter((name) => /^lines\/[^/]+\.json$/.test(name))
      .sort()) {
      output(path, scaledLines(from(path), world, density, random));
    }
    const { lakes, unesco } = features(
      world,
      values['terrain.class'].values,
      from,
      density,
      random,
    );
    output(mapView ? 'features/lakes.json' : 'tiles/lake-features.json', lakes);
    output('tiles/unesco-features.json', unesco);
    output('manifest.json', {
      formatVersion: 1,
      releaseId,
      title: { en: 'DACH · synthetic benchmark', de: 'DACH · synthetischer Benchmark' },
      grid: sourceManifest.grid,
      facts,
      ruleset: sourceManifest.ruleset,
      audience: 'local',
      bbox,
      countries: countries.map(({ iso }) => ({ iso, role: 'full' })),
      defaultLens: sourceManifest.defaultLens,
      inputs: [],
      toolchain: {
        'synthetic.template': sourceManifest.releaseId,
        'synthetic.seed': String(DACH_SEED),
      },
      world: 'dach-synthetic',
    });
    java('complete', scratch, join(repo, 'sources.yaml'), revision);
    const manifest = read(join(scratch, 'manifest.json'));
    if (existsSync(release)) {
      if (
        readFileSync(join(scratch, 'manifest.json'), 'utf8') !==
          readFileSync(join(release, 'manifest.json'), 'utf8') ||
        Object.keys(manifest.files).some(
          (file) =>
            !existsSync(join(release, file)) ||
            !readFileSync(join(scratch, file)).equals(readFileSync(join(release, file))),
        )
      ) {
        throw new Error(
          `Generated bytes differ from the immutable synthetic release at ${release}.`,
        );
      }
    } else {
      renameSync(scratch, release);
    }
    const verifyRoot = join(dataDir, 'd8', 'verify-root');
    mkdirSync(verifyRoot, { recursive: true });
    copyFileSync(join(repo, 'sources.yaml'), join(verifyRoot, 'sources.yaml'));
    write(verifyRoot, 'worlds/facts-registry.json', {
      schemaVersion: 1,
      entries: [
        {
          factsId: facts,
          world: manifest.world,
          digest: manifest.factsDigest,
          status: 'active',
          note: 'Generated only for file-level strict verification of the local D8 benchmark.',
        },
      ],
    });
    return { release, verifyRoot, tiles: world.q.length, fullTiles: full.length };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({
    options: {
      template: { type: 'string' },
      revision: { type: 'string', default: 'baseline' },
      'data-dir': { type: 'string' },
    },
  });
  if (!values.template)
    throw new Error(
      'Usage: node web/scripts/dach-release.mjs --template <at-2026.6 rules release directory> ' +
        '[--revision baseline|r2] [--data-dir <directory>]',
    );
  const dataDir = values['data-dir'] && resolve(values['data-dir']);
  console.log(
    JSON.stringify(generateDach(resolve(values.template), dataDir, values.revision), null, 2),
  );
}
