import type { Bbox } from '../grid/grid';
import { LINE_LAYERS, type LineLayerId } from './line-files';
import { requireValid } from './release-error';
import type { AdminUnit, Manifest } from './release';

export type ChunkLevel = 'regional' | 'detail';

export interface MapViewExtension {
  grid: string;
  places: 'view/places.json';
  lines: {
    scheme: 'offset-rect-v1';
    chunkSize: number;
    bounds: Bbox | null;
    levels: Record<ChunkLevel, Record<string, string[]>>;
  };
}

export interface IndexedChunk {
  path: string;
  bounds: Bbox;
  bytes: number;
}

export type ChunkIndex = Record<ChunkLevel, ReadonlyMap<LineLayerId, readonly IndexedChunk[]>>;

export interface PlaceSummary {
  dominantMunicipality: (number | null)[];
  settlementTile: (number | null)[];
  settlementPopulation: (number | null)[];
  populationRank: (number | null)[];
}

const extensionPath = 'manifest.extensions.mapView';
const knownLayers: ReadonlySet<string> = new Set(LINE_LAYERS);
const chunkKey = /^(0|-?[1-9]\d*)_(0|-?[1-9]\d*)$/;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const validIndex = (value: number, length: number) =>
  Number.isInteger(value) && value >= 0 && value < length;

export function indexedByteSize(manifest: Manifest, path: string): number {
  const size = manifest.sizes?.[path];
  requireValid(
    Object.hasOwn(manifest.files, path) && Number.isSafeInteger(size) && size! > 0,
    path,
  );
  return size!;
}

export function readMapView(manifest: Manifest) {
  const extension = manifest.extensions?.mapView;
  if (extension === undefined) return undefined;
  const { originX, originY, widthMeters } = manifest.grid;
  const rowSpacing = 1.5 * (widthMeters / Math.sqrt(3));
  requireValid(
    extension?.grid === manifest.grid.id &&
      extension.places === 'view/places.json' &&
      extension.lines?.scheme === 'offset-rect-v1' &&
      Number.isSafeInteger(extension.lines.chunkSize) &&
      extension.lines.chunkSize > 0,
    extensionPath,
  );
  indexedByteSize(manifest, extension.places);
  const { chunkSize, bounds, levels } = extension.lines;
  const chunks: ChunkIndex = { regional: new Map(), detail: new Map() };
  let envelope: [number, number, number, number] | null = null;
  for (const level of ['regional', 'detail'] as const) {
    const layers = levels?.[level];
    requireValid(isRecord(layers), extensionPath);
    const index = new Map<LineLayerId, IndexedChunk[]>();
    for (const [layer, keys] of Object.entries(layers)) {
      const known = knownLayers.has(layer);
      requireValid(Array.isArray(keys), extensionPath);
      let previousX = -Infinity;
      let previousY = -Infinity;
      const x = (cx: number) => originX + (chunkSize * cx - 0.25) * widthMeters;
      const y = (cy: number) => originY + (chunkSize * cy - 0.5) * rowSpacing;
      const entries: IndexedChunk[] = [];
      for (const key of keys) {
        const match = typeof key === 'string' ? chunkKey.exec(key) : null;
        requireValid(match, extensionPath);
        const cx = Number(match[1]);
        const cy = Number(match[2]);
        requireValid(
          Number.isSafeInteger(chunkSize * (cx + 1)) &&
            Number.isSafeInteger(chunkSize * (cy + 1)) &&
            (cx > previousX || (cx === previousX && cy > previousY)),
          extensionPath,
        );
        previousX = cx;
        previousY = cy;
        envelope ??= [cx, cy, cx, cy];
        envelope[0] = Math.min(envelope[0], cx);
        envelope[1] = Math.min(envelope[1], cy);
        envelope[2] = Math.max(envelope[2], cx);
        envelope[3] = Math.max(envelope[3], cy);
        if (known) {
          const path = `view/lines/${level}/${layer}/${key}.json`;
          entries.push({
            path,
            bytes: indexedByteSize(manifest, path),
            bounds: [x(cx), y(cy), x(cx + 1), y(cy + 1)],
          });
        }
      }
      if (known) index.set(layer as LineLayerId, entries);
    }
    chunks[level] = index;
  }
  requireValid(
    envelope === null
      ? bounds === null
      : Array.isArray(bounds) &&
          bounds.length === 4 &&
          envelope.every((value, i) => value === bounds[i]),
    extensionPath,
  );
  return { places: extension.places, chunks };
}

export function validatePlaceSummary(
  summary: PlaceSummary,
  units: readonly AdminUnit[],
  count: number,
  countries: Manifest['countries'],
): PlaceSummary {
  const path = 'view/places.json';
  const namedMunicipality = (unit: AdminUnit | undefined) =>
    unit?.level === 'municipality' && typeof unit.name === 'string' && unit.name.trim().length > 0;
  requireValid(
    Array.isArray(summary?.dominantMunicipality) &&
      summary.dominantMunicipality.length === count &&
      summary.dominantMunicipality.every(
        (value) =>
          value === null || (validIndex(value, units.length) && namedMunicipality(units[value])),
      ),
    path,
  );
  const { settlementTile, settlementPopulation, populationRank } = summary;
  requireValid(
    [settlementTile, settlementPopulation, populationRank].every(
      (column) => Array.isArray(column) && column.length === units.length,
    ),
    path,
  );
  const ranks = new Set<number>();
  const full = new Set(countries.filter(({ role }) => role === 'full').map(({ iso }) => iso));
  settlementTile.forEach((tile, i) => {
    const population = settlementPopulation[i];
    const rank = populationRank[i];
    if (tile === null) {
      requireValid(population === null && rank === null, path);
      return;
    }
    requireValid(
      validIndex(tile, count) &&
        namedMunicipality(units[i]) &&
        full.has(units[i].iso) &&
        Number.isFinite(population) &&
        rank !== null &&
        validIndex(rank, units.length) &&
        !ranks.has(rank),
      path,
    );
    ranks.add(rank);
  });
  requireValid(
    [...ranks].every((rank) => rank < ranks.size),
    path,
  );
  return summary;
}
