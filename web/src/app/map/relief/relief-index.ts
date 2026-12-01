import { WIDTH } from '../../core/grid/grid';
import type { ReliefSource } from '../../core/release/release';
import type { ScreenArea } from '../place-labels';

/**
 * Reader for the optional relief extension (docs/release-format.md, "Shaded relief"): the index, the level
 * choice and the tiles that intersect a view. Pure functions; the Pixi layer and the tile cache use them.
 */

export interface ReliefLevel {
  level: number;
  pixelSize: number;
  /** Shade tile path template with `{tx}` and `{ty}`. */
  path: string;
  bounds: readonly [number, number, number, number];
  tiles: ReadonlySet<string>;
}

export interface ReliefIndex {
  coverage: readonly [number, number, number, number];
  tileSize: number;
  neutral: number;
  levels: readonly ReliefLevel[];
  /** Normal and AO templates with `{level}`, `{tx}`, `{ty}`; absent for shade-only releases. */
  layers?: { normal: string; ao: string };
}

export interface ReliefTile {
  level: number;
  tx: number;
  ty: number;
}

export type ReliefMode = 'dynamic' | 'shade';

/** Bounds in EPSG:3035 metres: [west, south, east, north]. */
export type MetreRect = readonly [number, number, number, number];

const TILE_KEY = /^(0|-?[1-9]\d*)_(0|-?[1-9]\d*)$/;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const isTemplate = (value: unknown, placeholders: readonly string[]): value is string =>
  typeof value === 'string' &&
  value.startsWith('relief/') &&
  placeholders.every((placeholder) => value.includes(placeholder));

export class ReliefIndexError extends Error {}

/**
 * Validates `relief/index.json` against the reader contract. Lighting layers are used only when both are
 * present with the documented formats and encodings; otherwise the release is read as shade-only.
 * Throws `ReliefIndexError` when the shade part itself is unusable (the map then draws no relief).
 */
export function readReliefIndex(raw: unknown, source?: Pick<ReliefSource, 'has'>): ReliefIndex {
  const fail = (reason: string): never => {
    throw new ReliefIndexError(`relief/index.json: ${reason}`);
  };
  if (!isRecord(raw)) return fail('not an object');
  if (raw['scheme'] !== 'relief-rect-v1') fail('unknown scheme');
  if (raw['crs'] !== 'EPSG:3035') fail('unexpected CRS');
  if (raw['format'] !== 'webp-lossless-grey') fail('unexpected shade format');
  const tileSize = raw['tileSize'];
  const neutral = raw['neutral'];
  if (!Number.isInteger(tileSize) || (tileSize as number) <= 0) fail('tileSize');
  if (!Number.isInteger(neutral) || (neutral as number) <= 0 || (neutral as number) > 255)
    fail('neutral');
  const coverage = raw['coverage'];
  if (
    !Array.isArray(coverage) ||
    coverage.length !== 4 ||
    !coverage.every(Number.isFinite) ||
    coverage[0] >= coverage[2] ||
    coverage[1] >= coverage[3]
  ) {
    fail('coverage');
  }
  const rawLevels = raw['levels'];
  if (!Array.isArray(rawLevels) || !rawLevels.length) fail('levels');
  const levels = (rawLevels as unknown[]).map((entry, position): ReliefLevel => {
    if (!isRecord(entry)) return fail(`level ${position}`);
    const { level, pixelSize, path, bounds, tiles } = entry;
    if (level !== position) fail(`level ${position}: levels must be listed in order from 0`);
    if (!Number.isFinite(pixelSize) || (pixelSize as number) <= 0)
      fail(`level ${position}: pixelSize`);
    if (
      position > 0 &&
      pixelSize !== (rawLevels as { pixelSize: number }[])[0].pixelSize * 2 ** position
    ) {
      fail(`level ${position}: pixelSize must double per level`);
    }
    if (!isTemplate(path, ['{tx}', '{ty}'])) fail(`level ${position}: path`);
    if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isInteger)) {
      fail(`level ${position}: bounds`);
    }
    if (
      !Array.isArray(tiles) ||
      !tiles.every((key) => typeof key === 'string' && TILE_KEY.test(key))
    ) {
      fail(`level ${position}: tiles`);
    }
    return {
      level: position,
      pixelSize: pixelSize as number,
      path: path as string,
      bounds: bounds as unknown as ReliefLevel['bounds'],
      tiles: new Set(tiles as string[]),
    };
  });
  const layers = raw['layers'];
  let lighting: ReliefIndex['layers'];
  if (isRecord(layers) && isRecord(layers['normal']) && isRecord(layers['ao'])) {
    const normal = layers['normal'];
    const ao = layers['ao'];
    const usable =
      normal['format'] === 'webp-lossless-rgb' &&
      normal['encoding'] === 'east-north-up-snorm8' &&
      ao['format'] === 'webp-lossless-grey' &&
      ao['encoding'] === 'visibility-unorm8' &&
      isTemplate(normal['path'], ['{level}', '{tx}', '{ty}']) &&
      isTemplate(ao['path'], ['{level}', '{tx}', '{ty}']);
    if (usable) lighting = { normal: normal['path'] as string, ao: ao['path'] as string };
  }
  const index: ReliefIndex = {
    coverage: coverage as unknown as ReliefIndex['coverage'],
    tileSize: tileSize as number,
    neutral: neutral as number,
    levels,
    layers: lighting,
  };
  // The manifest must list every tile the client may request (the shade of the first tile is enough to
  // reject an index that points elsewhere; the cache treats any other missing tile as failed).
  if (source) {
    const first = levels.find((level) => level.tiles.size);
    const key = first && [...first.tiles][0];
    if (first && key) {
      const [tx, ty] = key.split('_').map(Number);
      if (!source.has(shadePath(index, { level: first.level, tx, ty })))
        fail('tiles missing from the manifest');
      if (
        index.layers &&
        (!source.has(layerPath(index.layers.normal, { level: first.level, tx, ty })) ||
          !source.has(layerPath(index.layers.ao, { level: first.level, tx, ty })))
      ) {
        index.layers = undefined;
      }
    }
  }
  return index;
}

