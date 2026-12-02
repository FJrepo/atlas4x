import { defaultReleaseAlias, fallbackReleaseId, publicMode } from '../../public-mode';
import { EXPLORER_CATALOG, explorerData } from './explorer-data';
import {
  MAX_RELIEF_INVENTORY_BYTES,
  RELIEF_INVENTORY,
  reliefTile,
  readReliefInventory,
} from './relief-inventory';
import {
  LAKE_OVERVIEW_FILE,
  unpackLakeOverview,
  LAKE_SHAPES_FILE,
  MAX_LAKE_SHAPES_BYTES,
  readLakeShapes,
} from './lake-shapes';
import { lineFiles } from './line-files';
import { indexedByteSize, readMapView, validatePlaceSummary, type PlaceSummary } from './map-view';
import { ReleaseError, requireValid } from './release-error';
import { isTransientStatus, retryFetch } from './retry-fetch';
import { VALUE_STATUSES } from './release';
import { fogTiles } from './tile-coverage';
import { WONDER_FILE } from './wonder-features';
import type { YieldTrace } from './yield-trace';
import type {
  AdminUnit,
  Corridor,
  Credit,
  Crossing,
  Fragments,
  LakeFeature,
  Lens,
  Manifest,
  Metric,
  MetricData,
  Release,
  ReleaseChoice,
} from './release';

import {
  readCorridors,
  readCrossings,
  readAdminUnits,
  readFragments,
  validateIndex,
  validateManifest,
  validReferencePeriods,
  checkReleaseHash,
  type EdgeColumns,
} from './release-validation';

export { ReleaseError } from './release-error';

const RELEASE_ID = /^[a-z\d][a-z\d_.+-]*$/i;
const ALIAS = /^[a-z\d][a-z\d-]*$/;
const PUBLISHED_ID =
  /^[a-z\d-]+-\d+\.\d+\+(?:facts|rules-\d+\.\d+\.\d+)(?:\.r(?:[2-9]|[1-9]\d+))?(?:-public)?$/;

interface EditionSummary {
  releaseId: string;
  features: NonNullable<Release['overviewFeatures']>;
  digest: string;
  fogExceptions: number[];
  sources: string[];
  osm?: Credit;
}

interface EditionRequests {
  aliases?: Promise<Response>;
  url?: string;
  manifest?: Promise<Response | undefined>;
  manifestBytes?: ArrayBuffer;
}

function editionRequests(): EditionRequests | undefined {
  return typeof window === 'undefined'
    ? undefined
    : (window as Window & { atlasEditionRequests?: EditionRequests }).atlasEditionRequests;
}

export class ReleaseLoader {
  constructor(
    private readonly pageSummary?: EditionSummary,
    private readonly detailCamera = false,
    private readonly strictPublic = publicMode,
    private readonly deferOverview = true,
  ) {}
  private aliasRequest?: Promise<Map<string, string>>;
  private indexRequest?: Promise<ReleaseChoice[]>;

  async defaultEditionId(): Promise<string | null> {
    return (await this.aliases()).get(defaultReleaseAlias) ?? fallbackReleaseId;
  }

  index(): Promise<ReleaseChoice[]> {
    return (this.indexRequest ??= this.readIndex());
  }

  private aliases(): Promise<Map<string, string>> {
    return (this.aliasRequest ??= retryFetch(() => this.readAliases()).catch((error: unknown) => {
      this.aliasRequest = undefined;
      throw error;
    }));
  }

  private async readAliases(): Promise<Map<string, string>> {
    const path = 'aliases.json';
    try {
      const early = editionRequests();
      const request = early?.aliases;
      if (early) delete early.aliases;
      const hinted = await request?.catch(() => undefined);
      const response = hinted?.clone() ?? (await fetch('/releases/' + path, { cache: 'no-cache' }));
      if (response.status === 404 || response.status === 410) return new Map();
      if (!response.ok)
        throw new ReleaseError(
          'fetch',
          `${path} (HTTP ${response.status})`,
          isTransientStatus(response.status),
        );
      if (response.headers.get('content-type')?.includes('text/html')) return new Map();
      const aliases: unknown = await response.json();
      if (aliases && typeof aliases === 'object' && !Array.isArray(aliases)) {
        return new Map(
          Object.entries(aliases).filter(
            ([alias, id]) => ALIAS.test(alias) && typeof id === 'string' && PUBLISHED_ID.test(id),
          ),
        );
      }
      return new Map();
    } catch (error) {
      if (error instanceof SyntaxError) return new Map();
      if (error instanceof ReleaseError) throw error;
      throw new ReleaseError('fetch', path);
    }
  }

