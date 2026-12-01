import { ART_PREFETCH_ZOOM } from './terrain-detail';
import {
  CanvasSource,
  Container,
  type Geometry,
  Graphics,
  ImageSource,
  Mesh,
  Polygon,
  Texture,
  type TextureSource,
} from 'pixi.js';
import { center, ROW_SPACING, tileKey, WIDTH } from '../core/grid/grid';
import type { LakeFeature, MetricValue } from '../core/release/release';
import { ReleaseError } from '../core/release/release-error';
import { isTransientFetch, isTransientStatus, retryFetch } from '../core/release/retry-fetch';
import { scheduleIdle } from './idle-task';
import { indexedGeometry } from './indexed-geometry';
import {
  ART_GROUPS,
  ART_MIN_ZOOM,
  ART_TEXTURE_BUDGET,
  artDetail,
  ATLAS_HEIGHT,
  ATLAS_WIDTH,
  baseCell,
  cellGroup,
  cellKey,
  drawAtlas,
  fitBudget,
  FOG_ART_ALPHA,
  pickTier,
  tileArt,
  variantOf,
  type ArtGroup,
} from './terrain-art';
import {
  ART_ASSET_DIR,
  atlasBytes,
  bakedQuad,
  groupTiers,
  loadArtManifest,
  loadArtPlacement,
  type ArtPlacement,
  pageBytes,
  proceduralQuad,
  type ArtManifest,
  type CellQuad,
} from './terrain-art-atlas';
import { polygonTouchesBox } from './overlap-geometry';
import type { ScreenArea } from './place-labels';
import { mapPoint } from './camera-transform';

interface Quad {
  tile: number;
  cell: number | string;
  fallback?: number;
  block?: BlockPlacement;
}

interface BlockPlacement {
  x: number;
  y: number;
  scale: number;
}

interface DrawnBuilding {
  quad: CellQuad;
  id?: string;
  block?: BlockPlacement;
}

// The ordinary street rows taper into the north and south tips of the pointy hex.
function cityBlocks(cell: string, variant: number): Omit<Quad, 'tile'>[] {
  const dense = cell.startsWith('gruenderzeit-');
  if (!dense && cell !== 'housing-estate-1') return [];
  const blocks = dense
    ? [
        [-0.16, -0.285],
        [0.16, -0.27],
        [-0.16, 0.275],
        [0.16, 0.285],
      ]
    : [
        [-0.12, -0.28],
        [0.13, 0.28],
      ];
  return blocks.map(([x, y], i) => ({
    cell: `settlement-${dense ? 2 : 1}-${(variant + i) % 3}`,
    block: { x, y, scale: dense ? 0.34 : 0.29 },
  }));
}

type Layer = 'fog' | 'base' | 'detail';
const LAYER_ORDER: Record<Layer, number> = { fog: 0, base: 1, detail: 2 };
const GROUP_ORDER: Record<ArtGroup, number> = {
  ground: 0,
  relief: 0.1,
  trees: 0,
  settlements: 0.1,
};
const GROUP_LAYERS: Record<ArtGroup, Layer[]> = {
  ground: ['fog', 'base'],
  relief: ['fog', 'base'],
  trees: ['detail'],
  settlements: ['detail'],
};

/** What the terrain art draws with, for tests and the benchmark. */
export interface TerrainArtStatus {
  /** `baked`: every group from the Blender atlases; `procedural`: the drawn placeholder; `mixed`. */
  source: 'none' | 'procedural' | 'mixed' | 'baked';
  /** Active baked tier per group (texels per hex width), null while procedural. */
  tiers: Record<ArtGroup, number | null>;
  /** A baked atlas fetch failed (the art drawn before stays). */
  failed: boolean;
  /** GPU bytes of the art textures (with mipmaps). */
  textureBytes: number;
  /** Rendered frames on which the art should show but had no meshes (a swap must never cause one). */
  blankFrames: number;
  /** Times a group switched texture (placeholder to baked, or tier to tier). */
  swaps: number;
  /** Counts of resolved regional/industry choices, independent of viewport and theme. */
  settlementSlots?: Readonly<Record<string, number>>;
}