export const tileKeyOf = ({ level, tx, ty }: ReliefTile): string => `${level}/${tx}_${ty}`;

export function shadePath(index: ReliefIndex, { level, tx, ty }: ReliefTile): string {
  return index.levels[level].path.replace('{tx}', String(tx)).replace('{ty}', String(ty));
}

export function layerPath(template: string, { level, tx, ty }: ReliefTile): string {
  return template
    .replace('{level}', String(level))
    .replace('{tx}', String(tx))
    .replace('{ty}', String(ty));
}

/** The span of one tile at a level, in metres. */
export const tileSpan = (index: ReliefIndex, level: number): number =>
  index.tileSize * index.levels[level].pixelSize;

/** The metre rectangle of a tile. */
export function tileRect(index: ReliefIndex, { level, tx, ty }: ReliefTile): MetreRect {
  const span = tileSpan(index, level);
  return [tx * span, ty * span, (tx + 1) * span, (ty + 1) * span];
}

/** A map-unit view (x east in hex widths, y south in hex widths) as metres. */
export function viewRect(area: ScreenArea): MetreRect {
  return [area.left * WIDTH, -area.bottom * WIDTH, area.right * WIDTH, -area.top * WIDTH];
}

/**
 * The contract's level: the coarsest level whose pixel size is at most twice the screen's metres per CSS
 * pixel (so it is magnified at most 2×). The finest level when even that is too coarse. `previous` adds
 * 10 % hysteresis, so a level does not flip back and forth at a boundary while zooming.
 */
export function contractLevel(index: ReliefIndex, zoom: number, previous?: number): number {
  const metresPerPixel = WIDTH / zoom;
  let chosen = 0;
  for (const { level, pixelSize } of index.levels) {
    if (pixelSize <= 2 * metresPerPixel) chosen = level;
  }
  if (previous !== undefined && previous !== chosen && index.levels[previous]) {
    const limit = 2 * metresPerPixel;
    const pixel = index.levels[previous].pixelSize;
    // Keep a coarser previous level until it is magnified 10 % beyond 2×; keep a finer one until its
    // coarser neighbour fits with 10 % room.
    if (previous > chosen && pixel <= limit * 1.1) return previous;
    if (previous < chosen && index.levels[previous + 1].pixelSize > limit / 1.1) return previous;
  }
  return chosen;
}

/** The listed tiles of a level that intersect a metre rectangle (half-open tile spans), sorted. */
export function tilesInRect(index: ReliefIndex, level: number, rect: MetreRect): ReliefTile[] {
  const span = tileSpan(index, level);
  const { tiles, bounds } = index.levels[level];
  const minTx = Math.max(bounds[0], Math.floor(rect[0] / span));
  const minTy = Math.max(bounds[1], Math.floor(rect[1] / span));
  const maxTx = Math.min(bounds[2], Math.ceil(rect[2] / span) - 1);
  const maxTy = Math.min(bounds[3], Math.ceil(rect[3] / span) - 1);
  const result: ReliefTile[] = [];
  for (let tx = minTx; tx <= maxTx; tx++) {
    for (let ty = minTy; ty <= maxTy; ty++) {
      if (tiles.has(`${tx}_${ty}`)) result.push({ level, tx, ty });
    }
  }
  return result;
}