  async list(): Promise<ReleaseChoice[]> {
    const [aliases, releases] = await Promise.all([this.aliases(), this.index()]);
    return [
      ...Array.from(aliases, ([id, target]) => ({ id, title: `${id} → ${target}`, target })),
      ...releases.filter(({ id }) => !aliases.has(id)),
    ];
  }

  private async readIndex(): Promise<ReleaseChoice[]> {
    try {
      const response = await fetch('/releases/index.json');
      if (!response.ok) return [];
      const entries: ReleaseChoice[] = await response.json();
      if (
        Array.isArray(entries) &&
        entries.every(
          (entry) =>
            typeof entry?.id === 'string' &&
            RELEASE_ID.test(entry.id) &&
            (typeof entry.title === 'string'
              ? entry.title.trim().length > 0
              : typeof entry.title?.de === 'string' && typeof entry.title.en === 'string'),
        ) &&
        new Set(entries.map(({ id }) => id)).size === entries.length
      ) {
        return entries;
      }
    } catch {
      // An unindexed installation may respond with an HTML fallback.
    }
    return [];
  }

  async loadDefault(): Promise<{ release: Release; selection: string }> {
    const aliases = await this.aliases();
    const selection = defaultReleaseAlias;
    try {
      return { release: await this.load(selection), selection };
    } catch (error) {
      if (
        !fallbackReleaseId ||
        !(error instanceof ReleaseError) ||
        error.code !== 'not-found' ||
        aliases.has(selection)
      ) {
        throw error;
      }
      return { release: await this.load(fallbackReleaseId), selection: fallbackReleaseId };
    }
  }