class ArtMesh extends Mesh<Geometry> {
  readonly payload: { positions: Float32Array; uvs: Float32Array; indices: Uint32Array };

  constructor(
    quads: readonly { tile: number; quad: CellQuad }[],
    q: Int32Array,
    r: Int32Array,
    texture: Texture,
  ) {
    const positions = new Float32Array(quads.length * 8);
    const uvs = new Float32Array(quads.length * 8);
    const indices = new Uint32Array(quads.length * 6);
    quads.forEach(({ tile, quad }, index) => {
      const [x, y] = mapPoint(...center(q[tile], r[tile]));
      const { x0, y0, x1, y1, u0, v0, u1, v1 } = quad;
      positions.set([x + x0, y + y0, x + x1, y + y0, x + x1, y + y1, x + x0, y + y1], index * 8);
      uvs.set([u0, v0, u1, v0, u1, v1, u0, v1], index * 8);
      const base = index * 4;
      indices.set([base, base + 1, base + 2, base, base + 2, base + 3], index * 6);
    });
    super({ geometry: indexedGeometry(positions, indices, uvs), texture, eventMode: 'none' });
    this.payload = { positions, uvs, indices };
  }

  override destroy(): void {
    const geometry = this.geometry;
    super.destroy();
    geometry.destroy(true);
  }
}

async function loadAtlasImage(url: string, label: string, mipmaps: boolean): Promise<Texture> {
  const response = await fetch(url, { priority: 'low' });
  if (!response.ok)
    throw new ReleaseError(
      'fetch',
      `Terrain art ${label}: HTTP ${response.status}`,
      isTransientStatus(response.status),
    );
  // The PNGs hold straight alpha. WebGL ignores UNPACK_PREMULTIPLY_ALPHA for ImageBitmaps, so the
  // bitmap is premultiplied while decoding; blending and mipmaps expect premultiplied texels.
  const bitmap = await createImageBitmap(await response.blob(), {
    premultiplyAlpha: 'premultiply',
  });
  const source = new ImageSource({
    resource: bitmap,
    alphaMode: 'premultiplied-alpha',
    autoGenerateMipmaps: mipmaps,
    scaleMode: 'linear',
    label,
  });
  source.once('destroy', () => bitmap.close());
  return new Texture({ source });
}

const textureKey = (group: ArtGroup, tier: number, page: number) => `${group}:${tier}:${page}`;
const textureBytes = ({ source }: Texture) =>
  pageBytes(source.width, source.height, source.autoGenerateMipmaps);
const PROCEDURAL_BYTES = pageBytes(ATLAS_WIDTH, ATLAS_HEIGHT, true);

/**
 * Terrain art above the tile fills: faint base art on fogged neighbours, base art on full tiles, then
 * trees and settlements. The art comes from the baked Blender atlases (per group and tier, picked by
 * the hex size on screen within a texture budget); until they arrive, or if they cannot be loaded,
 * the procedural atlas drawn in code stands in, and every swap happens between two frames.
 */
