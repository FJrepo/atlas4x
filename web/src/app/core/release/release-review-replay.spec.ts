import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { decodeLineLayer, LINE_LAYERS } from './line-files';
import { ReleaseLoader } from './release-loader';

const releaseId = 'conformance-2026.1+facts';
const columns = 'tiles/sample.value.json';
const units = 'admin/units.json';
const fragments = 'tiles/fragments.json';
const tiles = 'tiles/index.json';
const shares = 'tiles/country-shares.json';
const crossings = 'edges/crossings.json';
const corridors = 'edges/corridors.json';
const rivers = 'lines/rivers.json';
const metric = 'metrics.json';
const lens = 'lenses.json';
const label = { de: 'Konformität', en: 'Conformance' };
const owner = 'AT:gem:2026:1';

function baseline() {
  return {
    [units]: [
      {
        id: owner,
        iso: 'AT',
        level: 'municipality',
        code: '1',
        name: 'Fixture',
        parents: [],
        centroid: [0, 0],
        tile: 0,
      },
    ],
    'credits.json': [],
    [corridors]: { tile: [0], dir: ['E'], kind: ['road'], cost: [1] },
    [crossings]: {
      tile: [0],
      dir: ['E'],
      road: ['trunk'],
      rail: [false],
      tunnel: [false],
      bridge: [false],
      count: [1],
    },
    [lens]: [{ id: 'absolute', label, metric: 'sample.value', palette: 'sequential' }],
    [rivers]: {
      layer: 'rivers',
      features: [
        {
          class: 1,
          coords: [
            [0, 0],
            [1, 1],
          ],
        },
      ],
    },
    [metric]: [
      {
        id: 'sample.value',
        label,
        unit: 'units',
        kind: 'extensive',
        comparability: 'EU',
        method: 'modelled',
        methodText: label,
        referencePeriod: '2026',
        sources: [],
        scale: { type: 'linear', breaks: [0, 1, 2] },
      },
    ],
    [shares]: { tile: [0], iso: ['AT'], share: [1] },
    [fragments]: { tile: [0], unit: [owner], areaShare: [1], popWeight: [1] },
    [tiles]: { count: 1, q: [0], r: [0], country: ['AT'], role: ['full'] },
    [columns]: { metric: 'sample.value', values: [1] },
  };
}

function manifest(files: Record<string, string>) {
  return {
    formatVersion: 1,
    releaseId,
    title: structuredClone(label),
    grid: {
      id: 'eu3035-hex5k-v1',
      crs: 'EPSG:3035',
      orientation: 'pointy',
      widthMeters: 5000,
      originX: 0,
      originY: 0,
    },
    facts: 'conformance-2026.1',
    ruleset: 'facts-only',
    audience: 'local',
    bbox: [-2500, -2900, 2500, 2900],
    countries: [{ iso: 'AT', role: 'full' }],
    defaultLens: 'absolute',
    files,
    inputs: [],
    toolchain: {},
    world: 'conformance',
  };
}

