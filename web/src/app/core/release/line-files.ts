import { ReleaseError, requireValid } from './release-error';
import type { ChunkIndex } from './map-view';
import type { LineLayer } from './release';

export const LINE_LAYERS = [
  'borders-municipality',
  'rivers',
  'roads-major',
  'rail',
  'borders-country',
] as const;
export type LineLayerId = (typeof LINE_LAYERS)[number];
type LayerPaths = Partial<Record<LineLayerId, string>>;

export interface LineLevel {
  id?: string;
  minPxPerHex: number;
  layers: LayerPaths;
}

export interface LineFiles {
  readonly canonical: Readonly<LayerPaths>;
  readonly available: ReadonlySet<LineLayerId>;
  levels(): Promise<readonly LineLevel[]>;
  readonly spatial?: { index: ChunkIndex; size(path: string): number };
  bytes(layer: LineLayerId, path: string, signal?: AbortSignal): Promise<ArrayBuffer>;
}

const LOD_PATH = 'lines-lod.json';
const levelId = /^[a-z\d][a-z\d._-]*$/i;

export function lineFiles(
  listed: (path: string) => boolean,
  read: <T>(path: string) => Promise<T>,
  bytes: (path: string, signal?: AbortSignal, size?: number) => Promise<ArrayBuffer>,
  spatial?: LineFiles['spatial'],
): LineFiles {
  const canonical: LayerPaths = {};
  const available = new Set<LineLayerId>();
  const allowed = new Map<string, LineLayerId>();
  if (spatial) {
    for (const level of Object.values(spatial.index)) {
      for (const [layer, chunks] of level) {
        for (const { path } of chunks) allowed.set(path, layer);
      }
    }
  }
  for (const layer of LINE_LAYERS) {
    const path = `lines/${layer}.json`;
    if (!listed(path)) continue;
    canonical[layer] = path;
    available.add(layer);
    allowed.set(path, layer);
  }
  let request: Promise<readonly LineLevel[]> | undefined;
  const readLevels = async (): Promise<readonly LineLevel[]> => {
    if (!listed(LOD_PATH)) {
      requireValid(!spatial, LOD_PATH);
      return [{ minPxPerHex: 0, layers: canonical }];
    }

    const { levels } = (await read<{ levels?: unknown[] }>(LOD_PATH)) ?? {};
    requireValid(Array.isArray(levels) && levels.length, LOD_PATH);
    const ids = new Set<string>();
    const paths = new Map<string, LineLayerId>();
    const result = levels
      .map((level): LineLevel => {
        const { id, minPxPerHex, tolerance, layers } = (level ?? {}) as {
          id?: string;
          minPxPerHex?: number;
          tolerance?: number;
          layers?: LayerPaths;
        };
        requireValid(
          typeof id === 'string' &&
            levelId.test(id) &&
            !ids.has(id) &&
            typeof minPxPerHex === 'number' &&
            Number.isFinite(minPxPerHex) &&
            minPxPerHex >= 0 &&
            typeof tolerance === 'number' &&
            Number.isFinite(tolerance) &&
            tolerance >= 0 &&
            layers &&
            typeof layers === 'object' &&
            !Array.isArray(layers),
          LOD_PATH,
        );
        ids.add(id);
        const known: LayerPaths = {};
        for (const layer of LINE_LAYERS) {
          const path = layers[layer];
          if (path === undefined) continue;
          if (spatial && (id === 'regional' || id === 'detail')) {
            requireValid(spatial.index[id].has(layer), LOD_PATH);
          }
          requireValid(
            typeof path === 'string' &&
              listed(path) &&
              (path === `lines/${layer}.json` ||
                (path.startsWith('lines-lod/') && path.endsWith('.json'))),
            LOD_PATH,
          );
          known[layer] = path;
          paths.set(path, layer);
        }
        return { id, minPxPerHex, layers: known };
      })
      .sort((a, b) => a.minPxPerHex - b.minPxPerHex);
    requireValid(
      result.every((level, i) => i === 0 || level.minPxPerHex > result[i - 1].minPxPerHex),
      LOD_PATH,
    );
    for (const [path, layer] of paths) {
      allowed.set(path, layer);
      available.add(layer);
    }
    // An LOD inventory can begin above fit zoom.
    if (result[0].minPxPerHex > 0) result.unshift({ minPxPerHex: 0, layers: {} });
    return result;
  };
  return {
    canonical,
    available,
    spatial,
    levels: () =>
      (request ??= readLevels().catch((error: unknown) => {
        request = undefined;
        throw error;
      })),
    async bytes(layer, path, signal) {
      requireValid(allowed.get(path) === layer, path);
      return bytes(path, signal, spatial?.size(path));
    },
  };
}

export function decodeLineLayer(bytes: ArrayBuffer, layer: LineLayerId, path: string): LineLayer {
  let data: LineLayer;
  try {
    data = JSON.parse(new TextDecoder().decode(bytes)) as LineLayer;
  } catch {
    throw new ReleaseError('invalid', path);
  }
  const chunk = path.startsWith('view/lines/');
  requireValid(
    data?.layer === layer &&
      Array.isArray(data.features) &&
      data.features.every(
        (feature) =>
          Number.isSafeInteger(feature?.class) &&
          feature.class >= 1 &&
          Array.isArray(feature.coords) &&
          feature.coords.every(
            (point) => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite),
          ) &&
          (!chunk ||
            feature.previous === undefined ||
            (Array.isArray(feature.previous) &&
              feature.previous.length === 2 &&
              feature.previous.every(Number.isFinite))),
      ),
    path,
  );
  requireValid(
    data.features.every((feature) => feature.coords.length >= 2),
    `${path} (coords must be an array of at least 2 [x, y] points)`,
  );
  return data;
}
