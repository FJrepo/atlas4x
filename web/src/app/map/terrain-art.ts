/**
 * Terrain art for the Terrain lens: which atlas cell each tile shows (base art per terrain class,
 * trees by forest share, settlements by built-up share), the tier choice for the baked atlases
 * rendered by `tools/terrain-art` (Blender), and the procedural atlas drawn in code that stands in
 * until they arrive or when they cannot be loaded.
 */

import {
  ART_FULL_ZOOM,
  ART_MIN_ZOOM,
  DETAIL_FULL_ZOOM,
  DETAIL_MIN_ZOOM,
  SETTLEMENT_LEVELS,
  TREE_LEVELS,
  treeLevel,
  settlementLevel,
} from './terrain-detail';

import { drawBase } from './terrain-base-art';
import { drawSettlement, drawTrees } from './terrain-detail-art';
import { hexPath, type Context } from './terrain-drawing';

export {
  ART_FULL_ZOOM,
  ART_MIN_ZOOM,
  DETAIL_FULL_ZOOM,
  DETAIL_MIN_ZOOM,
  SETTLEMENT_LEVELS,
  TREE_LEVELS,
  treeLevel,
  settlementLevel,
};

/** Fogged neighbour tiles keep only faint base art. */
export const FOG_ART_ALPHA = 0.32;

export const TERRAIN_CLASSES = [
  'water',
  'glacier',
  'mountains',
  'hills',
  'valley',
  'plains',
  'grassland',
] as const;
export type TerrainClass = (typeof TERRAIN_CLASSES)[number];
export const VARIANTS = 3;
export const TREE_VARIANTS = 2;
export const SETTLEMENT_VARIANTS = 3;

export interface ArtDetail {
  /** Opacity of the base art (0 hides it). */
  base: number;
  /** Opacity of trees and settlements (0 hides them). */
  detail: number;
}

const ramp = (zoom: number, from: number, to: number) =>
  Math.max(0, Math.min(1, (zoom - from) / (to - from)));

/** Detail by zoom: icons only when hexes are large enough to read them. */
export function artDetail(zoom: number): ArtDetail {
  if (!Number.isFinite(zoom)) return { base: 0, detail: 0 };
  return {
    base: ramp(zoom, ART_MIN_ZOOM, ART_FULL_ZOOM),
    detail: ramp(zoom, DETAIL_MIN_ZOOM, DETAIL_FULL_ZOOM),
  };
}

/** A stable per-tile variant, so neighbouring mountains do not repeat the same peaks. */
export function variantOf(q: number, r: number): number {
  const hash = Math.imul(q, 73_856_093) ^ Math.imul(r, 19_349_663);
  return ((hash % VARIANTS) + VARIANTS) % VARIANTS;
}

// Cell numbering, shared by the baked atlases (`tools/terrain-art`, keyed by `cellKey`) and the
// procedural fallback: base cells first (class-major), then conifer and broadleaf trees
// (level-major), then settlements.
const BASE_CELLS = TERRAIN_CLASSES.length * VARIANTS;
const TREE_CELLS = TREE_LEVELS.length * TREE_VARIANTS;
const CONIFER_CELL = BASE_CELLS;
const BROADLEAF_CELL = CONIFER_CELL + TREE_CELLS;
const SETTLEMENT_CELL = BROADLEAF_CELL + TREE_CELLS;
export const ART_CELLS = SETTLEMENT_CELL + SETTLEMENT_LEVELS.length * SETTLEMENT_VARIANTS;

/** Atlas groups: the baked art has one texture per group and tier. */
export const ART_GROUPS = ['ground', 'relief', 'trees', 'settlements'] as const;
export type ArtGroup = (typeof ART_GROUPS)[number];
const RELIEF = new Set<TerrainClass>(['glacier', 'mountains', 'hills']);