export class PixiTerrainArt extends Container<ArtMesh | Graphics> {
  private readonly lakes = new Graphics({ eventMode: 'none', zIndex: 1.2 });
  private readonly lakePatches = new Map<number, Polygon[]>();
  private procedural?: Texture;
  private manifest?: ArtManifest;
  private manifestRequested = false;
  private readonly baked = new Map<string, Texture>();
  /** Decoded pages waiting for a complete tier and room in the GPU budget. */
  private readonly pending = new Map<string, Texture>();
  private readonly uploaded = new Set<string>();
  private cancelActivation?: () => void;
  private allowUpgrade = true;
  private readonly loading = new Set<string>();
  private readonly active = new Map<ArtGroup, number>();
  private wanted = new Map<ArtGroup, number>();
  /** Meshes by `layer:group:page`. */
  private readonly meshes = new Map<string, ArtMesh>();
  private input?: {
    q: Int32Array;
    r: Int32Array;
    terrain: readonly MetricValue[];
    fogTiles: readonly boolean[];
    forest?: readonly MetricValue[];
    built?: readonly MetricValue[];
    slots?: ReadonlyMap<number, string | null>;
  };
  /** Settlement meshes form their own pass between transport and river ink. */
  readonly settlements = new Container({ eventMode: 'none', visible: false, zIndex: 3.25 });
  private readonly settlementTiles = new Map<string, DrawnBuilding[]>();
  private placement?: Record<string, ArtPlacement>;
  private placementRequested = false;
  private slotCounts?: Readonly<Record<string, number>>;
  private built = false;
  private detailBuilt = false;
  private failed = false;
  private manifestRetryAt = 0;
  private readonly pageRetryAt = new Map<string, number>();
  private destroyedArt = false;
  private blankFrames = 0;
  private swaps = 0;
  /** Faint base art on fogged neighbour tiles (off on software renderers). */
  fogArt = true;
  private enabled = false;
  private zoom = 0;
  private resolution = 1;

  /**
   * @param changed called when the art changed outside a frame (an atlas arrived)
   * @param upload uploads a texture to the GPU ahead of its first use (in idle time)
   * @param loadImage decodes an atlas page before it can be uploaded
   */
  constructor(
    private readonly changed: () => void = () => undefined,
    private readonly upload: (source: TextureSource) => void = () => undefined,
    private readonly loadImage = loadAtlasImage,
  ) {
    super({ eventMode: 'none', visible: false, sortableChildren: true });
    this.addChild(this.lakes);
  }

  /** Tile data for the art. Detail columns may arrive later. */
  setTiles(
    q: Int32Array,
    r: Int32Array,
    terrain: readonly MetricValue[],
    fogTiles: readonly boolean[],
    lakes?: ReadonlyMap<number, readonly LakeFeature[]>,
  ): void {
    this.input = { q, r, terrain, fogTiles };
    this.slotCounts = undefined;
    this.drawLakes(lakes);
    this.invalidate();
  }

  /** Trees and settlements: only the detail meshes are rebuilt when these columns arrive. */
  setDetail(
    forest?: readonly MetricValue[],
    built?: readonly MetricValue[],
    slots?: ReadonlyMap<number, string | null>,
  ): void {
    if (!this.input) return;
    this.input = { ...this.input, forest, built, slots };
    this.slotCounts = undefined;
    if (slots) {
      const counts: Record<string, number> = {};
      for (const cell of slots.values()) if (cell) counts[cell] = (counts[cell] ?? 0) + 1;
      this.slotCounts = counts;
    }
    this.removeMeshes('detail:');
    this.detailBuilt = false;
    this.update(this.zoom);
  }

  get hasDetail(): boolean {
    return !!this.input?.forest;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.update(this.zoom);
  }

