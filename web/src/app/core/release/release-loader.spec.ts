import { createHash, webcrypto } from 'node:crypto';
import { center, GRID_ID, WIDTH } from '../grid/grid';
import { LAKE_SHAPES_FILE, lakeContains, type LakeShape } from './lake-shapes';
import { decodeLineLayer } from './line-files';
import { ReleaseLoader } from './release-loader';
import type { Lens, Metric } from './release';

const label = { de: 'Test', en: 'Test' };
const metric: Metric = {
  id: 'pop.total',
  label,
  kind: 'extensive',
  unit: 'persons',
  method: 'modelled',
  methodText: label,
  comparability: 'EU',
  referencePeriod: '2026',
  sources: ['fixture'],
  scale: { type: 'quantile' },
};
const lens: Lens = { id: 'population', metric: metric.id, label, palette: 'sequential' };
const optionalPaths = [
  'tiles/country-shares.json',
  'tiles/fragments.json',
  'admin/units.json',
  'edges/crossings.json',
  'edges/corridors.json',
  'lines/rivers.json',
];
const crossing = {
  tile: [0],
  dir: ['NE'],
  road: [null],
  rail: [true],
  tunnel: [true],
  bridge: [false],
  count: [2],
};
const corridor = { tile: [0], dir: ['NW'], kind: ['road+rail'], cost: [1] };