export interface ReliefBudget {
  /** Decoded texture bytes allowed for the visible set (one RGBA texture per tile, with mipmaps). */
  textureBytes: number;
  /** Encoded bytes the visible set may need from the network. */
  transferBytes: number;
}

/** GPU bytes of one resident tile: RGBA8 plus a full mip chain (4/3). */
export const tileTextureBytes = (index: ReliefIndex): number =>
  Math.ceil((index.tileSize * index.tileSize * 4 * 4) / 3);

/** Encoded bytes of one tile in a mode, from the manifest sizes (unknown sizes count as a full tile). */
export function tileTransferBytes(
  index: ReliefIndex,
  tile: ReliefTile,
  mode: ReliefMode,
  size: (path: string) => number | undefined,
): number {
  const paths =
    mode === 'dynamic' && index.layers
      ? [layerPath(index.layers.normal, tile), layerPath(index.layers.ao, tile)]
      : [shadePath(index, tile)];
  return paths.reduce((sum, path) => sum + (size(path) ?? index.tileSize * index.tileSize * 3), 0);
}

export interface LevelChoice {
  level: number;
  tiles: ReliefTile[];
  /** True when the budget forced a coarser level than the contract's. */
  coarsened: boolean;
}

/**
 * The level and tiles for a view: the contract's level, or the next coarser one while the visible tiles
 * exceed the texture or transfer budget. The coarsest level is used even when it is over budget (its
 * whole pyramid is small).
 */
export function chooseTiles(
  index: ReliefIndex,
  zoom: number,
  rect: MetreRect,
  mode: ReliefMode,
  budget: ReliefBudget,
  size: (path: string) => number | undefined,
  previous?: number,
): LevelChoice {
  const preferred = contractLevel(index, zoom, previous);
  const perTile = tileTextureBytes(index);
  for (let level = preferred; level < index.levels.length; level++) {
    const tiles = tilesInRect(index, level, rect);
    const transfer = tiles.reduce(
      (sum, tile) => sum + tileTransferBytes(index, tile, mode, size),
      0,
    );
    const last = level === index.levels.length - 1;
    if (
      last ||
      (tiles.length * perTile <= budget.textureBytes && transfer <= budget.transferBytes)
    ) {
      return { level, tiles, coarsened: level !== preferred };
    }
  }
  return { level: preferred, tiles: [], coarsened: false };
}

/** A tile texture drawn over a part of the map: `rect` lies inside the texture tile's own rectangle. */
export interface ReliefPiece {
  tile: ReliefTile;
  rect: MetreRect;
}

const parentOf = ({ level, tx, ty }: ReliefTile): ReliefTile => ({
  level: level + 1,
  tx: Math.floor(tx / 2),
  ty: Math.floor(ty / 2),
});

/**
 * What to draw while tiles load: each wanted tile that is ready draws itself. A missing one borrows the
 * nearest ready coarser ancestor, clipped to its own rectangle, or else its ready finer descendants
 * (each over its own rectangle). Pieces never overlap, because the relief multiplies the map colours.
 */
export function displayPieces(
  index: ReliefIndex,
  wanted: readonly ReliefTile[],
  ready: (tile: ReliefTile) => boolean,
): ReliefPiece[] {
  const pieces: ReliefPiece[] = [];
  const descend = (tile: ReliefTile, depth: number) => {
    if (tile.level === 0 || depth > 2) return;
    const level = tile.level - 1;
    for (const dx of [0, 1]) {
      for (const dy of [0, 1]) {
        const child = { level, tx: tile.tx * 2 + dx, ty: tile.ty * 2 + dy };
        if (!index.levels[level].tiles.has(`${child.tx}_${child.ty}`)) continue;
        if (ready(child)) pieces.push({ tile: child, rect: tileRect(index, child) });
        else descend(child, depth + 1);
      }
    }
  };
  for (const tile of wanted) {
    const rect = tileRect(index, tile);
    if (ready(tile)) {
      pieces.push({ tile, rect });
      continue;
    }
    let ancestor = tile;
    let found: ReliefTile | undefined;
    while (ancestor.level + 1 < index.levels.length) {
      ancestor = parentOf(ancestor);
      if (!index.levels[ancestor.level].tiles.has(`${ancestor.tx}_${ancestor.ty}`)) break;
      if (ready(ancestor)) {
        found = ancestor;
        break;
      }
    }
    if (found) pieces.push({ tile: found, rect });
    else descend(tile, 0);
  }
  return pieces;
}