  /** Shows the layers that are readable at this zoom. Returns true when anything changed. */
  update(zoom: number, resolution = this.resolution, allowUpgrade = this.allowUpgrade): boolean {
    this.zoom = zoom;
    this.resolution = resolution;
    this.allowUpgrade = allowUpgrade;
    const { base, detail } = artDetail(zoom);
    this.requestBaked();
    const visible = this.enabled && !!this.input && base > 0;
    const changed = visible !== this.visible || (visible && base !== this.alpha);
    this.visible = visible;
    this.settlements.visible = visible && detail > 0;
    if (!visible) return changed;
    if (!this.built) this.build();
    if (!this.detailBuilt && detail > 0) this.buildDetail();
    this.alpha = base;
    if (this.settlements.visible && !this.placementRequested) {
      this.placementRequested = true;
      void loadArtPlacement(document.baseURI)
        .then((placement) => {
          if (this.destroyedArt) return;
          this.placement = placement;
          this.changed();
        })
        .catch(() => undefined); // The drawn atlas rectangles remain a conservative fallback.
    }
    this.lakes.alpha = detail;
    this.lakes.visible = detail > 0;
    // Keep trees and blocks subordinate to regional labels, restoring full opacity at close zoom.
    const detailAlpha = detail * (0.64 + 0.36 * Math.max(0, Math.min(1, (zoom - 50) / 40)));
    for (const [key, mesh] of this.meshes) {
      if (key.startsWith('detail:')) {
        mesh.visible = detail > 0;
        mesh.alpha = detailAlpha;
      } else if (key.startsWith('fog:')) mesh.alpha = FOG_ART_ALPHA;
    }
    return true;
  }

  get hasSettlements(): boolean {
    return this.settlements.visible && this.settlementTiles.size > 0;
  }

  /** Query the visible settlement silhouettes in hex units, including neighbouring tile overhang. */
  settlementIntersects(box: ScreenArea, footprint = false): boolean {
    if (!this.hasSettlements) return false;
    const rowHeight = ROW_SPACING / WIDTH;
    for (let r = Math.ceil(-box.bottom / rowHeight - 1); r <= -box.top / rowHeight + 1; r++) {
      const y = -r * rowHeight;
      for (let q = Math.ceil(box.left - r / 2 - 1); q <= box.right - r / 2 + 1; q++) {
        const buildings = this.settlementTiles.get(tileKey(q, r));
        if (!buildings) continue;
        for (const { quad, id, block } of buildings) {
          const x = q + r / 2 + (block?.x ?? 0);
          const cy = y + (block?.y ?? 0);
          const scale = block?.scale ?? 1;
          const local = {
            left: (box.left - x) / scale,
            right: (box.right - x) / scale,
            top: (box.top - cy) / scale,
            bottom: (box.bottom - cy) / scale,
          };
          if (
            local.right < quad.x0 ||
            local.left > quad.x1 ||
            local.top > quad.y1 ||
            local.bottom < quad.y0
          )
            continue;
          const placement = id ? this.placement?.[id] : undefined;
          if (!placement) return true;
          if (polygonTouchesBox(placement.groundFootprint, local)) return true;
          if (!footprint && polygonTouchesBox(placement.silhouette, local)) return true;
        }
      }
    }
    return false;
  }

  private drawLakes(lakes?: ReadonlyMap<number, readonly LakeFeature[]>): void {
    const { q, r, terrain, fogTiles } = this.input!;
    this.lakes.clear();
    this.lakePatches.clear();
    for (const [tile, features] of lakes ?? []) {
      if (fogTiles[tile] || terrain[tile] === 'water') continue;
      const [x, y] = mapPoint(...center(q[tile], r[tile]));
      // The release reports area per tile. Illustrate each fragment inside that tile.
      const sizes = features.map(({ areaKm2 }) =>
        Math.min(0.36, Math.sqrt(areaKm2 / (25 * Math.PI))),
      );
      const width = sizes.reduce((sum, size) => sum + 2.15 * size, 0);
      const scale = Math.min(1, 0.82 / width);
      let left = x - (width * scale) / 2;
      const patches: Polygon[] = [];
      for (const size of sizes) {
        const radius = size * scale;
        patches.push(this.drawLakePatch(left + radius, y, radius));
        left += 2.15 * radius;
      }
      this.lakePatches.set(tile, patches);
    }
  }

  lakeAt(tile: number, x: number, y: number): boolean {
    return (
      this.visible && (this.lakePatches.get(tile)?.some((patch) => patch.contains(x, y)) ?? false)
    );
  }

