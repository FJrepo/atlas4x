/**
 * The baked terrain-art atlases (`src/assets/terrain-art/`, made by `tools/terrain-art/build.py`):
 * manifest checks and the quad of each cell. A quad is the cell's rectangle in hex units around the
 * hex centre (x east, y south; the hex is 1 wide and 2/√3 tall) plus its atlas page and texture
 * coordinates.
 */

import type { Point } from '../core/grid/grid';
import { ReleaseError } from '../core/release/release-error';
import { isTransientStatus, retryFetch } from '../core/release/retry-fetch';
import {
  ART_CELLS,
  ART_GROUPS,
  ATLAS_HEIGHT,
  ATLAS_WIDTH,
  cellGroup,
  cellKey,
  cellRect,
  proceduralCell,
  type ArtGroup,
} from './terrain-art';

const HALF_HEIGHT = 1 / Math.sqrt(3);

/** Where the atlases are served (`angular.json` copies `src/assets/terrain-art/`). */
export const ART_ASSET_DIR = 'assets/terrain-art/';
export const ART_MANIFEST = 'terrain-art.json';

export interface ArtAtlasImage {
  image: string;
  width: number;
  height: number;
  bytes: number;
}

/** One group at one tier: one or more atlas pages (each PNG stays under the repository's 1 MB). */
export interface ArtAtlasTier {
  mipmaps: boolean;
  pages: ArtAtlasImage[];
}

export interface ArtManifest {
  formatVersion: 1;
  groups: Record<ArtGroup, Record<string, ArtAtlasTier>>;
  /** Per cell key and tier: [page, x, y, w, h, offsetX, offsetY] in texels. */
  cells: Record<string, { group: ArtGroup; tiers: Record<string, number[]> }>;
}

const manifests = new Map<string, Promise<ArtManifest>>();

/** Share the validated atlas manifest between the map and the field badge. */
export function loadArtManifest(base: string): Promise<ArtManifest> {
  const url = new URL(ART_ASSET_DIR + ART_MANIFEST, base).href;
  const cached = manifests.get(url);
  if (cached) return cached;
  const pending = retryFetch(async () => {
    const response = await fetch(url);
    if (!response.ok) {
      throw new ReleaseError(
        'fetch',
        `Terrain art manifest: HTTP ${response.status}`,
        isTransientStatus(response.status),
      );
    }
    const manifest: unknown = await response.json();
    if (!isArtManifest(manifest)) throw new Error('Terrain art manifest: unsupported format');
    return manifest;
  }).catch((error: unknown) => {
    manifests.delete(url);
    throw error;
  });
  manifests.set(url, pending);
  return pending;
}

export interface ArtPlacement {
  groundFootprint: Point[];
  silhouette: Point[];
}

export async function loadArtPlacement(base: string): Promise<Record<string, ArtPlacement>> {
  const response = await fetch(new URL(ART_ASSET_DIR + 'terrain-placement.json', base));
  if (!response.ok) throw new Error('Terrain art placement is unavailable');
  const placement = await response.json();
  if (placement?.formatVersion !== 1 || !placement.cells)
    throw new Error('Terrain art placement: unsupported format');
  return placement.cells;
}

export interface CellQuad {
  /** Atlas page of the cell (0 for the procedural atlas). */
  page: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  u0: number;
  v0: number;
  u1: number;
  v1: number;
}

/** A manifest this app can draw: format 1, every cell in its group at every tier of that group. */
export function isArtManifest(value: unknown): value is ArtManifest {
  const manifest = value as ArtManifest | null;
  if (!manifest || manifest.formatVersion !== 1 || !manifest.groups || !manifest.cells)
    return false;
  for (const group of ART_GROUPS) {
    const tiers = manifest.groups[group];
    if (!tiers || !Object.keys(tiers).length) return false;
    if (Object.values(tiers).some((tier) => !tier.pages?.length)) return false;
  }
  for (let cell = 0; cell < ART_CELLS; cell++) {
    const entry = manifest.cells[cellKey(cell)];
    const group = cellGroup(cell);
    if (entry?.group !== group) return false;
    for (const [tier, atlas] of Object.entries(manifest.groups[group])) {
      const rect = entry.tiers[tier];
      if (rect?.length !== 7 || !atlas.pages[rect[0]]) return false;
    }
  }
  return true;
}

/** The tiers (texels per hex width) a group ships, ascending. */
export function groupTiers(manifest: ArtManifest, group: ArtGroup): number[] {
  return Object.keys(manifest.groups[group])
    .map(Number)
    .sort((a, b) => a - b);
}

/** GPU bytes of an atlas page (RGBA, plus a third for the mipmaps). */
export function pageBytes(width: number, height: number, mipmaps: boolean): number {
  return Math.round(width * height * 4 * (mipmaps ? 4 / 3 : 1));
}

/** GPU bytes of a group's atlas pages at a tier. */
export function atlasBytes(manifest: ArtManifest, group: ArtGroup, tier: number): number {
  const atlas = manifest.groups[group][String(tier)];
  if (!atlas) return 0;
  return atlas.pages.reduce(
    (sum, page) => sum + pageBytes(page.width, page.height, atlas.mipmaps),
    0,
  );
}

export function bakedQuad(
  manifest: ArtManifest,
  cell: number | string,
  tier: number,
): CellQuad | null {
  const key = typeof cell === 'string' ? cell : cellKey(cell);
  const group = typeof cell === 'string' ? 'settlements' : cellGroup(cell);
  const atlas = manifest.groups[group][String(tier)];
  const rect = manifest.cells[key]?.tiers[String(tier)];
  if (!atlas || !rect) return null;
  const [page, x, y, w, h, offsetX, offsetY] = rect;
  const { width, height } = atlas.pages[page];
  const x0 = -0.5 + offsetX / tier;
  const y0 = -HALF_HEIGHT + offsetY / tier;
  return {
    page,
    x0,
    y0,
    x1: x0 + w / tier,
    y1: y0 + h / tier,
    u0: x / width,
    v0: y / height,
    u1: (x + w) / width,
    v1: (y + h) / height,
  };
}

/** The procedural atlas covers the whole hex box of every cell. */
export function proceduralQuad(cell: number): CellQuad {
  const [left, top, width, height] = cellRect(proceduralCell(cell));
  return {
    page: 0,
    x0: -0.5,
    y0: -HALF_HEIGHT,
    x1: 0.5,
    y1: HALF_HEIGHT,
    u0: left / ATLAS_WIDTH,
    v0: top / ATLAS_HEIGHT,
    u1: (left + width) / ATLAS_WIDTH,
    v1: (top + height) / ATLAS_HEIGHT,
  };
}