/** Manifest key of a cell: `mountains-1`, `conifer-2-0`, `settlement-3-2`. */
export function cellKey(cell: number): string {
  if (cell < BASE_CELLS) {
    return `${TERRAIN_CLASSES[Math.floor(cell / VARIANTS)]}-${cell % VARIANTS}`;
  }
  if (cell < SETTLEMENT_CELL) {
    const kind = cell < BROADLEAF_CELL ? 'conifer' : 'broadleaf';
    const index = (cell - CONIFER_CELL) % TREE_CELLS;
    return `${kind}-${Math.floor(index / TREE_VARIANTS) + 1}-${index % TREE_VARIANTS}`;
  }
  const index = cell - SETTLEMENT_CELL;
  return `settlement-${Math.floor(index / SETTLEMENT_VARIANTS) + 1}-${index % SETTLEMENT_VARIANTS}`;
}

export function cellGroup(cell: number): ArtGroup {
  if (cell < BASE_CELLS) {
    return RELIEF.has(TERRAIN_CLASSES[Math.floor(cell / VARIANTS)]) ? 'relief' : 'ground';
  }
  return cell < SETTLEMENT_CELL ? 'trees' : 'settlements';
}

export function baseCell(terrain: unknown, variant: number): number | null {
  const index = TERRAIN_CLASSES.indexOf(terrain as TerrainClass);
  return index < 0 ? null : index * VARIANTS + (variant % VARIANTS);
}

const CONIFER_CLASSES = new Set<unknown>(['mountains', 'valley', 'glacier']);

export interface TileArt {
  base: number | null;
  trees: number | null;
  settlement: number | null;
}