  private drawLakePatch(x: number, y: number, size: number): Polygon {
    const shore = [
      [-1, -0.1],
      [-0.66, -0.75],
      [0.24, -0.87],
      [0.9, -0.52],
      [1.1, 0.19],
      [0.55, 0.8],
      [-0.37, 0.71],
    ];
    const patch = new Polygon(shore.flatMap(([dx, dy]) => [x + dx * size, y + dy * size]));
    this.lakes.poly(patch.points).fill(0x327ca8).stroke({ color: 0x244a59, width: 0.01 });
    if (size < 0.075) return patch;
    this.lakes
      .moveTo(x - 0.52 * size, y + 0.18 * size)
      .lineTo(x - 0.13 * size, y + 0.1 * size)
      .lineTo(x + 0.32 * size, y + 0.15 * size)
      .moveTo(x + 0.04 * size, y - 0.27 * size)
      .lineTo(x + 0.54 * size, y - 0.31 * size)
      .stroke({ color: 0xa3d6da, width: 0.009, alpha: 0.68 });
    return patch;
  }

  /** Counts frames where visible art has no meshes (call after each render). */
  countFrame(): void {
    if (this.visible && this.built && this.input && !this.meshes.size) this.blankFrames++;
  }

  get meshList(): ArtMesh[] {
    return [...this.meshes.values()];
  }

  /** Art texture bytes (RGBA, with mipmaps where generated), for the benchmark counters. */
  get texturePixels(): number {
    let bytes = this.procedural ? PROCEDURAL_BYTES : 0;
    for (const texture of this.baked.values()) bytes += textureBytes(texture);
    for (const key of this.uploaded) bytes += textureBytes(this.pending.get(key)!);
    return bytes;
  }

  get status(): TerrainArtStatus {
    const tiers = Object.fromEntries(
      ART_GROUPS.map((group) => [group, this.active.get(group) ?? null]),
    ) as Record<ArtGroup, number | null>;
    const baked = ART_GROUPS.filter((group) => this.active.has(group)).length;
    return {
      source: !this.built
        ? 'none'
        : baked === ART_GROUPS.length
          ? 'baked'
          : baked
            ? 'mixed'
            : 'procedural',
      tiers,
      failed: this.failed,
      textureBytes: this.texturePixels,
      blankFrames: this.blankFrames,
      swaps: this.swaps,
      settlementSlots: this.slotCounts,
    };
  }

  // -- baked atlases --------------------------------------------------------------------------------

  /** Requests the tier each group wants at this zoom (within the texture budget). */
  private requestBaked(): void {
    if (this.failed || this.destroyedArt) return;
    if (!this.enabled || this.zoom < ART_PREFETCH_ZOOM) {
      this.wanted.clear();
      this.discardUnwantedPages();
      return;
    }
    const manifest = this.manifest;
    if (!manifest) {
      if (!this.manifestRequested && performance.now() >= this.manifestRetryAt) this.loadManifest();
      return;
    }
    // The manifest can start at the approach threshold during a gesture.
    // Choose the pages at the settled zoom to avoid fetching successive tiers.
    if (!this.allowUpgrade) return;
    const hexPx = Math.max(this.zoom, ART_MIN_ZOOM) * this.resolution;
    const wanted = new Map<ArtGroup, number>();
    for (const group of ART_GROUPS) {
      const tiers = groupTiers(manifest, group);
      wanted.set(group, pickTier(tiers, hexPx, this.active.get(group)));
    }
    const chosen = fitBudget(
      wanted,
      (group) => groupTiers(manifest, group),
      (group, tier) => atlasBytes(manifest, group, tier),
    );
    if ([...chosen].some(([group, tier]) => this.wanted.get(group) !== tier)) {
      this.wanted = chosen;
      this.discardUnwantedPages();
    }
    this.scheduleActivation(manifest);
    for (const [group, tier] of this.wanted) {
      if (this.active.get(group) === tier) continue;
      manifest.groups[group][String(tier)].pages.forEach((_, page) => {
        if (!this.pending.has(textureKey(group, tier, page))) {
          this.loadPage(manifest, group, tier, page);
        }
      });
    }
  }

