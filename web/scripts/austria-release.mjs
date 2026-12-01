import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { center, neighbour, tileKey } from '../src/app/core/grid/grid.ts';

export const AUSTRIA_RELEASE = 'austria-synthetic';

const mock = new URL('../../data/releases/mock-0.1/', import.meta.url);
const read = (path) => JSON.parse(readFileSync(new URL(path, mock), 'utf8'));
const lineCounts = {
  rivers: [4_300, 47_500, 2],
  'borders-country': [42, 7_100, 1],
  'borders-municipality': [10_800, 143_500, 1],
  'roads-major': [10_100, 108_200, 3],
  rail: [2_297, 21_424, 2],
};

export function austriaRelease({ lod = false } = {}) {
  let seed = 0x41544c41;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const q = [];
  const r = [];
  // A national staging extent, including the neighbouring-country buffer.
  for (let row = 0; row < 73 && q.length < 8_843; row++) {
    for (let col = 0; col < 122 && q.length < 8_843; col++) {
      r.push(585 + row);
      q.push(548 + col - Math.floor(row / 2));
    }
  }
  const points = q.map((col, tile) => center(col, r[tile]));
  const [west, south] = points[0];
  const east = west + 607_500;
  const north = points.at(-1)[1];
  const height = north - south;
  const bbox = [west - 2_500, south - 3_000, east + 2_500, north + 3_000];
  const full = points.map(([x, y]) => {
    const t = (x - west) / (east - west);
    const axis = south + height * (0.38 + 0.18 * t + 0.1 * Math.sin(6 * t));
    return Math.abs(y - axis) < height * (0.06 + 0.3 * t + 0.05 * Math.sin(4 * t));
  });
  const population = points.map((_, tile) =>
    full[tile] ? Math.round(50 + 5500 * random() ** 4) : null,
  );
  const units = Array.from({ length: 2_100 }, (_, row) => {
    const tile = Math.floor(((row + 0.5) * points.length) / 2_100);
    return {
      id: `AT:gem:synth:${row}`,
      iso: 'AT',
      level: 'municipality',
      code: String(row),
      name: `${['Alten', 'Ober', 'Unter', 'Neu', 'Klein', 'Hohen', 'Mitter'][row % 7]}${['dorf', 'berg', 'kirchen', 'bach', 'markt', 'tal'][row % 6]} ${row + 1}`,
      parents: [],
      centroid: points[tile],
      tile,
    };
  });
  const fragments = { tile: [], unit: [], areaShare: [], popWeight: [], pop: [] };
  points.forEach((_, tile) => {
    const size = tile < 19_000 - 2 * points.length ? 3 : 2;
    const row = Math.floor((tile / points.length) * units.length);
    for (let part = 0; part < size; part++) {
      fragments.tile.push(tile);
      fragments.unit.push(units[(row + part) % units.length].id);
      fragments.areaShare.push(part === 0 ? 0.7 : 0.3 / (size - 1));
      fragments.popWeight.push(population[tile] === null ? 0 : Number(part === 0));
      fragments.pop.push(population[tile] === null ? null : part === 0 ? population[tile] : 0);
    }
  });
  const index = new Set(q.map((col, tile) => tileKey(col, r[tile])));
  const edges = { tile: [], dir: [], road: [], rail: [], tunnel: [], bridge: [], count: [] };
  const candidates = points.flatMap((_, tile) =>
    ['E', 'NE', 'NW'].flatMap((dir) => {
      const next = neighbour(q[tile], r[tile], dir);
      return index.has(tileKey(next.q, next.r)) ? [{ tile, dir, order: random() }] : [];
    }),
  );
  for (const { tile, dir } of candidates.sort((a, b) => a.order - b.order).slice(0, 11_000)) {
    const rail = random() < 0.14;
    edges.tile.push(tile);
    edges.dir.push(dir);
    edges.road.push(rail && random() < 0.45 ? null : 'primary');
    edges.rail.push(rail);
    edges.tunnel.push(random() < 0.06);
    edges.bridge.push(random() < 0.12);
    edges.count.push(1);
  }
  const coverage = (codes) =>
    Object.fromEntries(codes.flatMap((code, tile) => (code ? [[tile, code]] : [])));
  const elevation = points.map(([x, y]) =>
    Math.round(
      200 + 2300 * (0.5 + 0.5 * Math.sin(x / 35_000)) * (0.5 + 0.5 * Math.sin(y / 26_000)),
    ),
  );
  const terrain = elevation.map((value) => (value < 400 ? 'plains' : 'hills'));
  const missing = population.map((value, tile) =>
    value !== null ? null : tile % 5 ? 'missing' : 'outside',
  );
  const metricIds = ['terrain.class', 'elev.mean', 'pop.total'];
  const metrics = read('metrics.json').filter(({ id }) => metricIds.includes(id));
  const files = {
    'credits.json': read('credits.json'),
    'metrics.json': metrics,
    'lenses.json': read('lenses.json').filter(
      ({ metric, perCapitaOf }) => metricIds.includes(metric) && !perCapitaOf,
    ),
    'tiles/index.json': {
      count: q.length,
      q,
      r,
      country: full.map((inside) => (inside ? 'AT' : 'DE')),
      role: full.map((inside) => (inside ? 'full' : 'fog')),
    },
    'tiles/terrain.class.json': {
      metric: 'terrain.class',
      values: terrain.map((code, tile) => (tile % 57 === 0 ? null : code)),
    },
    'tiles/elev.mean.json': { metric: 'elev.mean', values: elevation },
    'tiles/pop.total.json': { metric: 'pop.total', values: population, status: coverage(missing) },
    'admin/units.json': units,
    'tiles/fragments.json': fragments,
    'edges/crossings.json': edges,
  };

  for (const [layer, [count, totalPoints, classes]] of Object.entries(lineCounts)) {
    const features = [];
    let remaining = totalPoints - count * 2;
    for (let feature = 0; feature < count; feature++) {
      const average = remaining / (count - feature);
      const extra =
        feature === count - 1
          ? remaining
          : Math.min(remaining, Math.floor(average * (0.2 + 2.4 * random() ** 1.8)));
      remaining -= extra;
      const length = extra + 2;
      const importance = Math.min(classes, 1 + Math.floor(classes * random() ** 0.55));
      const boundary = layer === 'borders-country';
      const major = layer !== 'borders-municipality' && importance === 1;
      const t = random();
      let x = west + t * (east - west);
      let y = south + height * (0.4 + 0.18 * t + 0.1 * Math.sin(6 * t));
      y +=
        height * (boundary ? (feature % 2 ? -1 : 1) * (0.11 + 0.18 * t) : (random() - 0.5) * 0.65);
      let angle = major || boundary ? (random() < 0.5 ? Math.PI : 0) : random() * Math.PI * 2;
      const coords = [];
      for (let point = 0; point < length; point++) {
        // Gradual bends for valleys and transport, tighter corners for local boundaries.
        angle += (random() - 0.48) * (layer === 'borders-municipality' ? 1.45 : 0.65);
        const step = (150 + 650 * random()) * (boundary || major ? 2 : 1);
        x = Math.max(west, Math.min(east, x + Math.cos(angle) * step));
        y = Math.max(south, Math.min(north, y + Math.sin(angle) * step));
        coords.push([Math.round(x * 10) / 10, Math.round(y * 10) / 10]);
      }
      features.push({
        name: major && feature % 13 === 0 ? `${layer} ${feature}` : null,
        class: importance,
        coords,
      });
    }
    files[`lines/${layer}.json`] = { layer, features };
  }

  if (lod) {
    const levels = [
      { id: 'overview', minPxPerHex: 0, tolerance: 300, layers: {} },
      { id: 'regional', minPxPerHex: 24, tolerance: 100, layers: {} },
      { id: 'detail', minPxPerHex: 64, tolerance: 25, layers: {} },
    ];
    for (const layer of Object.keys(lineCounts)) {
      const canonical = `lines/${layer}.json`;
      levels[2].layers[layer] = canonical;
      for (const [i, level] of levels.slice(0, 2).entries()) {
        if (i === 0 && layer === 'borders-municipality') continue;
        const path = `lines-lod/${level.id}/${layer}.json`;
        const stride = i === 0 ? 6 : 3;
        const features = files[canonical].features
          .filter(
            (feature, index) => index % (i === 0 ? 6 : 2) === 0 && (i > 0 || feature.class === 1),
          )
          .map((feature) => ({
            ...feature,
            coords: feature.coords.filter(
              (_, point, coords) => point % stride === 0 || point === coords.length - 1,
            ),
          }));
        files[path] = { layer, features };
        level.layers[layer] = path;
      }
    }
    files['lines-lod.json'] = { levels };
  }
  const bodies = Object.fromEntries(
    Object.entries(files).map(([path, body]) => [path, JSON.stringify(body)]),
  );
  return {
    'manifest.json': JSON.stringify({
      ...read('manifest.json'),
      releaseId: AUSTRIA_RELEASE,
      bbox,
      title: { en: 'Austria · synthetic scale', de: 'Österreich · synthetischer Maßstab' },
      files: Object.fromEntries(
        Object.entries(bodies).map(([path, body]) => [
          path,
          `sha256:${createHash('sha256').update(body).digest('hex')}`,
        ]),
      ),
    }),
    ...bodies,
  };
}