  async load(requested: string): Promise<Release> {
    if (!RELEASE_ID.test(requested)) throw new ReleaseError('not-found', requested);
    const releaseId = ALIAS.test(requested)
      ? ((await this.aliases()).get(requested) ?? requested)
      : requested;
    const base = `/releases/${encodeURIComponent(releaseId)}/`;
    const readBytes = async (
      path: string,
      hash?: string,
      signal?: AbortSignal,
      size?: number,
      priority?: RequestPriority,
    ): Promise<ArrayBuffer> => {
      let response: Response;
      let manifestBytes: ArrayBuffer | undefined;
      try {
        const url = base + path.split('/').map(encodeURIComponent).join('/');
        const early = path === 'manifest.json' ? editionRequests() : undefined;
        const request = early?.url === url ? early.manifest : undefined;
        if (request && early) delete early.manifest;
        const hinted = await request?.catch(() => undefined);
        if (hinted && early) {
          manifestBytes = early.manifestBytes;
          delete early.manifestBytes;
        }
        response =
          hinted ??
          (signal || priority ? await fetch(url, { signal, priority }) : await fetch(url));
      } catch {
        signal?.throwIfAborted();
        throw new ReleaseError('fetch', path);
      }
      if (!response.ok) {
        const code = path === 'manifest.json' && response.status === 404 ? 'not-found' : 'fetch';
        throw new ReleaseError(
          code,
          `${path} (HTTP ${response.status})`,
          isTransientStatus(response.status),
        );
      }
      // A static host may serve its SPA fallback with HTTP 200 for a missing file.
      if (response.headers.get('content-type')?.startsWith('text/html')) {
        throw new ReleaseError(
          path === 'manifest.json' ? 'not-found' : 'fetch',
          `${path} (received HTML)`,
          false,
        );
      }
      let bytes: ArrayBuffer;
      try {
        bytes =
          size === undefined
            ? (manifestBytes ?? (await response.arrayBuffer()))
            : await readSizedBody(response, size, path);
      } catch (error) {
        signal?.throwIfAborted();
        if (error instanceof ReleaseError) throw error;
        throw new ReleaseError('fetch', path);
      }
      if ([LAKE_SHAPES_FILE, LAKE_OVERVIEW_FILE].includes(path))
        requireValid(bytes.byteLength <= MAX_LAKE_SHAPES_BYTES, path);
      if (path !== 'manifest.json')
        await checkReleaseHash(path, hash, bytes, this.strictPublic || path === RELIEF_INVENTORY);
      signal?.throwIfAborted();
      return bytes;
    };
    const readJson = async <T>(
      path: string,
      hash?: string,
      signal?: AbortSignal,
      size?: number,
      priority?: RequestPriority,
    ): Promise<T> => {
      const bytes = await readBytes(path, hash, signal, size, priority);
      try {
        return JSON.parse(new TextDecoder().decode(bytes)) as T;
      } catch {
        throw new ReleaseError('invalid', path);
      }
    };

    const bytes = await readBytes('manifest.json');
    const pinned = this.pageSummary?.releaseId === releaseId ? this.pageSummary : undefined;
    if (pinned) await checkReleaseHash('manifest.json', `sha256:${pinned.digest}`, bytes, true);
    let manifest: Manifest;
    try {
      manifest = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      throw new ReleaseError('invalid', 'manifest.json');
    }
    validateManifest(manifest, releaseId);
    if (this.strictPublic) requireValid(manifest.audience === 'public', 'manifest.json (audience)');
    const summary = this.deferOverview ? pinned : undefined;
    const mapView = readMapView(manifest);
    const hashFor = (path: string) =>
      Object.hasOwn(manifest.files, path) ? manifest.files[path] : undefined;
    const readFile = <T>(path: string) => {
      const size =
        [LAKE_SHAPES_FILE, LAKE_OVERVIEW_FILE, RELIEF_INVENTORY].includes(path) && manifest.sizes
          ? indexedByteSize(manifest, path)
          : undefined;
      requireValid(size === undefined || size <= MAX_LAKE_SHAPES_BYTES, path);
      return readJson<T>(path, hashFor(path), undefined, size);
    };
    const listed = (path: string) => Object.hasOwn(manifest.files, path);
    const shapesPath =
      !this.detailCamera && listed(LAKE_OVERVIEW_FILE) ? LAKE_OVERVIEW_FILE : LAKE_SHAPES_FILE;
    requireValid(!listed(LAKE_OVERVIEW_FILE) || listed(LAKE_SHAPES_FILE), LAKE_OVERVIEW_FILE);
    const lakesPath = listed('features/lakes.json')
      ? 'features/lakes.json'
      : 'tiles/lake-features.json';
    const unescoPath = 'tiles/unesco-features.json';
    const fragmentPath = 'tiles/fragments.json';
    const terrainPath = 'tiles/terrain.class.json';
    // Start the default terrain read with the catalogues, but validate it against
    // the resolved metric and tile index when consumed. Failed reads remain retryable.
    let terrainRead = listed(terrainPath)
      ? readFile<MetricData>(terrainPath).then(
          (data) => ({ data }),
          (error: unknown) => ({ error }),
        )
      : undefined;
    const [tiles, metrics, lenses, credits, optional, eagerFeatures] = await Promise.all([
      readFile<Parameters<typeof validateIndex>[0]>('tiles/index.json').then(validateIndex),
      readFile<Metric[]>('metrics.json'),
      readFile<Lens[]>('lenses.json'),
      summary ? (summary.osm ? [summary.osm] : []) : readFile<Credit[]>('credits.json'),
      Promise.all(
        [
          'admin/units.json',
          mapView?.places ?? fragmentPath,
          'tiles/country-shares.json',
          lakesPath,
          shapesPath,
          unescoPath,
          WONDER_FILE,
        ]
          .filter(
            (path) =>
              listed(path) &&
              !(summary && [unescoPath, WONDER_FILE, 'tiles/country-shares.json'].includes(path)),
          )
          .map(async (path) => [path, await readFile<unknown>(path)] as const),
      ).then((entries) => new Map(entries)),
      summary ? undefined : import('./release-features'),
    ]);

    requireValid(
      Array.isArray(credits) && credits.every((credit) => typeof credit?.source === 'string'),
      'credits.json',
    );
    const sourceIds = new Set(summary?.sources ?? credits.map((credit) => credit.source));
    requireValid(
      Array.isArray(metrics) &&
        metrics.every(
          (metric) =>
            metric?.kind === 'extensive' ||
            metric?.kind === 'intensive' ||
            metric?.kind === 'categorical',
        ),
      'metrics.json (kind must be extensive, intensive or categorical)',
    );
    requireValid(
      Array.isArray(metrics) &&
        metrics.every(
          (metric) =>
            typeof metric?.id === 'string' &&
            /^[a-z\d]+(?:\.[a-z\d]+)*$/.test(metric.id) &&
            metric.label &&
            metric.methodText &&
            validReferencePeriods(metric.referencePeriodByArea) &&
            Array.isArray(metric.sources) &&
            metric.sources.every((source) => sourceIds.has(source)) &&
            (metric.scale?.type === 'categorical'
              ? Array.isArray(metric.scale.categories) &&
                metric.scale.categories.every(
                  (category) =>
                    typeof category?.code === 'string' &&
                    category.label &&
                    /^#(?:[a-f\d]{3}|[a-f\d]{6})$/i.test(category.color),
                )
              : (metric.scale?.type === 'linear' || metric.scale?.type === 'quantile') &&
                (metric.scale.breaks == null ||
                  (Array.isArray(metric.scale.breaks) &&
                    metric.scale.breaks.every(
                      (value, index, breaks) =>
                        Number.isFinite(value) && (index === 0 || value > breaks[index - 1]),
                    )))),
        ),
      'metrics.json',
    );
    const metricsById = new Map(metrics.map((metric) => [metric.id, metric]));
    requireValid(metricsById.size === metrics.length, 'metrics.json');
    requireValid(
      Array.isArray(lenses) &&
        lenses.every(
          (lens) =>
            typeof lens?.id === 'string' &&
            lens.label &&
            metricsById.has(lens.metric) &&
            (lens.perCapitaOf == null ||
              (metricsById.get(lens.metric)?.kind !== 'categorical' &&
                typeof lens.perCapitaOf === 'string' &&
                metricsById.has(lens.perCapitaOf) &&
                metricsById.get(lens.perCapitaOf)?.kind !== 'categorical')) &&
            ['sequential', 'diverging', 'categorical'].includes(lens.palette),
        ) &&
        new Set(lenses.map((lens) => lens.id)).size === lenses.length &&
        lenses.some((lens) => lens.id === manifest.defaultLens),
      'lenses.json',
    );

    const dataById = new Map<string, Promise<MetricData>>();
    const readMetric = async (id: string): Promise<MetricData> => {
      const path = `tiles/${id}.json`;
      const metric = metricsById.get(id);
      requireValid(metric, path);
      const read = id === 'terrain.class' ? terrainRead : undefined;
      if (read) terrainRead = undefined;
      const prefetched = await read;
      if (prefetched && 'error' in prefetched) throw prefetched.error;
      const data = prefetched ? prefetched.data : await readFile<MetricData>(path);
      const codes =
        metric.scale?.type === 'categorical'
          ? new Set(metric.scale.categories.map(({ code }) => code))
          : undefined;
      requireValid(
        data?.metric === id &&
          Array.isArray(data.values) &&
          data.values.length === tiles.count &&
          data.values.every(
            (value) =>
              value === null ||
              (metric.kind === 'categorical'
                ? typeof value === 'string' && codes?.has(value)
                : Number.isFinite(value)),
          ),
        `${path} (count = ${tiles.count})`,
      );
      if (data.status != null) {
        requireValid(
          typeof data.status === 'object' && !Array.isArray(data.status),
          `${path} (status)`,
        );
        for (const [index, code] of Object.entries(data.status)) {
          requireValid(
            /^(0|[1-9][0-9]*)$/.test(index) && Number(index) < tiles.count,
            `${path} (status index ${index})`,
          );
          requireValid(
            typeof code === 'string' && VALUE_STATUSES.has(code),
            `${path} (status code at tile ${index})`,
          );
        }
      }
      return data;
    };
    const metric = (id: string): Promise<MetricData> => {
      const cached = dataById.get(id);
      if (cached) return cached;
      const data = readMetric(id).catch((error: unknown) => {
        dataById.delete(id);
        throw error;
      });
      dataById.set(id, data);
      return data;
    };
    const hasUnits = optional.has('admin/units.json');
    const units = hasUnits ? readAdminUnits(optional.get('admin/units.json'), tiles.count) : [];
    const owners = hasUnits ? new Set(units.map(({ id }) => id)) : undefined;
    const validateFragments = (raw: Fragments) => readFragments(raw, tiles.count, owners);
    const fragments = optional.has(fragmentPath)
      ? validateFragments(optional.get(fragmentPath) as Fragments)
      : undefined;
    const placeSummary = mapView
      ? validatePlaceSummary(
          optional.get(mapView.places) as PlaceSummary,
          units,
          tiles.count,
          manifest.countries,
        )
      : undefined;
    let fragmentRequest: Promise<Fragments> | undefined;
    const loadFragments = listed(fragmentPath)
      ? () =>
          fragments
            ? Promise.resolve(fragments)
            : (fragmentRequest ??= readFile<Fragments>(fragmentPath)
                .then(validateFragments)
                .catch((error: unknown) => {
                  fragmentRequest = undefined;
                  throw error;
                }))
      : undefined;
    const lakes = new Map<number, LakeFeature[]>();
    let lakeShapes: Release['lakeShapes'];
    if (optional.has(lakesPath)) {
      const rows = optional.get(lakesPath) as LakeFeature[];
      const terrainScale = metricsById.get('terrain.class')?.scale;
      requireValid(Array.isArray(rows) && terrainScale?.type === 'categorical', lakesPath);
      const landCodes = new Set(
        terrainScale.categories.map(({ code }) => code).filter((code) => code !== 'water'),
      );
      const terrain = rows.length ? (await metric('terrain.class')).values : [];
      for (const row of rows) {
        const code = terrain[row?.tile];
        requireValid(
          row &&
            Number.isInteger(row.tile) &&
            row.tile >= 0 &&
            row.tile < tiles.count &&
            typeof code === 'string' &&
            landCodes.has(code) &&
            typeof row.name === 'string' &&
            row.name.trim().length > 0 &&
            Number.isFinite(row.areaKm2) &&
            row.areaKm2 > 0,
          lakesPath,
        );
        const onTile = lakes.get(row.tile) ?? [];
        requireValid(!onTile.some((lake) => lake.name === row.name), lakesPath);
        onTile.push(row);
        lakes.set(row.tile, onTile);
      }
      if (optional.has(shapesPath)) {
        lakeShapes = readLakeShapes(
          shapesPath === LAKE_OVERVIEW_FILE
            ? unpackLakeOverview(optional.get(shapesPath))
            : optional.get(shapesPath),
          tiles,
          terrain,
          new Set(rows.map(({ name }) => name)),
        );
      }
    }
    if (listed(LAKE_SHAPES_FILE)) {
      requireValid(
        lakeShapes &&
          lakesPath === 'features/lakes.json' &&
          credits.some(
            ({ source, licence }) =>
              source === 'osm' && typeof licence === 'string' && licence.includes('ODbL'),
          ),
        LAKE_SHAPES_FILE,
      );
    }
    const features = eagerFeatures
      ? eagerFeatures.featureData(optional, sourceIds, tiles, units, manifest)
      : { fogTiles: fogTiles(tiles, manifest.countries ?? []) };
    if (summary) {
      for (const tile of summary.fogExceptions) features.fogTiles[tile] = !features.fogTiles[tile];
    }
    const readCredits = async () => {
      const full = await readJson<Credit[]>(
        'credits.json',
        hashFor('credits.json'),
        undefined,
        undefined,
        'high',
      );
      requireValid(
        Array.isArray(full) && full.every((credit) => typeof credit?.source === 'string'),
        'credits.json',
      );
      const sources = new Set(full.map((credit) => credit.source));
      requireValid(
        sources.size === sourceIds.size && [...sources].every((id) => sourceIds.has(id)),
        'credits.json (summary)',
      );
      return full;
    };
    const readSupplement = async () => {
      const [{ featureData }, entries] = await Promise.all([
        import('./release-features'),
        Promise.all(
          [unescoPath, WONDER_FILE, 'tiles/country-shares.json']
            .filter(listed)
            .map(async (path) => [path, await readFile<unknown>(path)] as const),
        ),
      ]);
      const full = featureData(new Map(entries), sourceIds, tiles, units, manifest);
      requireValid(
        full.fogTiles.every((fog, i) => fog === features.fogTiles[i]),
        'tiles/country-shares.json (summary)',
      );
      return full;
    };
    const crossingsPath = 'edges/crossings.json';
    const corridorsPath = 'edges/corridors.json';
    const readEdges: Release['edges'] = async () => {
      const [crossings, corridors] = await Promise.all([
        listed(crossingsPath)
          ? readFile<EdgeColumns<Crossing>>(crossingsPath).then((raw) =>
              readCrossings(raw, tiles.count, crossingsPath),
            )
          : null,
        listed(corridorsPath)
          ? readFile<EdgeColumns<Corridor>>(corridorsPath).then((raw) =>
              readCorridors(raw, tiles.count, corridorsPath),
            )
          : [],
      ]);
      return { crossings, corridors };
    };
    let edgeRequest: ReturnType<Release['edges']> | undefined;
    const tracePath = (id: string) => `yields/${id.replace(/^yield\./, '')}.json`;
    const traceRequests = new Map<string, Promise<YieldTrace>>();
    const yieldTrace = (id: string): Promise<YieldTrace> => {
      const path = tracePath(id);
      const cached = traceRequests.get(path);
      if (cached) return cached;
      const request = (async () => {
        requireValid(/^yield\.[a-z\d]+$/.test(id) && metricsById.has(id) && listed(path), path);
        // The validator loads with the first trace; it is not on the startup path.
        const [raw, { validateYieldTrace }] = await Promise.all([
          readFile<unknown>(path),
          import('./yield-trace'),
        ]);
        return validateYieldTrace(raw, id, tiles.count, path);
      })().catch((error: unknown) => {
        traceRequests.delete(path);
        throw error;
      });
      traceRequests.set(path, request);
      return request;
    };
    const hasTraces = metrics.some(({ id }) => id.startsWith('yield.') && listed(tracePath(id)));
    const reliefIndex = manifest.extensions?.relief?.index;
    let reliefRequest: { signal?: AbortSignal; ready: Promise<unknown> } | undefined;
    let reliefLoaded = false;
    let shard: ReturnType<typeof readReliefInventory> | undefined;
    if (listed(RELIEF_INVENTORY)) {
      requireValid(
        manifest.extensions?.relief?.scheme === 'relief-rect-v1' &&
          !!reliefIndex &&
          listed(reliefIndex) &&
          !Object.keys(manifest.files).some(reliefTile) &&
          indexedByteSize(manifest, RELIEF_INVENTORY) <= MAX_RELIEF_INVENTORY_BYTES,
        RELIEF_INVENTORY,
      );
    }
    const readReliefIndex = async (path: string, signal?: AbortSignal) => {
      const [index, inventory] = await Promise.all([
        readJson(path, hashFor(path), signal),
        listed(RELIEF_INVENTORY)
          ? readJson<Manifest>(
              RELIEF_INVENTORY,
              hashFor(RELIEF_INVENTORY),
              signal,
              indexedByteSize(manifest, RELIEF_INVENTORY),
            ).then((value) => readReliefInventory(value, manifest))
          : undefined,
      ]);
      signal?.throwIfAborted();
      shard = inventory;
      return index;
    };
    const relief: Release['relief'] =
      manifest.extensions?.relief?.scheme === 'relief-rect-v1' &&
      typeof reliefIndex === 'string' &&
      listed(reliefIndex)
        ? {
            index(signal) {
              signal?.throwIfAborted();
              if (reliefRequest && (reliefLoaded || reliefRequest.signal === signal))
                return reliefRequest.ready;
              const request = {
                signal,
                ready: readReliefIndex(reliefIndex, signal).then(
                  (value) => {
                    if (reliefRequest === request) reliefLoaded = true;
                    return value;
                  },
                  (error: unknown) => {
                    if (reliefRequest === request) reliefRequest = undefined;
                    throw error;
                  },
                ),
              };
              reliefRequest = request;
              return request.ready;
            },
            has: (path) => listed(path) || !!shard?.files[path],
            size: (path) => manifest.sizes?.[path] ?? shard?.sizes[path],
            read: (path, signal) => {
              const hash = hashFor(path) ?? shard?.files[path];
              requireValid(!!hash, path);
              return readBytes(path, hash, signal, manifest.sizes?.[path] ?? shard?.sizes[path]);
            },
          }
        : undefined;
    let supplement: ReturnType<typeof readSupplement> | undefined;
    return {
      manifest,
      tiles,
      ...features,
      overviewFeatures: summary?.features,
      loadCredits: summary ? () => retryFetch(readCredits) : undefined,
      loadSupplement: summary
        ? () =>
            (supplement ??= retryFetch(readSupplement).catch((error) => {
              supplement = undefined;
              throw error;
            }))
        : undefined,
      metrics,
      explorer: listed(EXPLORER_CATALOG) ? explorerData(listed, tiles.count, readFile) : undefined,
      metricsById,
      lenses,
      units: units as AdminUnit[],
      fragments,
      loadFragments,
      placeSummary,
      credits: summary ? [] : credits,
      hasOsmAttribution: !!summary?.osm,
      lines: lineFiles(
        listed,
        readFile,
        (path, signal, size) => readBytes(path, hashFor(path), signal, size, 'high'),
        mapView && { index: mapView.chunks, size: (path) => indexedByteSize(manifest, path) },
      ),
      hasEdges: listed(crossingsPath) || listed(corridorsPath),
      lakes: optional.has(lakesPath) ? lakes : undefined,
      lakeShapes,
      edges: () =>
        (edgeRequest ??= readEdges().catch((error: unknown) => {
          edgeRequest = undefined;
          throw error;
        })),
      metric,
      yieldTrace: hasTraces ? yieldTrace : undefined,
      relief,
    };
  }
}