/** The atlas cells drawn on one tile. */
export function tileArt(
  terrain: unknown,
  variant: number,
  forestShare?: unknown,
  builtShare?: unknown,
): TileArt {
  const base = baseCell(terrain, variant);
  if (base === null || terrain === 'water' || terrain === 'glacier') {
    return { base, trees: null, settlement: null };
  }
  const settlement = settlementLevel(builtShare);
  // Dense settlements leave room for a few trees at most.
  const trees = settlement >= 2 ? Math.min(1, treeLevel(forestShare)) : treeLevel(forestShare);
  const kind = CONIFER_CLASSES.has(terrain) ? CONIFER_CELL : BROADLEAF_CELL;
  return {
    base,
    trees: trees ? kind + (trees - 1) * TREE_VARIANTS + (variant % TREE_VARIANTS) : null,
    settlement: settlement
      ? SETTLEMENT_CELL + (settlement - 1) * SETTLEMENT_VARIANTS + (variant % SETTLEMENT_VARIANTS)
      : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Baked atlases: tier choice. A tier is the atlas resolution in texels per hex width.

/** A cell may be magnified this much before the next larger tier is used. */
export const TIER_MAGNIFY = 1.3;
/** Switching back to a smaller tier waits until it covers the hex with this margin. */
export const TIER_SHRINK = 1.05;
/** Texture budget for the baked terrain art (bytes, with mipmaps). */
export const ART_TEXTURE_BUDGET = 24 * 1024 * 1024;

/**
 * The tier for a hex of `hexPx` device pixels: the smallest tier that is magnified at most
 * TIER_MAGNIFY times, else the largest. With `current`, a smaller tier is chosen only once it
 * covers the hex with some margin, so zooming around a threshold does not flip-flop.
 */
export function pickTier(tiers: readonly number[], hexPx: number, current?: number): number {
  const sorted = [...tiers].sort((a, b) => a - b);
  const wanted = sorted.find((tier) => tier * TIER_MAGNIFY >= hexPx) ?? sorted[sorted.length - 1];
  if (current === undefined || wanted >= current || !sorted.includes(current)) return wanted;
  return wanted >= hexPx * TIER_SHRINK ? wanted : current;
}

/**
 * Lowers tiers one step at a time until the textures fit the budget, in the order ground,
 * relief, trees, settlements, so settlements keep their resolution longest.
 */
export function fitBudget(
  wanted: ReadonlyMap<ArtGroup, number>,
  tiers: (group: ArtGroup) => readonly number[],
  bytes: (group: ArtGroup, tier: number) => number,
  budget = ART_TEXTURE_BUDGET,
): Map<ArtGroup, number> {
  const chosen = new Map(wanted);
  const total = () => [...chosen].reduce((sum, [group, tier]) => sum + bytes(group, tier), 0);
  let lowered = true;
  while (lowered && total() > budget) {
    lowered = false;
    for (const group of ART_GROUPS) {
      if (total() <= budget) break;
      const options = [...tiers(group)].sort((a, b) => a - b);
      const index = options.indexOf(chosen.get(group) ?? options[0]);
      if (index > 0) {
        chosen.set(group, options[index - 1]);
        lowered = true;
      }
    }
  }
  return chosen;
}

// ---------------------------------------------------------------------------------------------
// Procedural fallback atlas: the instant placeholder until the baked atlases arrive, and the art
// when they cannot be loaded. One cell per class variant, tree level and settlement level; tree
// and settlement variants share their level's cell.

const PROC_CONIFER = BASE_CELLS;
const PROC_BROADLEAF = PROC_CONIFER + TREE_LEVELS.length;
const PROC_SETTLEMENT = PROC_BROADLEAF + TREE_LEVELS.length;
export const ATLAS_CELLS = PROC_SETTLEMENT + SETTLEMENT_LEVELS.length;
export const ATLAS_COLUMNS = 8;
export const ATLAS_ROWS = Math.ceil(ATLAS_CELLS / ATLAS_COLUMNS);
/** Inner cell width and padding in texels; the height follows the pointy-top hex. */
export const CELL_WIDTH = 120;
export const CELL_HEIGHT = Math.round((CELL_WIDTH * 2) / Math.sqrt(3));
export const CELL_PAD = 6;
export const ATLAS_WIDTH = ATLAS_COLUMNS * (CELL_WIDTH + 2 * CELL_PAD);
export const ATLAS_HEIGHT = ATLAS_ROWS * (CELL_HEIGHT + 2 * CELL_PAD);

/** The procedural atlas cell that stands in for a cell. */
export function proceduralCell(cell: number): number {
  if (cell < BASE_CELLS) return cell;
  if (cell < SETTLEMENT_CELL) {
    const base = cell < BROADLEAF_CELL ? PROC_CONIFER : PROC_BROADLEAF;
    return base + Math.floor(((cell - CONIFER_CELL) % TREE_CELLS) / TREE_VARIANTS);
  }
  return PROC_SETTLEMENT + Math.floor((cell - SETTLEMENT_CELL) / SETTLEMENT_VARIANTS);
}

/** Texel rectangle of a procedural cell's inner area (left, top, width, height). */
export function cellRect(cell: number): [number, number, number, number] {
  const column = cell % ATLAS_COLUMNS;
  const row = Math.floor(cell / ATLAS_COLUMNS);
  return [
    column * (CELL_WIDTH + 2 * CELL_PAD) + CELL_PAD,
    row * (CELL_HEIGHT + 2 * CELL_PAD) + CELL_PAD,
    CELL_WIDTH,
    CELL_HEIGHT,
  ];
}

// ---------------------------------------------------------------------------------------------
// Drawing. Coordinates inside a cell are normalised: x in [-0.5, 0.5] (west → east), y in
// [-h, h] (north → south) with h = 1/√3, the pointy-top hex of width 1.

/** Draws every procedural cell into the given 2D context of size ATLAS_WIDTH × ATLAS_HEIGHT. */
export function drawAtlas(context: Context): void {
  context.clearRect(0, 0, ATLAS_WIDTH, ATLAS_HEIGHT);
  const cell = (index: number, draw: () => void) => {
    const [left, top, width, height] = cellRect(index);
    context.save();
    context.translate(left + width / 2, top + height / 2);
    context.scale(width, width);
    hexPath(context, 0.012);
    context.clip();
    draw();
    context.restore();
  };
  TERRAIN_CLASSES.forEach((terrain, index) => {
    for (let variant = 0; variant < VARIANTS; variant++) {
      cell(index * VARIANTS + variant, () => drawBase(context, terrain, variant, index));
    }
  });
  for (let amount = 1; amount <= TREE_LEVELS.length; amount++) {
    cell(PROC_CONIFER + amount - 1, () => drawTrees(context, 'conifer', amount));
    cell(PROC_BROADLEAF + amount - 1, () => drawTrees(context, 'broadleaf', amount));
  }
  for (let amount = 1; amount <= SETTLEMENT_LEVELS.length; amount++) {
    cell(PROC_SETTLEMENT + amount - 1, () => drawSettlement(context, amount));
  }
}
