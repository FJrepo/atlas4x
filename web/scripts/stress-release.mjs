import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { center } from '../src/app/core/grid/grid.ts';

export const STRESS_RELEASE = 'stress';
const mock = new URL('../../data/releases/mock-0.1/', import.meta.url);
const read = (path) => JSON.parse(readFileSync(new URL(path, mock), 'utf8'));

// The same release backs the routed e2e test and the HTTP-served benchmark.
export function stressRelease() {
  const q = [];
  const r = [];
  for (let row = 0; row < 125; row++) {
    for (let column = 0; column < 200; column++) {
      q.push(column - Math.floor(row / 2));
      r.push(row);
    }
  }
  const count = q.length;
  const fogCount = 6_000;
  const status = Object.fromEntries(
    q.slice(0, fogCount).map((_, i) => [i, i % 2 === 0 ? 'outside' : 'missing']),
  );
  const coords = Array.from({ length: 10_001 }, (_, i) => [
    i * 95,
    40_000 + 30_000 * Math.sin(i / 1000),
  ]);
  const manifest = read('manifest.json');
  const files = {
    'credits.json': JSON.stringify(read('credits.json')),
    'metrics.json': JSON.stringify(
      read('metrics.json').filter(({ id }) => id === 'terrain.class' || id === 'elev.mean'),
    ),
    'lenses.json': JSON.stringify(
      read('lenses.json').filter(({ id }) => id === 'terrain' || id === 'elevation'),
    ),
    'tiles/index.json': JSON.stringify({
      count,
      q,
      r,
      country: q.map(() => 'AT'),
      role: q.map((_, i) => (i < fogCount ? 'fog' : 'full')),
    }),
    'tiles/terrain.class.json': JSON.stringify({
      metric: 'terrain.class',
      values: q.map((value, i) => (i < fogCount ? null : value % 2 ? 'plains' : 'hills')),
      status,
    }),
    'tiles/elev.mean.json': JSON.stringify({
      metric: 'elev.mean',
      values: q.map((value, i) => (i < fogCount ? null : 500 + 20 * (value + r[i]))),
      status,
    }),
    'admin/units.json': JSON.stringify(
      Array.from({ length: 1_200 }, (_, tile) => ({
        id: `AT:gem:fixture:${tile}`,
        iso: 'AT',
        level: 'municipality',
        code: String(tile),
        name: `Unit ${tile}`,
        parents: [],
        centroid: center(q[tile], r[tile]),
        tile,
      })),
    ),
    'lines/rivers.json': JSON.stringify({
      layer: 'rivers',
      features: [{ name: null, class: 1, coords }],
    }),
  };
  const hashes = Object.fromEntries(
    Object.entries(files).map(([path, body]) => [
      path,
      `sha256:${createHash('sha256').update(body).digest('hex')}`,
    ]),
  );
  return {
    'manifest.json': JSON.stringify({
      ...manifest,
      releaseId: STRESS_RELEASE,
      bbox: [-2500, -3000, 998000, center(0, 124)[1] + 3000],
      files: hashes,
    }),
    ...files,
  };
}