/** Use the decoded size in the immutable inventory rather than an encoded Content-Length. */
async function readSizedBody(response: Response, size: number, path: string): Promise<ArrayBuffer> {
  const reader = response.body?.getReader();
  requireValid(reader, path);
  const bytes = new Uint8Array(size);
  let offset = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      requireValid(offset + value.byteLength <= size, path);
      bytes.set(value, offset);
      offset += value.byteLength;
    }
    requireValid(offset === size, path);
    return bytes.buffer;
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** Begin the verified edition read while the Angular shell and WebGL modules download. */
export function openRelease(requested: string | null) {
  const hint =
    typeof document === 'undefined'
      ? undefined
      : document.querySelector<HTMLMetaElement>('meta[name="atlas-edition-summary"]')?.content;
  // Direct selections and close links need the complete feature and membership indexes at restore.
  const query = typeof location === 'undefined' ? undefined : new URLSearchParams(location.search);
  const wantsFeatures = [
    'place',
    'view',
    'tile',
    'city',
    'region',
    'wonders',
    'unesco',
    'riesenrad',
    'tour',
  ].some((key) => (key === 'city' ? query?.get(key) : query?.has(key)));
  let summary: EditionSummary | undefined;
  if (publicMode && hint) {
    try {
      summary = JSON.parse(hint);
    } catch {
      /* An older document can still open the canonical edition. */
    }
  }
  const zoom = Number(query?.get('view')?.split(',')[2]);
  const loader = new ReleaseLoader(summary, zoom >= 45, publicMode, !wantsFeatures);
  const selection = requested?.replaceAll(' ', '+') ?? null;
  const result =
    selection === null
      ? loader.loadDefault()
      : loader.load(selection).then((release) => ({ release, selection }));
  // The shell observes the original rejection, even if the request fails before it boots.
  void result.catch(() => undefined);
  return { loader, result };
}
