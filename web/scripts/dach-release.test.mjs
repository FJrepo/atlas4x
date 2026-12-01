import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { hexAt } from '../src/app/core/grid/grid.ts';
import { DACH_MAP_VIEW_RELEASE, DACH_RELEASE, generateDach } from './dach-release.mjs';

const read = (root, path) => JSON.parse(readFileSync(join(root, path), 'utf8'));

test('DACH proxy reproduces the v1 inventory and the Austria-scale workload', () => {
  const template = process.env.ATLAS_DACH_TEMPLATE;
  assert.ok(template, 'Set ATLAS_DACH_TEMPLATE to the at-2026.6 rules release directory');
  const data = fileURLToPath(new URL('../../data/', import.meta.url));
  mkdirSync(data, { recursive: true });
  const tmp = mkdtempSync(join(data, '.dach-test-'));
  try {
    const { release, verifyRoot } = generateDach(resolve(template), join(tmp, 'first'));
    const repeat = generateDach(resolve(template), join(tmp, 'second')).release;
    const manifest = read(release, 'manifest.json');
    assert.equal(manifest.releaseId, DACH_RELEASE);
    assert.equal(manifest.extensions, undefined);
    assert.equal(manifest.files['features/lakes.json'], undefined);
    assert.deepEqual(read(repeat, 'manifest.json'), manifest);
    for (const [path, hash] of Object.entries(manifest.files)) {
      const contents = readFileSync(join(release, path));
      assert.deepEqual(readFileSync(join(repeat, path)), contents, path);
      assert.equal(`sha256:${createHash('sha256').update(contents).digest('hex')}`, hash, path);
      assert.equal(manifest.sizes[path], contents.byteLength, path);
    }
    assert.equal(
      read(verifyRoot, 'worlds/facts-registry.json').entries[0].digest,
      manifest.factsDigest,
    );

    const { count, q, r, role } = read(release, 'tiles/index.json');
    assert.equal(count, 40_068);
    assert.equal(role.filter((value) => value === 'full').length, 22_262);
    assert.equal(role.filter((value) => value === null).length, 17_806);
    assert.equal(new Set(q.map((col, i) => `${col}_${r[i]}`)).size, count);
    assert.equal(new Set(read(release, 'tiles/country-shares.json').iso).size, 3);

    const lenses = read(release, 'lenses.json');
    const metrics = read(release, 'metrics.json');
    assert.equal(lenses.length, 26);
    assert.deepEqual(lenses, read(template, 'lenses.json'));
    assert.deepEqual(metrics, read(template, 'metrics.json'));
    for (const { id, kind } of metrics) {
      const { values, status } = read(release, `tiles/${id}.json`);
      assert.equal(values.length, count, id);
      assert.ok(
        values.every(
          (value) =>
            value === null ||
            (kind === 'categorical' ? typeof value === 'string' : Number.isFinite(value)),
        ),
        id,
      );
      assert.ok(
        Object.keys(status ?? {}).every((row) => values[row] === null),
        id,
      );
    }

    const linePaths = Object.keys(manifest.files).filter((name) => name.startsWith('lines/'));
    assert.equal(linePaths.length, 5);
    for (const path of linePaths) {
      const { features } = read(release, path);
      const reference = read(template, path).features;
      const factor = 482_000 / 83_884;
      const points = (lines) => lines.reduce((sum, line) => sum + line.coords.length, 0);
      assert.equal(features.length, Math.round(reference.length * factor), path);
      assert.ok(Math.abs(points(features) / points(reference) / factor - 1) < 0.05, path);
    }
    const { levels } = read(release, 'lines-lod.json');
    assert.deepEqual(
      levels.map(({ minPxPerHex }) => minPxPerHex),
      [0, 24, 64],
    );
    assert.ok(
      levels.flatMap(({ layers }) => Object.values(layers)).every((path) => manifest.files[path]),
    );

    const units = read(release, 'admin/units.json');
    const ids = new Set(units.map(({ id }) => id));
    assert.equal(ids.size, units.length);
    assert.ok(units.every(({ parents }) => parents.every((parent) => ids.has(parent))));
    const explorer = read(release, 'explorer/catalog.json');
    assert.deepEqual(
      explorer.levels.map(({ id, count }) => [id, count]),
      [
        ['municipality', 15_000],
        ['district', 400],
      ],
    );
    for (const { id, count: rows } of explorer.levels) {
      const table = read(release, `explorer/${id}/units.json`);
      assert.equal(table.id.length, rows);
      assert.ok(table.id.every((id) => ids.has(id)));
      assert.ok(table.tiles.every((tiles, row) => tiles.includes(table.labelTile[row])));
      for (const column of explorer.columns.filter(({ level }) => level === id)) {
        const { values } = read(release, `explorer/${id}/${column.id}.json`);
        assert.equal(values.length, rows, column.id);
      }
    }

    const { tile, dir } = read(release, 'edges/crossings.json');
    const crossingIds = new Set(tile.map((value, row) => `${value}/${dir[row]}`));
    const corridors = read(release, 'edges/corridors.json');
    assert.ok(corridors.tile.length > 60_000);
    assert.ok(
      corridors.tile.every((value, row) => crossingIds.has(`${value}/${corridors.dir[row]}`)),
    );
    assert.equal(read(release, 'tiles/lake-features.json').length, 500);
    const unesco = read(release, 'tiles/unesco-features.json');
    assert.equal(unesco.length, 259);
    for (const { x, y, tile } of unesco) {
      assert.deepEqual(hexAt(x, y), { q: q[tile], r: r[tile] });
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('the r2 generator produces the cold-link sidecars and preserves an existing release', () => {
  const template = process.env.ATLAS_DACH_TEMPLATE;
  assert.ok(template, 'Set ATLAS_DACH_TEMPLATE to the at-2026.6 rules release directory');
  const data = fileURLToPath(new URL('../../data/', import.meta.url));
  const tmp = mkdtempSync(join(data, '.dach-r2-test-'));
  try {
    const { release } = generateDach(resolve(template), tmp, 'r2');
    const manifest = read(release, 'manifest.json');
    const { places, lines } = manifest.extensions.mapView;
    assert.equal(manifest.releaseId, DACH_MAP_VIEW_RELEASE);
    assert.equal(manifest.releaseRevision, 2);
    assert.equal(read(release, 'features/lakes.json').length, 500);
    assert.equal(manifest.files['tiles/lake-features.json'], undefined);
    assert.equal(read(release, places).dominantMunicipality.length, 40_068);
    for (const level of ['regional', 'detail']) {
      for (const cx of [26, 27]) {
        for (const cy of [20, 21]) {
          const key = `${cx}_${cy}`;
          const path = `view/lines/${level}/rivers/${key}.json`;
          assert.ok(lines.levels[level].rivers.includes(key), path);
          const bytes = readFileSync(join(release, path));
          assert.equal(
            manifest.files[path],
            `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
          );
          assert.equal(manifest.sizes[path], bytes.length);
        }
      }
    }
    const reference = join(data, 'releases', DACH_MAP_VIEW_RELEASE);
    if (existsSync(reference)) {
      for (const path of ['manifest.json', ...Object.keys(manifest.files)]) {
        assert.ok(
          readFileSync(join(release, path)).equals(readFileSync(join(reference, path))),
          path,
        );
      }
    }
    assert.equal(generateDach(resolve(template), tmp, 'r2').release, release);
    const modified = join(release, places);
    writeFileSync(modified, '{}\n');
    assert.throws(() => generateDach(resolve(template), tmp, 'r2'), /immutable synthetic release/);
    assert.equal(readFileSync(modified, 'utf8'), '{}\n');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