  private discardUnwantedPages(): void {
    for (const [key, texture] of this.pending) {
      const [group, tier] = key.split(':');
      if (this.wanted.get(group as ArtGroup) === Number(tier)) continue;
      this.pending.delete(key);
      this.uploaded.delete(key);
      texture.destroy(true);
    }
  }

  private loadManifest(): void {
    this.manifestRequested = true;
    void loadArtManifest(document.baseURI)
      .then((manifest) => {
        if (this.destroyedArt) return;
        this.manifest = manifest;
        this.requestBaked();
      })
      .catch((error: unknown) => {
        // The procedural art stays while the baked manifest is unavailable.
        if (isTransientFetch(error)) {
          this.manifestRequested = false;
          this.manifestRetryAt = performance.now() + 1500;
        } else this.failed = true;
      });
  }

  private loadPage(manifest: ArtManifest, group: ArtGroup, tier: number, page: number): void {
    const key = textureKey(group, tier, page);
    if (this.loading.has(key) || performance.now() < (this.pageRetryAt.get(key) ?? 0)) return;
    this.loading.add(key);
    const atlas = manifest.groups[group][String(tier)];
    const url = new URL(ART_ASSET_DIR + atlas.pages[page].image, document.baseURI).href;
    void retryFetch(() => this.loadImage(url, `terrain-${group}-${tier}-${page}`, atlas.mipmaps))
      .then((texture) => {
        this.pageRetryAt.delete(key);
        if (this.destroyedArt) {
          texture.destroy(true);
          return;
        }
        this.loading.delete(key);
        if (this.failed || this.wanted.get(group) !== tier) {
          texture.destroy(true);
          return;
        }
        this.pending.set(key, texture);
        this.scheduleActivation(manifest);
      })
      .catch((error: unknown) => {
        this.loading.delete(key);
        if (this.destroyedArt || this.wanted.get(group) !== tier) return;
        if (isTransientFetch(error)) {
          this.pageRetryAt.set(key, performance.now() + 1500);
          return;
        }
        this.failed = true;
        this.wanted.clear();
        this.discardUnwantedPages();
      });
  }

  private scheduleActivation(manifest: ArtManifest): void {
    if (this.cancelActivation || !this.pending.size) return;
    const frame = requestAnimationFrame(() => {
      this.cancelActivation = scheduleIdle(() => {
        this.cancelActivation = undefined;
        if (this.activatePage(manifest)) this.scheduleActivation(manifest);
      }, 500);
    });
    this.cancelActivation = () => cancelAnimationFrame(frame);
  }

  /** Upload one page per frame. Keep drawing the previous tier until its replacement is ready. */
  private activatePage(manifest: ArtManifest): boolean {
    if (this.destroyedArt || this.failed || !this.allowUpgrade) return false;
    const resident = this.texturePixels;
    const groups = [...this.wanted].map(([group, tier]) => {
      const previous = this.active.get(group);
      const freed = previous === undefined ? 0 : atlasBytes(manifest, group, previous);
      return { group, tier, growth: atlasBytes(manifest, group, tier) - freed, freed };
    });
    groups.sort((a, b) => a.growth - b.growth);
    for (const { group, tier, freed } of groups) {
      if (this.active.get(group) === tier) continue;
      const keys = manifest.groups[group][String(tier)].pages.map((_, page) =>
        textureKey(group, tier, page),
      );
      if (!keys.every((key) => this.pending.has(key))) continue;
      const remaining = keys.filter((key) => !this.uploaded.has(key));
      // Stage smaller pages first so the largest can use the old tier's space when swapping.
      remaining.sort(
        (a, b) => textureBytes(this.pending.get(a)!) - textureBytes(this.pending.get(b)!),
      );
      const key = remaining[0];
      const texture = this.pending.get(key)!;
      const finalPage = remaining.length === 1;
      const freesProcedural =
        finalPage &&
        this.procedural &&
        ART_GROUPS.every((other) => other === group || this.active.has(other));
      const released = finalPage ? freed + (freesProcedural ? PROCEDURAL_BYTES : 0) : 0;
      if (resident + textureBytes(texture) - released > ART_TEXTURE_BUDGET) continue;
      if (finalPage) {
        for (const key of keys) {
          this.baked.set(key, this.pending.get(key)!);
          this.pending.delete(key);
          this.uploaded.delete(key);
        }
        this.activate(group, tier);
        if (freesProcedural) {
          this.procedural?.destroy(true);
          this.procedural = undefined;
        }
      } else {
        this.uploaded.add(key);
      }
      this.upload(texture.source);
      if (finalPage) {
        this.update(this.zoom); // Reapply layer opacities to the new meshes.
        this.changed();
      }
      return true;
    }
    return false;
  }