type Documents = Record<string, object>;
type Change = (documents: Documents) => void;
function edit(file: string, path: (string | number)[], value?: unknown): Change {
  return (docs) => {
    const parent = path
      .slice(0, -1)
      .reduce<object>((obj, key) => Reflect.get(obj, key), docs[file]);
    const key = path.at(-1)!;
    if (value === undefined) Reflect.deleteProperty(parent, key);
    else Reflect.set(parent, key, value);
  };
}
const m = 'manifest.json';
const noChange: Change = () => {};
const cases: [name: string, change: Change, webError?: RegExp, cliReason?: RegExp][] = [
  ['m00-baseline', noChange],
  [
    'm01-metric-underscore',
    (docs) => {
      edit(metric, [0, 'id'], 'sample_value')(docs);
      edit(lens, [0, 'metric'], 'sample_value')(docs);
      docs['tiles/sample_value.json'] = { metric: 'sample_value', values: [1] };
      delete docs[columns];
    },
    /metrics\.json/,
  ],
  ['m02-no-bbox', edit(m, ['bbox']), /manifest\.json/],
  ['m03-bbox-degenerate', edit(m, ['bbox'], [0, 0, 0, 0]), /manifest\.json/],
  ['m04-grid-width', edit(m, ['grid', 'widthMeters'], 1000), /eu3035-hex5k-v1/],
  ['m05-grid-orientation', edit(m, ['grid', 'orientation'], 'flat'), /eu3035-hex5k-v1/],
  ['m06-grid-origin', edit(m, ['grid', 'originX'], 2500), /eu3035-hex5k-v1/],
  ['m07-country-lower', edit(tiles, ['country', 0], 'at'), /tiles\/index/],
  ['m08-role-unknown', edit(tiles, ['role', 0], 'partial'), /tiles\/index/],
  ['m09-share-zero', edit(shares, ['share', 0], 0), /country-shares/],
  ['m10-share-over', edit(shares, ['share', 0], 1.5), /country-shares/],
  ['m11-corridor-kind', edit(corridors, ['kind', 0], 'ferry'), /corridors/],
  ['m12-corridor-cost-neg', edit(corridors, ['cost', 0], -1), /cost must be at least 1/, /cost -1/],
  ['m13-corridor-cost-frac', edit(corridors, ['cost', 0], 1.5)],
  ['m14-crossing-count-neg', edit(crossings, ['count', 0], -1), /crossings/],
  ['m15-crossing-road-unknown', edit(crossings, ['road', 0], 'footpath')],
  [
    'm16-units-tile-oor',
    edit(units, [0, 'tile'], 5),
    /tile is not a tile index/,
    /tile 5 is not a tile index/,
  ],
  ['m17-units-no-centroid', edit(units, [0, 'centroid'])],
  [
    'm18-fragments-tile-oor',
    edit(fragments, ['tile', 0], 7),
    /tile outside 0\.\.0/,
    /tile 7 \(row 0\) is not a tile index/,
  ],
  [
    'm19-fragments-short',
    edit(fragments, ['areaShare'], []),
    /areaShare must contain 1/,
    /areaShare has 0 entries, expected 1/,
  ],
  ['m20-value-string', edit(columns, ['values', 0], 'x'), /sample\.value\.json/],
  ['m21-status-on-value', edit(columns, ['status'], { 0: 'missing' })],
  ['m22-null-no-status', edit(columns, ['values', 0], null)],
  ['m23-credit-no-attribution', noChange], // The original baseline has no source credits.
  ['m24-q-float', edit(tiles, ['q', 0], 0.5), /tiles\/index/],
  ['m25-edge-noncanonical', edit(corridors, ['dir', 0], 'W'), /corridors/],
  [
    'm26-edge-dup',
    (docs) => {
      docs[corridors] = { tile: [0, 0], dir: ['E', 'E'], kind: ['road', 'road'], cost: [1, 1] };
    },
    /duplicate corridor/,
    /duplicate corridor/,
  ],
  ['m27-no-countries', edit(m, ['countries'])],
  [
    'm28-hash-nonstring',
    (docs) => {
      edit(
        m,
        ['files'],
        Object.fromEntries(
          Object.keys(docs)
            .filter((key) => key !== m)
            .map((key) => [key, 5]),
        ),
      )(docs);
    },
    /manifest\.json/,
  ],
  ['m29-title-no-en', edit(m, ['title', 'en'])],
  ['m30-no-methodtext', edit(metric, [0, 'methodText']), /metrics\.json/],
  ['m31-no-scale', edit(metric, [0, 'scale']), /metrics\.json/],
  ['m32-no-sources', edit(metric, [0, 'sources']), /metrics\.json/],
  ['m33-line-class-zero', edit(rivers, ['features', 0, 'class'], 0), /lines\/rivers/],
  [
    'm34-line-one-point',
    edit(rivers, ['features', 0, 'coords'], [[0, 0]]),
    /at least 2 \[x, y\] points/,
    /at least 2 \[x, y\] points/,
  ],
  [
    'm35-unit-level-unknown',
    edit(units, [0, 'level'], 'canton'),
    /unknown admin level/,
    /level 'canton' is not one of/,
  ],
  [
    'm36-unit-name-number',
    edit(units, [0, 'name'], 5),
    /name must be a non-empty string/,
    /name must be a non-empty string/,
  ],
  [
    'm50-unit-centroid-unknown',
    edit(units, [0, 'centroid'], 'unknown'),
    /centroid must be \[x, y\]/,
    /centroid must be \[x, y\]/,
  ],
  [
    'm51-unit-id-missing',
    edit(units, [0, 'id']),
    /id must be a non-empty string/,
    /id must be a non-empty string/,
  ],
  [
    'm37-fragment-unit-unknown',
    edit(fragments, ['unit', 0], 'AT:gem:2026:999'),
    /fragment units absent from admin\/units\.json/,
    /fragment units absent from admin\/units\.json/,
  ],
  ['m38-share-iso-number', edit(shares, ['iso', 0], 5), /country-shares/],
  ['m39-default-lens-missing', edit(m, ['defaultLens']), /lenses\.json/],
  [
    'm40-kind-missing',
    edit(metric, [0, 'kind']),
    /kind must be extensive/,
    /kind must be a non-empty string/,
  ],
  ['m41-unit-missing', edit(metric, [0, 'unit'])],
  ['m42-crossing-rail-null', edit(crossings, ['rail', 0], null), /crossings/],
  ['m43-country-3letter', edit(tiles, ['country', 0], 'AUT'), /tiles\/index/],
  [
    'm44-audience-odd',
    edit(m, ['audience'], 'secret'),
    /audience must be local or public/,
    /audience must be local or public/,
  ],
  ['m45-unit-parents-missing', edit(units, [0, 'parents'])],
  ['m46-fragment-areashare-over', edit(fragments, ['areaShare', 0], 3)],
  ['m47-q-over-int32', edit(tiles, ['q', 0], 2147483648), /tiles\/index/],
  ['m48-count-mismatch-metric', edit(columns, ['values'], [1, 1]), /sample\.value\.json/],
  ['m49-lens-label-missing', edit(lens, [0, 'label']), /lenses\.json/],
];