function releaseFixture(releaseId = 'fixture', aliases?: Record<string, string>) {
  const files = new Map<string, string>([
    [
      'tiles/index.json',
      JSON.stringify({ count: 1, q: [0], r: [0], country: ['AT'], role: ['full'] }),
    ],
    ['metrics.json', JSON.stringify([metric])],
    ['lenses.json', JSON.stringify([lens])],
    ['credits.json', JSON.stringify([{ source: 'fixture' }])],
    ['tiles/pop.total.json', JSON.stringify({ metric: metric.id, values: [1] })],
  ]);
  const hash = (body: string) => `sha256:${createHash('sha256').update(body).digest('hex')}`;
  const manifest = {
    formatVersion: 1,
    releaseId,
    audience: 'local',
    title: label,
    grid: {
      id: GRID_ID,
      crs: 'EPSG:3035',
      orientation: 'pointy',
      widthMeters: WIDTH,
      originX: 0,
      originY: 0,
    },
    bbox: [0, 0, 1, 1],
    defaultLens: lens.id,
    files: Object.fromEntries([...files].map(([path, body]) => [path, hash(body)])),
  };
  const requested: string[] = [];
  const put = (path: string, data: unknown) => {
    const body = JSON.stringify(data);
    files.set(path, body);
    manifest.files[path] = hash(body);
  };
  vi.stubGlobal('crypto', webcrypto);
  const fetch = vi.fn(async (url: string) => {
    if (url === '/releases/aliases.json') {
      return aliases ? Response.json(aliases) : new Response(null, { status: 404 });
    }
    const path = url.replace(`/releases/${encodeURIComponent(releaseId)}/`, '');
    requested.push(path);
    const body = path === 'manifest.json' ? JSON.stringify(manifest) : files.get(path);
    return body === undefined ? new Response(null, { status: 404 }) : new Response(body);
  });
  vi.stubGlobal('fetch', fetch);
  return {
    files,
    manifest,
    requested,
    hash,
    put,
    fetch,
    load: (value = releaseId) => new ReleaseLoader().load(value),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('public edition integrity', () => {
  function publicFixture(id?: string, aliases?: Record<string, string>) {
    const fixture = releaseFixture(id, aliases);
    fixture.manifest.audience = 'public';
    const summary = {
      releaseId: fixture.manifest.releaseId,
      features: { wonders: false, unesco: false },
      digest: fixture.hash(JSON.stringify(fixture.manifest)).slice('sha256:'.length),
      fogExceptions: [],
      sources: ['fixture'],
    };
    return {
      ...fixture,
      summary,
      load: () => new ReleaseLoader(undefined, false, true).load(fixture.manifest.releaseId),
    };
  }

  it('accepts verified files and rejects changed required and lazy files', async () => {
    const { files, load } = publicFixture();
    const release = await load();
    expect(release.credits).toEqual([{ source: 'fixture' }]);
    files.set('tiles/pop.total.json', JSON.stringify({ metric: metric.id, values: [9] }));
    await expect(release.metric(metric.id)).rejects.toMatchObject({
      code: 'invalid',
      detail: 'SHA-256 mismatch for release file tiles/pop.total.json',
    });

    files.set('credits.json', JSON.stringify([{ source: 'fixture', name: 'Altered' }]));
    await expect(load()).rejects.toMatchObject({
      code: 'invalid',
      detail: 'SHA-256 mismatch for release file credits.json',
    });
  });

  it('defers credits and features for the pinned manifest on the overview', async () => {
    const { summary, manifest } = publicFixture();
    const matched = await new ReleaseLoader(summary, false, true).load(manifest.releaseId);
    expect(matched.credits).toEqual([]);
    expect(await matched.loadCredits?.()).toEqual([{ source: 'fixture' }]);
    expect(matched.loadSupplement).toBeTypeOf('function');
    const detailed = await new ReleaseLoader(summary, false, true, false).load(manifest.releaseId);
    expect(detailed.credits).toEqual([{ source: 'fixture' }]);
    expect(detailed.loadCredits).toBeUndefined();
    expect(detailed.loadSupplement).toBeUndefined();
  });

  it.each([true, false])('rejects a changed pinned manifest (deferOverview=%s)', async (defer) => {
    const { summary, manifest, requested } = publicFixture();
    manifest.title = { de: 'Neuer Titel', en: 'New title' };
    await expect(
      new ReleaseLoader(summary, false, true, defer).load(manifest.releaseId),
    ).rejects.toMatchObject({
      code: 'invalid',
      detail: 'SHA-256 mismatch for release file manifest.json',
    });
    expect(requested).toEqual(['manifest.json']);
  });

  it('loads the new edition and its credits during alias rollover', async () => {
    const previous = publicFixture('at-2026.1+rules-0.1.0-public');
    const next = 'at-2026.2+rules-0.1.0-public';
    publicFixture(next, { 'at-public': next });
    const release = await new ReleaseLoader(previous.summary, false, true).load('at-public');
    expect(release.manifest.releaseId).toBe(next);
    expect(release.credits).toEqual([{ source: 'fixture' }]);
    expect(release.loadCredits).toBeUndefined();
    expect(release.loadSupplement).toBeUndefined();
  });

  it('reports a release error when SHA-256 is unavailable with a page summary', async () => {
    const { summary, manifest } = publicFixture();
    vi.stubGlobal('crypto', {});
    await expect(
      new ReleaseLoader(summary, false, true).load(manifest.releaseId),
    ).rejects.toMatchObject({
      code: 'invalid',
      detail: 'SHA-256 unavailable',
    });
  });
});

it('rejects invalid dates in structured reference periods', async () => {
  const { put, load } = releaseFixture();
  put('metrics.json', [
    {
      ...metric,
      referencePeriodByArea: [{ scope: 'full', iso: 'AT', date: '2026-02-30' }],
    },
  ]);
  await expect(load()).rejects.toMatchObject({ code: 'invalid', detail: 'metrics.json' });
});

it('loads required files and only the optional files listed in the manifest', async () => {
  const { files, manifest, requested, hash, put, load } = releaseFixture();
  for (const path of optionalPaths) files.set(path, '[]');

  const release = await load();
  expect(release.units).toEqual([]);
  expect(release.lines.canonical).toEqual({});
  expect(release.hasEdges).toBe(false);
  expect(release.lakes).toBeUndefined();
  expect(await release.edges()).toEqual({ crossings: null, corridors: [] });
  expect(requested.sort()).toEqual([
    'credits.json',
    'lenses.json',
    'manifest.json',
    'metrics.json',
    'tiles/index.json',
  ]);
  expect((await release.metric(metric.id)).values).toEqual([1]);

  for (const path of optionalPaths) manifest.files[path] = hash(files.get(path)!);
  put('tiles/country-shares.json', { tile: [], iso: [], share: [] });
  put('tiles/fragments.json', { tile: [], unit: [], areaShare: [], popWeight: [] });
  put('lines/rivers.json', { layer: 'rivers', features: [] });
  put('edges/crossings.json', crossing);
  put('edges/corridors.json', corridor);
  requested.length = 0;
  const withOptionals = await load();
  expect(withOptionals.fogTiles).toEqual([true]);
  expect(requested).not.toContain('lines/rivers.json');
  expect(requested).not.toContain('edges/crossings.json');
  expect(withOptionals.hasEdges).toBe(true);
  const riverPath = withOptionals.lines.canonical.rivers!;
  expect(
    decodeLineLayer(await withOptionals.lines.bytes('rivers', riverPath), 'rivers', riverPath),
  ).toEqual({ layer: 'rivers', features: [] });
  const edges = await withOptionals.edges();
  expect(edges.crossings).toEqual([
    { tile: 0, dir: 'NE', road: null, rail: true, tunnel: true, bridge: false, count: 2 },
  ]);
  expect(edges.corridors).toEqual([{ tile: 0, dir: 'NW', kind: 'road+rail', cost: 1 }]);
  expect(requested.sort()).toEqual(
    ['manifest.json', ...Object.keys(manifest.files)]
      .filter((path) => path !== 'tiles/pop.total.json')
      .sort(),
  );
});

it.each(['features/lakes.json', 'tiles/lake-features.json'])(
  'groups classified land lake features and rejects invalid rows at %s',
  async (path) => {
    const { files, put, load, requested } = releaseFixture();
    files.set(path, '[]');
    expect((await load()).lakes).toBeUndefined();
    expect(requested).not.toContain(path);
    put('metrics.json', [
      metric,
      {
        ...metric,
        id: 'terrain.class',
        kind: 'categorical',
        scale: {
          type: 'categorical',
          categories: [
            { code: 'valley', color: '#60a16d', label },
            { code: 'water', color: '#003385', label },
          ],
        },
      },
    ]);
    const terrain = 'tiles/terrain.class.json';
    put(terrain, { metric: 'terrain.class', values: ['valley'] });
    const lake = { tile: 0, name: 'Test Lake', areaKm2: 2.125 };
    const second = { tile: 0, name: 'Another Lake', areaKm2: 3 };
    put(path, [lake, second]);
    const release = await load();
    expect(release.lakes?.get(0)).toEqual([lake, second]);
    await release.metric('terrain.class');
    expect(requested.filter((item) => item === terrain)).toHaveLength(1);
    for (const code of ['water', null]) {
      put(terrain, { metric: 'terrain.class', values: [code] });
      await expect(load()).rejects.toMatchObject({ code: 'invalid', detail: path });
    }
    put(terrain, { metric: 'terrain.class', values: ['unknown'] });
    await expect(load()).rejects.toMatchObject({
      code: 'invalid',
      detail: expect.stringContaining(terrain),
    });
    put(terrain, { metric: 'terrain.class', values: ['valley'] });
    put(path, [lake, lake]);
    await expect(load()).rejects.toMatchObject({ code: 'invalid', detail: path });
  },
);

it('loads advertised lake shapes with islands and rejects invalid names, rings and water tiles', async () => {
  const { files, put, load, requested } = releaseFixture();
  files.set(LAKE_SHAPES_FILE, '[]');
  expect((await load()).lakeShapes).toBeUndefined();
  expect(requested).not.toContain(LAKE_SHAPES_FILE);
  put('metrics.json', [
    metric,
    {
      ...metric,
      id: 'terrain.class',
      kind: 'categorical',
      scale: {
        type: 'categorical',
        categories: [{ code: 'valley', color: '#60a16d', label }],
      },
    },
  ]);
  put('credits.json', [{ source: 'fixture' }, { source: 'osm', licence: 'ODbL 1.0' }]);
  put('tiles/terrain.class.json', { metric: 'terrain.class', values: ['valley'] });
  put('features/lakes.json', [{ tile: 0, name: 'Test Lake', areaKm2: 1 }]);
  const shell = [
    [0, 0],
    [1000, 0],
    [1000, 1000],
    [0, 1000],
    [0, 0],
  ] as const;
  const hole = [
    [400, 400],
    [600, 400],
    [500, 600],
    [400, 400],
  ] as const;
  const shape: LakeShape = {
    name: 'Test Lake',
    areaKm2: 1,
    label: [100, 100],
    waterTiles: [],
    overview: [[shell]],
    detail: [[shell, hole]],
  };
  put(LAKE_SHAPES_FILE, [shape]);
  const [lake] = (await load()).lakeShapes!;
  expect(lakeContains([100, 100], lake.detail[0])).toBe(true);
  expect(lakeContains([500, 500], lake.detail[0])).toBe(false);
  for (const invalid of [
    { ...shape, name: 'Wrong Lake' },
    { ...shape, waterTiles: [0] },
    { ...shape, detail: [[shell.slice(0, -1), hole]] },
    { ...shape, label: [500, 500] },
  ]) {
    put(LAKE_SHAPES_FILE, [invalid]);
    await expect(load()).rejects.toMatchObject({
      code: 'invalid',
      detail: expect.stringContaining(LAKE_SHAPES_FILE),
    });
  }
});

it('loads UNESCO points only when listed and validates unique ids and point-to-tile mapping', async () => {
  const { files, put, load, requested } = releaseFixture();
  const path = 'tiles/unesco-features.json';
  files.set(path, '[]');
  expect((await load()).unesco).toBeUndefined();
  expect(requested).not.toContain(path);
  const feature = { id: '1608ter-025', qid: 'Q2741490', tile: 0, name: label, x: 100, y: 100 };
  put(path, [feature]);
  expect((await load()).unesco?.get(0)).toEqual([feature]);
  put(path, [feature, { ...feature, id: '1608ter-026' }]);
  await expect(load()).rejects.toMatchObject({ code: 'invalid', detail: path });
  put(path, [{ ...feature, x: WIDTH }]);
  await expect(load()).rejects.toMatchObject({ code: 'invalid', detail: path });
});

it('requires credits even without a manifest entry', async () => {
  const { files, manifest, load } = releaseFixture();
  delete manifest.files['credits.json'];
  files.delete('credits.json');
  await expect(load()).rejects.toMatchObject({ code: 'fetch', detail: 'credits.json (HTTP 404)' });
});

it('loads metrics on demand, shares concurrent fetches and retries failed columns', async () => {
  const { files, manifest, requested, put, load } = releaseFixture();
  const path = 'tiles/pop.total.json';
  const other = { ...metric, id: 'gdp.total' };
  put('metrics.json', [metric, other]);
  put('tiles/gdp.total.json', { metric: other.id, values: [20] });
  delete manifest.files[path];
  files.delete(path);
  const release = await load();
  expect(requested).not.toContain(path);
  expect(requested).not.toContain('tiles/gdp.total.json');
  await expect(release.metric(metric.id)).rejects.toMatchObject({
    code: 'fetch',
    detail: `${path} (HTTP 404)`,
  });
  put(path, { metric: metric.id, values: [] });
  await expect(release.metric(metric.id)).rejects.toMatchObject({
    code: 'invalid',
    detail: `${path} (count = 1)`,
  });
  put(path, { metric: metric.id, values: [1] });
  const request = release.metric(metric.id);
  expect(release.metric(metric.id)).toBe(request);
  expect((await request).values).toEqual([1]);
  expect(release.metric(metric.id)).toBe(request);
  expect(requested.filter((item) => item === path)).toHaveLength(3);
  expect(requested).not.toContain('tiles/gdp.total.json');
  expect((await release.metric(other.id)).values).toEqual([20]);
});

it.each([
  ['edges/crossings.json', { ...crossing, count: [] }],
  ['edges/crossings.json', { ...crossing, dir: ['W'] }],
  ['edges/crossings.json', { ...crossing, tile: [1] }],
  ['edges/corridors.json', { ...corridor, cost: [] }],
  ['edges/corridors.json', { ...corridor, dir: ['SW'] }],
])('rejects invalid edge columns in %s (%j)', async (path, data) => {
  const { put, load } = releaseFixture();
  put(path, data);
  await expect((await load()).edges()).rejects.toMatchObject({ code: 'invalid', detail: path });
});

it('keeps a large sparse status map, admin catalogue and long line intact', async () => {
  const { put, load } = releaseFixture();
  const count = 6_000;
  const q = Array.from({ length: count }, (_, i) => i);
  const r = q.map(() => 0);
  put('tiles/index.json', {
    count,
    q,
    r,
    country: q.map(() => null),
    role: q.map(() => null),
  });
  const status = Object.fromEntries(q.filter((i) => i % 2 === 0).map((i) => [i, 'outside']));
  put('tiles/pop.total.json', { metric: metric.id, values: q.map(() => null), status });
  const coords = Array.from({ length: 10_001 }, (_, i) => [i, -i]);
  put('lines/rivers.json', { layer: 'rivers', features: [{ class: 1, coords }] });
  const units = Array.from({ length: 1_200 }, (_, i) => ({
    id: `AT:gem:fixture:${i}`,
    iso: 'AT',
    level: 'municipality',
    code: String(i),
    name: `Unit ${i}`,
    parents: [],
    centroid: center(q[i], r[i]),
    tile: i,
  }));
  put('admin/units.json', units);
  const release = await load();
  expect(release.units).toEqual(units);
  const path = release.lines.canonical.rivers!;
  const line = decodeLineLayer(await release.lines.bytes('rivers', path), 'rivers', path);
  expect(line.features[0].coords).toHaveLength(coords.length);
  expect((await release.metric(metric.id)).status).toEqual(status);
});

it.each([
  () => new Response(null, { status: 404 }),
  () => new Response('<!doctype html>'),
  () => Response.json([{ id: '../fixture', title: 'Bad ID' }]),
  () => Response.json([{ id: 'fixture', title: { en: 'Incomplete label' } }]),
])('treats an unavailable or invalid release index as empty', async (response) => {
  const fetch = vi.fn(response);
  vi.stubGlobal('fetch', fetch);
  await expect(new ReleaseLoader().list()).resolves.toEqual([]);
  expect(fetch).toHaveBeenCalledWith('/releases/index.json');
  expect(fetch).toHaveBeenCalledWith('/releases/aliases.json', { cache: 'no-cache' });
});

it('loads an alias target and lists aliases ahead of indexed releases', async () => {
  const id = 'fixture-2026.2+rules-0.2.0.r2';
  const { fetch } = releaseFixture(id, { fixture: id });
  const loader = new ReleaseLoader();
  expect((await loader.load('fixture')).manifest.releaseId).toBe(id);
  fetch.mockImplementationOnce(async () => Response.json([{ id, title: 'Fixture' }]));
  await expect(loader.list()).resolves.toEqual([
    { id: 'fixture', title: `fixture → ${id}`, target: id },
    { id, title: 'Fixture' },
  ]);
  expect(fetch.mock.calls.filter(([url]) => url === '/releases/aliases.json')).toHaveLength(1);
});

it.each(['default', 'explicit'] as const)(
  'resolves a %s alias after one interrupted read',
  async (mode) => {
    const id = 'at-2026.15+rules-0.4.0';
    const { fetch } = releaseFixture(id, { at: id });
    fetch.mockRejectedValueOnce(new TypeError('fetch interrupted'));
    const loader = new ReleaseLoader();
    const release =
      mode === 'default' ? (await loader.loadDefault()).release : await loader.load('at');
    expect(release.manifest.releaseId).toBe(id);
    expect(fetch.mock.calls.filter(([url]) => url === '/releases/aliases.json')).toHaveLength(2);
  },
);

it('opens the default alias directly without reading the archive index', async () => {
  const id = 'at-2026.11+rules-0.4.0';
  const { fetch } = releaseFixture(id, { at: id, 'at-public': `${id}-public` });
  const loader = new ReleaseLoader();
  await expect(loader.loadDefault()).resolves.toMatchObject({
    selection: 'at',
    release: { manifest: { releaseId: id } },
  });
  await expect(loader.defaultEditionId()).resolves.toBe(id);
  expect(fetch.mock.calls.map(([url]) => url)).not.toContain('/releases/index.json');
});

it('starts admin and terrain reads while the metric catalogue is in flight', async () => {
  const { fetch, put, requested, load } = releaseFixture();
  put('admin/units.json', []);
  put('tiles/terrain.class.json', { metric: 'terrain.class', values: ['water'] });
  put('metrics.json', [
    metric,
    {
      ...metric,
      id: 'terrain.class',
      kind: 'categorical',
      scale: { type: 'categorical', categories: [{ code: 'water', label, color: '#abc' }] },
    },
  ]);
  const read = fetch.getMockImplementation()!;
  let releaseCatalogue!: () => void;
  const catalogue = new Promise<void>((resolve) => (releaseCatalogue = resolve));
  fetch.mockImplementation(async (url) => {
    if (url.endsWith('/metrics.json')) await catalogue;
    return read(url);
  });
  const pending = load();
  try {
    await vi.waitFor(() => {
      expect(requested).toContain('admin/units.json');
      expect(requested).toContain('tiles/terrain.class.json');
    });
  } finally {
    releaseCatalogue();
  }
  const release = await pending;
  expect((await release.metric('terrain.class')).values).toEqual(['water']);
  expect(requested.filter((path) => path === 'tiles/terrain.class.json')).toHaveLength(1);
});

it('selects the local Austria alias when both editions are installed', async () => {
  const local = 'at-2026.11+rules-0.4.0';
  const published = 'at-2026.12+rules-0.4.0-public';
  const { fetch } = releaseFixture(local, { at: local, 'at-public': published });
  const loader = new ReleaseLoader();
  await expect(loader.defaultEditionId()).resolves.toBe(local);
  await expect(loader.loadDefault()).resolves.toMatchObject({
    selection: 'at',
    release: { manifest: { releaseId: local } },
  });
  expect(
    fetch.mock.calls.map(([url]) => url).filter((url) => url.endsWith('/manifest.json')),
  ).toEqual([`/releases/${encodeURIComponent(local)}/manifest.json`]);
});

it('falls back to the fixture only if the Austria default is absent', async () => {
  releaseFixture('mock-0.1');
  const loader = new ReleaseLoader();
  await expect(loader.loadDefault()).resolves.toMatchObject({ selection: 'mock-0.1' });
  await expect(loader.defaultEditionId()).resolves.toBe('mock-0.1');

  releaseFixture('mock-0.1', { at: 'at-2026.11+rules-0.4.0' });
  await expect(new ReleaseLoader().loadDefault()).rejects.toMatchObject({ code: 'not-found' });
});

it.each([undefined, { at: 'at-2026.1+rules-0.2.0' }])(
  'falls back to a release id when the alias file or the entry is absent (%j)',
  async (aliases) => {
    const { load, fetch } = releaseFixture('fixture', aliases);
    expect((await load()).manifest.releaseId).toBe('fixture');
    expect(fetch).toHaveBeenCalledWith('/releases/aliases.json', { cache: 'no-cache' });
    expect(fetch).toHaveBeenCalledWith('/releases/fixture/manifest.json');
  },
);

it.each(optionalPaths.slice(0, 3))('rejects a missing manifest entry target %s', async (path) => {
  const { manifest, hash, load } = releaseFixture();
  manifest.files[path] = hash('[]');
  await expect(load()).rejects.toMatchObject({ code: 'fetch', detail: `${path} (HTTP 404)` });
});

it('ignores unknown inventory paths, including unknown layers and Explorer sidecars', async () => {
  const { manifest, requested, hash, put, load } = releaseFixture();
  const unknown = ['extra.gpkg', 'other.json', 'lines/unknown.json', 'explorer/future.json'];
  for (const path of unknown) manifest.files[path] = hash('[]');
  put('explorer/catalog.json', { levels: [], columns: [] });
  const release = await load();
  await release.explorer!.catalog();
  await release.lines.levels();
  await expect(release.lines.bytes('rivers', 'other.json')).rejects.toMatchObject({
    code: 'invalid',
  });
  for (const path of unknown) expect(requested).not.toContain(path);
});

it('loads only named, allowed LOD files when requested', async () => {
  const { put, requested, load } = releaseFixture();
  const overview = 'lines-lod/overview/rivers.json';
  put('lines-lod.json', {
    levels: [
      {
        id: 'overview',
        minPxPerHex: 0,
        tolerance: 300,
        layers: { rivers: overview, future: 'other.json' },
      },
      { id: 'detail', minPxPerHex: 64, tolerance: 25, layers: { rivers: 'lines/rivers.json' } },
    ],
  });
  put(overview, { layer: 'rivers', features: [] });
  put('lines/rivers.json', { layer: 'rivers', features: [] });
  put('other.json', {});
  const release = await load();
  expect(requested).not.toContain('lines-lod.json');
  const levels = await release.lines.levels();
  expect(levels.map(({ minPxPerHex }) => minPxPerHex)).toEqual([0, 64]);
  expect(requested).not.toContain(overview);
  await release.lines.bytes('rivers', levels[0].layers.rivers!);
  expect(requested).toContain(overview);
  expect(requested).not.toContain('lines/rivers.json');
  expect(requested).not.toContain('other.json');
});

function indexedLineFixture() {
  const fixture = releaseFixture();
  const { manifest, files, put } = fixture;
  const places = 'view/places.json';
  const chunk = 'view/lines/detail/rivers/-1_0.json';
  const fragments = { tile: [0], unit: ['AT:1'], areaShare: [1], popWeight: [1], pop: [100] };
  put('admin/units.json', [
    { id: 'AT:1', name: 'Test', level: 'municipality', iso: 'AT', tile: 0 },
  ]);
  put(places, {
    dominantMunicipality: [0],
    settlementTile: [0],
    settlementPopulation: [100],
    populationRank: [0],
  });
  put('tiles/fragments.json', fragments);
  put(chunk, { layer: 'rivers', features: [] });
  put('lines/rivers.json', { layer: 'rivers', features: [] });
  put('lines-lod.json', {
    levels: [
      { id: 'detail', minPxPerHex: 64, tolerance: 25, layers: { rivers: 'lines/rivers.json' } },
    ],
  });
  Object.assign(manifest, {
    countries: [{ iso: 'AT', role: 'full' }],
    sizes: Object.fromEntries([...files].map(([path, body]) => [path, Buffer.byteLength(body)])),
    extensions: {
      mapView: {
        grid: GRID_ID,
        places,
        lines: {
          scheme: 'offset-rect-v1',
          chunkSize: 32,
          bounds: [-1, 0, -1, 0],
          levels: { regional: {}, detail: { rivers: ['-1_0'] } },
        },
      },
    },
  });
  return { ...fixture, chunk, fragments };
}

it('loads places and a signed indexed chunk and shares the deferred fragments request', async () => {
  const { requested, load, chunk, fragments } = indexedLineFixture();
  const release = await load();
  expect(release.placeSummary?.dominantMunicipality).toEqual([0]);
  expect(requested).not.toContain('tiles/fragments.json');
  expect(requested).not.toContain(chunk);
  const first = release.loadFragments!();
  expect(release.loadFragments!()).toBe(first);
  expect(await first).toEqual(fragments);
  expect(requested.filter((path) => path === 'tiles/fragments.json')).toHaveLength(1);
  expect(release.lines.spatial?.index.detail.get('rivers')?.[0]?.path).toBe(chunk);
  expect(
    decodeLineLayer(await release.lines.bytes('rivers', chunk), 'rivers', chunk).features,
  ).toEqual([]);
  await expect(release.lines.bytes('rail', chunk)).rejects.toMatchObject({ code: 'invalid' });
});

it.each(['short', 'oversized'])('classifies a %s indexed chunk body as invalid', async (kind) => {
  const { files, chunk, load } = indexedLineFixture();
  const release = await load();
  const original = files.get(chunk)!;
  files.set(chunk, kind === 'short' ? original.slice(1) : original + ' ');

  await expect(release.lines.bytes('rivers', chunk)).rejects.toMatchObject({
    code: 'invalid',
    detail: chunk,
  });
});

it('keeps a failed indexed chunk body read retryable', async () => {
  const { fetch, chunk, load } = indexedLineFixture();
  const release = await load();
  fetch.mockResolvedValueOnce(
    new Response(
      new ReadableStream({
        start: (stream) => stream.error(new TypeError('connection dropped')),
      }),
    ),
  );

  await expect(release.lines.bytes('rivers', chunk)).rejects.toMatchObject({
    code: 'fetch',
    detail: chunk,
  });
  await expect(release.lines.bytes('rivers', chunk)).resolves.toBeDefined();
});

it('only warns about an indexed chunk hash mismatch when the byte count matches', async () => {
  const { manifest, chunk, load, hash } = indexedLineFixture();
  manifest.files[chunk] = hash('different content');
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const release = await load();

  await expect(release.lines.bytes('rivers', chunk)).resolves.toBeDefined();
  expect(warn).toHaveBeenCalledExactlyOnceWith(`SHA-256 mismatch for release file ${chunk}`);
});

it('exposes the relief extension lazily and reads the index and tiles only on request', async () => {
  const { manifest, files, requested, put, load } = releaseFixture();
  const index = { scheme: 'relief-rect-v1' };
  put('relief/index.json', index);
  put('relief/0/0_0.webp', 'tile');
  Object.assign(manifest, {
    sizes: Object.fromEntries([...files].map(([path, body]) => [path, Buffer.byteLength(body)])),
    extensions: { relief: { scheme: 'relief-rect-v1', index: 'relief/index.json' } },
  });
  const release = await load();
  expect(requested.filter((path) => path.startsWith('relief/'))).toEqual([]);
  const relief = release.relief!;
  expect(relief.has('relief/0/0_0.webp')).toBe(true);
  expect(relief.has('relief/0/9_9.webp')).toBe(false);
  expect(relief.size('relief/0/0_0.webp')).toBe(Buffer.byteLength(JSON.stringify('tile')));
  const first = relief.index();
  expect(relief.index()).toBe(first);
  expect(await first).toEqual(index);
  expect(new TextDecoder().decode(await relief.read('relief/0/0_0.webp'))).toBe(
    JSON.stringify('tile'),
  );
  expect(requested.filter((path) => path.startsWith('relief/'))).toEqual([
    'relief/index.json',
    'relief/0/0_0.webp',
  ]);

  // Unknown schemes and unlisted indexes are ignored.
  Object.assign(manifest, {
    extensions: { relief: { scheme: 'relief-rect-v9', index: 'relief/index.json' } },
  });
  expect((await load()).relief).toBeUndefined();
});

it('warns on a SHA-256 mismatch and still opens the release', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { files, load } = releaseFixture();
  files.set('credits.json', '[{ "source": "fixture" }]');
  expect((await load()).credits).toHaveLength(1);
  expect(warn).toHaveBeenCalledExactlyOnceWith('SHA-256 mismatch for release file credits.json');
});

it('checks that a per-capita lens names a known denominator', async () => {
  const { files, manifest, hash, load } = releaseFixture();
  const body = JSON.stringify([{ ...lens, perCapitaOf: 'unknown.metric' }]);
  files.set('lenses.json', body);
  manifest.files['lenses.json'] = hash(body);
  await expect(load()).rejects.toMatchObject({ code: 'invalid', detail: 'lenses.json' });
});

it('accepts tiles outside all known countries (country and role both null)', async () => {
  const fixture = releaseFixture();
  fixture.put('tiles/index.json', {
    count: 2,
    q: [0, 1],
    r: [0, 0],
    country: ['AT', null],
    role: ['full', null],
  });
  fixture.put('tiles/pop.total.json', {
    metric: metric.id,
    values: [1, null],
    status: { '1': 'outside' },
  });
  const release = await fixture.load();
  expect(release.tiles.role).toEqual(['full', null]);
  expect(release.tiles.country).toEqual(['AT', null]);
});

it('rejects a null role for a tile that has a country', async () => {
  const fixture = releaseFixture();
  fixture.put('tiles/index.json', { count: 1, q: [0], r: [0], country: ['AT'], role: [null] });
  await expect(fixture.load()).rejects.toThrow();
});

it('reads a yield trace only on request and validates it against the tile index', async () => {
  const fixture = releaseFixture();
  const pips = {
    ...metric,
    id: 'yield.gold',
    unit: 'pips',
    method: 'rule',
    scale: { type: 'linear', breaks: [0, 1, 2, 3, 4, 5] },
  };
  fixture.put('metrics.json', [metric, pips]);
  fixture.put('tiles/yield.gold.json', { metric: 'yield.gold', values: [2] });
  const trace = {
    metric: 'yield.gold',
    ruleId: 'rules-0.4.0/yield.gold',
    transform: 'IDENTITY',
    thresholds: [5, 25, 100, 500, 2000],
    inputs: [
      {
        metric: 'gdp.total',
        method: 'modelled',
        unit: 'MIO EUR',
        factFile: 'tiles/gdp.total.json',
        values: [31.2],
      },
    ],
    score: [31.2],
  };
  expect((await fixture.load()).yieldTrace).toBeUndefined();
  fixture.put('yields/gold.json', trace);
  fixture.requested.length = 0;
  const release = await fixture.load();
  const reads = () => fixture.requested.filter((path) => path === 'yields/gold.json').length;
  expect(reads()).toBe(0);
  expect((await release.yieldTrace!('yield.gold')).thresholds).toEqual(trace.thresholds);
  await release.yieldTrace!('yield.gold');
  expect(reads()).toBe(1);
  await expect(release.yieldTrace!('yield.food')).rejects.toMatchObject({ code: 'invalid' });

  fixture.put('yields/gold.json', { ...trace, score: [31.2, 1] });
  await expect((await fixture.load()).yieldTrace!('yield.gold')).rejects.toMatchObject({
    code: 'invalid',
    detail: 'yields/gold.json',
  });
  fixture.put('yields/gold.json', { ...trace, thresholds: [25, 5] });
  await expect((await fixture.load()).yieldTrace!('yield.gold')).rejects.toMatchObject({
    code: 'invalid',
  });
});

it('recovers the alias and fetches its manifest when speculative startup rejects', async () => {
  const id = 'at-2026.15+rules-0.4.0';
  const { load, requested } = releaseFixture(id, { at: id });
  const aliases = Promise.reject(new TypeError('interrupted'));
  vi.stubGlobal('atlasEditionRequests', {
    aliases,
    url: '/releases/' + encodeURIComponent(id) + '/manifest.json',
    manifest: aliases,
  });
  await expect(load('at')).resolves.toMatchObject({ manifest: { releaseId: id } });
  expect(requested.filter((path) => path === 'manifest.json')).toHaveLength(1);
});