  /** Draw a group with its replacement tier, then free its previous pages. */
  private activate(group: ArtGroup, tier: number): void {
    this.active.set(group, tier);
    this.swaps++;
    if (this.input) {
      for (const layer of GROUP_LAYERS[group]) {
        if (layer === 'detail' ? !this.detailBuilt : !this.built) continue;
        const old = [...this.meshes].filter(([key]) => key.startsWith(`${layer}:${group}:`));
        for (const [key] of old) this.meshes.delete(key);
        this.addMeshes(this.quads(layer), layer, group);
        for (const [, mesh] of old) mesh.destroy();
      }
    }
    for (const [key, texture] of this.baked) {
      const [other, otherTier] = key.split(':');
      if (other === group && Number(otherTier) !== tier) {
        texture.destroy(true);
        this.baked.delete(key);
      }
    }
  }

  // -- meshes ---------------------------------------------------------------------------------------

  private invalidate(): void {
    this.removeMeshes('');
    this.built = false;
    this.detailBuilt = false;
    this.update(this.zoom);
  }

  private removeMeshes(prefix: string): void {
    if (prefix === '' || prefix === 'detail:') this.settlementTiles.clear();
    for (const [key, mesh] of this.meshes) {
      if (key.startsWith(prefix)) {
        mesh.destroy();
        this.meshes.delete(key);
      }
    }
  }

  private quads(layer: Layer): Quad[] {
    const input = this.input;
    if (!input) return [];
    const quads: Quad[] = [];
    const { q, r, terrain, fogTiles, forest, built, slots } = input;
    if (layer === 'detail') {
      const trees: Quad[] = [];
      for (let tile = 0; tile < q.length; tile++) {
        if (fogTiles[tile]) continue;
        const art = tileArt(
          terrain[tile],
          variantOf(q[tile], r[tile]),
          forest?.[tile],
          built?.[tile],
        );
        if (art.trees !== null) trees.push({ tile, cell: art.trees });
        const chosen = slots?.get(tile);
        if (chosen) {
          for (const block of cityBlocks(chosen, variantOf(q[tile], r[tile]))) {
            quads.push({ tile, ...block });
          }
          quads.push({ tile, cell: chosen, fallback: art.settlement ?? undefined });
        } else if (art.settlement !== null) quads.push({ tile, cell: art.settlement });
      }
      return [...trees, ...quads];
    }
    if (layer === 'fog' && !this.fogArt) return [];
    for (let tile = 0; tile < q.length; tile++) {
      if (fogTiles[tile] !== (layer === 'fog')) continue;
      const cell = baseCell(terrain[tile], variantOf(q[tile], r[tile]));
      if (cell !== null) quads.push({ tile, cell });
    }
    return quads;
  }