function writeCase(directory: string, files: Map<string, string>) {
  for (const [path, body] of files) {
    const destination = join(directory, releaseId, path);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, body);
  }
}

async function loadCase(files: Map<string, string>) {
  const urlPrefix = `/releases/${encodeURIComponent(releaseId)}/`;
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === '/releases/aliases.json') return new Response(null, { status: 404 });
    expect(url.startsWith(urlPrefix)).toBe(true);
    const body = files.get(decodeURIComponent(url.slice(urlPrefix.length)));
    return body === undefined ? new Response(null, { status: 404 }) : new Response(body);
  });
  const release = await new ReleaseLoader().load(releaseId);
  await Promise.all(release.metrics.map(({ id }) => release.metric(id)));
  await release.edges();
  await release.loadFragments?.();
  for (const layer of LINE_LAYERS) {
    const path = release.lines.canonical[layer];
    if (path) decodeLineLayer(await release.lines.bytes(layer, path), layer, path);
  }
}

afterEach(() => vi.unstubAllGlobals());

describe('release-review replay', () => {
  it.each(cases)(
    '%s',
    async (_name, change, webError, cliReason) => {
      const docs: Documents = baseline();
      docs[m] = manifest({});
      change(docs);
      const files = new Map(
        Object.entries(docs)
          .filter(([path]) => path !== m)
          .map(([path, value]) => [path, JSON.stringify(value)]),
      );
      const hashes = Object.fromEntries(
        [...files].map(([path, bytes]) => [
          path,
          `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
        ]),
      );
      files.set(
        m,
        JSON.stringify({ ...docs[m], files: { ...hashes, ...Reflect.get(docs[m], 'files') } }),
      );

      if (webError)
        await expect(loadCase(files)).rejects.toMatchObject({
          detail: expect.stringMatching(webError),
        });
      else await expect(loadCase(files)).resolves.toBeUndefined();

      if (process.env['ATLAS_REPLAY_CLI'] === '1') {
        const scratch = mkdtempSync(join(tmpdir(), 'atlas-release-replay-'));
        try {
          writeCase(scratch, files);
          const checked = spawnSync(
            resolve('../scripts/atlas.sh'),
            ['verify', '--no-db', '--release', join(scratch, releaseId)],
            { encoding: 'utf8', timeout: 15_000, killSignal: 'SIGKILL' },
          );
          if (checked.error) throw checked.error;
          const output = checked.stdout + checked.stderr;
          expect(output).toMatch(/^verify: \d+ checks,/m);
          expect(checked.status, output).toBe(webError ? 1 : 0);
          if (cliReason) expect(output).toMatch(cliReason);
        } finally {
          rmSync(scratch, { recursive: true, force: true });
        }
      }
    },
    20_000,
  );
});
