import { webcrypto } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { lensStyle, tileFill } from '../../map/lens-style';
import { center } from '../grid/grid';
import type { ExplorerLevel } from './explorer-data';
import { decodeLineLayer, LINE_LAYERS } from './line-files';
import { perCapita } from './lens-data';
import { indexPlaces } from './places';
import { ReleaseLoader } from './release-loader';
import type { MetricData, Release } from './release';

type CaseExpectation =
  | {
      valid: true;
      explorer?: { level: ExplorerLevel; id: string; value: number; labelTile: number };
      /** Manifest files the web app must not fetch (additive files it does not know). */
      ignoredFiles?: string[];
      perCapita?: Pick<MetricData, 'values' | 'status'> & { lens: string };
      fills?: Record<string, Record<string, string>>;
      labelAnchors?: { name: string; tile: number }[];
    }
  | { valid: false; error: { code: 'version' | 'missing-file' | 'invalid'; path: string } };

const corpus = resolve(process.cwd(), '../fixtures/release-conformance');
const cases = readdirSync(corpus, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

afterEach(() => vi.unstubAllGlobals());

async function completeRelease(name: string, requested: string[]): Promise<Release> {
  const release = await new ReleaseLoader().load(name);
  // A bad metric may be invisible to startup and fail only when its column is requested.
  await Promise.all(release.metrics.map(({ id }) => release.metric(id)));
  expect(requested.some((path) => /^(explorer|lines|edges)\//.test(path))).toBe(false);
  if (release.placeSummary) {
    expect(requested).not.toContain('tiles/fragments.json');
    const summary = indexPlaces(release);
    const canonical = indexPlaces({
      ...release,
      placeSummary: undefined,
      fragments: await release.loadFragments?.(),
    });
    expect(summary.labels).toEqual(canonical.labels);
    expect([...summary.municipality].map(([tile, { unit }]) => [tile, unit.id])).toEqual(
      [...canonical.municipality].map(([tile, { unit }]) => [tile, unit.id]),
    );
  }
  await release.edges();
  for (const layer of LINE_LAYERS) {
    const path = release.lines.canonical[layer];
    if (path) decodeLineLayer(await release.lines.bytes(layer, path), layer, path);
  }
  if (release.explorer) {
    const catalog = await release.explorer.catalog();
    await Promise.all(catalog.levels.map(({ id }) => release.explorer!.level(id)));
  }
  return release;
}

describe('shared release conformance corpus', () => {
  it('contains cases', () => expect(cases.length).toBeGreaterThan(0));

  it.each(cases)('%s', async (name) => {
    const directory = resolve(corpus, name);
    const expected = JSON.parse(
      readFileSync(resolve(directory, 'expect.json'), 'utf8'),
    ) as CaseExpectation;
    expect(typeof expected.valid).toBe('boolean');
    const baseUrl = `/releases/${name}/`;
    const requested: string[] = [];
    vi.stubGlobal('crypto', webcrypto);
    vi.stubGlobal('fetch', async (url: string) => {
      if (url === '/releases/aliases.json') return new Response(null, { status: 404 });
      expect(url.startsWith(baseUrl)).toBe(true);
      const path = decodeURIComponent(url.slice(baseUrl.length));
      requested.push(path);
      try {
        return new Response(new Uint8Array(readFileSync(resolve(directory, path))));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        return new Response(null, { status: 404 });
      }
    });

    if (!expected.valid) {
      const { code, path } = expected.error;
      if (code === 'version') {
        await expect(completeRelease(name, requested)).rejects.toMatchObject({ code });
        expect(requested).toEqual([path]);
      } else if (code === 'missing-file') {
        await expect(completeRelease(name, requested)).rejects.toMatchObject({
          code: 'fetch',
          detail: `${path} (HTTP 404)`,
        });
      } else {
        await expect(completeRelease(name, requested)).rejects.toMatchObject({
          code,
          detail: expect.stringMatching(
            new RegExp(`^${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( |$)`),
          ),
        });
      }
      return;
    }

    const release = await completeRelease(name, requested);
    const transitive: string[] = [];
    if (release.manifest.files['relief-tiles.json']) {
      const relief = release.relief!;
      await relief.index();
      const shard = JSON.parse(readFileSync(resolve(directory, 'relief-tiles.json'), 'utf8'));
      for (const [file, size] of Object.entries(shard.sizes)) {
        expect(relief.has(file)).toBe(true);
        expect(relief.size(file)).toBe(size);
        expect((await relief.read(file)).byteLength).toBe(size);
        transitive.push(file);
      }
    }
    if (release.manifest.files['features/lake-overview.json'])
      expect(release.lakeShapes).toEqual(
        JSON.parse(readFileSync(resolve(directory, 'features/lake-shapes.json'), 'utf8')),
      );
    const ignored = new Set(expected.ignoredFiles ?? []);
    if (release.placeSummary) ignored.delete('view/places.json');
    for (const path of ignored) expect(requested).not.toContain(path);
    expect(requested.sort()).toEqual(
      [
        'manifest.json',
        ...transitive,
        ...Object.keys(release.manifest.files).filter((path) => !ignored.has(path)),
      ].sort(),
    );
    if (expected.explorer) {
      const { level, id, value, labelTile } = expected.explorer;
      const table = await release.explorer!.level(level);
      expect(table.units).toMatchObject([{ id, labelTile, tiles: [labelTile] }]);
      expect(table.columns).toMatchObject([{ id: 'pop.total', values: [value] }]);
    }
    if (expected.perCapita) {
      const lens = release.lenses.find(({ id }) => id === expected.perCapita!.lens)!;
      expect(lens.perCapitaOf).toBeTruthy();
      const ratios = perCapita(
        await release.metric(lens.metric),
        await release.metric(lens.perCapitaOf!),
      );
      expect(ratios.values).toEqual(expected.perCapita.values);
      expect(ratios.status).toEqual(expected.perCapita.status);
    }
    for (const [id, fills] of Object.entries(expected.fills ?? {})) {
      const lens = release.lenses.find((lens) => lens.id === id)!;
      const metric = release.metricsById.get(lens.metric)!;
      const column = await release.metric(metric.id);
      const data = lens.perCapitaOf
        ? perCapita(column, await release.metric(lens.perCapitaOf))
        : column;
      const style = lensStyle(metric, lens, data.values);
      for (const [tile, color] of Object.entries(fills)) {
        const index = Number(tile);
        expect(
          tileFill(style, data.values[index], data.status?.[tile], release.fogTiles[index]),
          `${id} tile ${tile}`,
        ).toBe(color);
      }
    }
    if (expected.labelAnchors) {
      const { labels } = indexPlaces(release);
      expect(labels.map(({ name, tile, point }) => ({ name, tile, point }))).toEqual(
        expected.labelAnchors.map(({ name, tile }) => ({
          name,
          tile,
          point: center(release.tiles.q[tile], release.tiles.r[tile]),
        })),
      );
    }
  });
});