  /** Meshes of one group in one layer: one per atlas page, from the baked tier or the placeholder. */
  private addMeshes(quads: readonly Quad[], layer: Layer, group: ArtGroup): void {
    const input = this.input;
    if (!input) return;
    const tier = this.active.get(group);
    const manifest = this.manifest;
    const baked = tier !== undefined && manifest !== undefined;
    if (group === 'settlements') this.settlementTiles.clear();
    const byPage = new Map<number, { tile: number; quad: CellQuad }[]>();
    for (const { tile, cell, fallback, block } of quads) {
      if ((typeof cell === 'string' ? 'settlements' : cellGroup(cell)) !== group) continue;
      const ordinary = typeof cell === 'number' ? cell : fallback;
      const chosen = baked && bakedQuad(manifest, cell, tier);
      const quad =
        chosen ||
        (ordinary === undefined
          ? null
          : baked
            ? bakedQuad(manifest, ordinary, tier)
            : proceduralQuad(ordinary));
      if (!quad) continue;
      if (group === 'settlements') {
        const drawn = chosen ? cell : ordinary;
        const id =
          baked && drawn !== undefined
            ? typeof drawn === 'string'
              ? drawn
              : cellKey(drawn)
            : undefined;
        const key = tileKey(input.q[tile], input.r[tile]);
        const buildings = this.settlementTiles.get(key);
        if (buildings) buildings.push({ quad, id, block });
        else this.settlementTiles.set(key, [{ quad, id, block }]);
      }
      const list = byPage.get(quad.page) ?? [];
      list.push({
        tile,
        quad: block
          ? {
              ...quad,
              x0: block.x + quad.x0 * block.scale,
              x1: block.x + quad.x1 * block.scale,
              y0: block.y + quad.y0 * block.scale,
              y1: block.y + quad.y1 * block.scale,
            }
          : quad,
      });
      byPage.set(quad.page, list);
    }
    for (const [page, list] of byPage) {
      const texture = baked
        ? this.baked.get(textureKey(group, tier, page))
        : this.proceduralAtlas();
      if (!texture) continue;
      const mesh = new ArtMesh(list, input.q, input.r, texture);
      mesh.zIndex = LAYER_ORDER[layer] + GROUP_ORDER[group];
      if (layer === 'fog') mesh.alpha = FOG_ART_ALPHA;
      (group === 'settlements' ? this.settlements : this).addChild(mesh);
      this.meshes.set(`${layer}:${group}:${page}`, mesh);
    }
  }

  private buildLayer(layer: Layer): void {
    const quads = this.quads(layer);
    for (const group of ART_GROUPS) {
      if (GROUP_LAYERS[group].includes(layer)) this.addMeshes(quads, layer, group);
    }
  }

  /** Base art for full and fogged tiles. */
  private build(): void {
    if (!this.input) return;
    this.buildLayer('fog');
    this.buildLayer('base');
    this.built = true;
  }

  /** Trees, then settlements on top of the canopy, on full tiles once the detail columns are in. */
  private buildDetail(): void {
    if (!this.input?.forest && !this.input?.built) return;
    this.buildLayer('detail');
    this.detailBuilt = true;
  }

  private proceduralAtlas(): Texture {
    if (this.procedural) return this.procedural;
    const canvas = document.createElement('canvas');
    const source = new CanvasSource({
      resource: canvas,
      width: ATLAS_WIDTH,
      height: ATLAS_HEIGHT,
      resolution: 1,
      autoGenerateMipmaps: true,
      scaleMode: 'linear',
    });
    drawAtlas(source.context2D);
    source.update();
    this.procedural = new Texture({ source });
    return this.procedural;
  }

  override destroy(): void {
    this.destroyedArt = true;
    this.cancelActivation?.();
    this.wanted.clear();
    this.discardUnwantedPages();
    this.removeMeshes('');
    this.procedural?.destroy(true);
    this.procedural = undefined;
    for (const texture of this.baked.values()) texture.destroy(true);
    this.baked.clear();
    this.lakes.destroy();
    this.settlements.destroy();
    super.destroy();
  }
}
