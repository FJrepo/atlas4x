import { BufferImageSource, Mesh, MeshSimple, Texture, type Geometry } from 'pixi.js';
import { center, neighbours, tileKey, vertices } from '../core/grid/grid';
import type { MetricData, MetricValue, TileIndex } from '../core/release/release';
import { fadeToLattice, fogWeights, MAX_FOG_WEIGHT } from './fog-edge';
import { indexedGeometry } from './indexed-geometry';
import { isHatched, type LensStyle } from './lens-style';
import { LIGHT_THEME, type MapTheme } from './map-theme';
import { hexColor, rgb } from './palette';
import { mapPoint } from './camera-transform';

// Four triangles per hex, in one mesh for the whole map.
const VERTICES_PER_TILE = 6;
const INDICES_PER_TILE = 12;
const offsets = vertices(0, 0).map(([x, y]) => mapPoint(x, y));

const OUTLINE_MIN_ZOOM = 6;
function outlineOpacity(zoom: number): number {
  return Math.max(0, Math.min(1, (zoom - OUTLINE_MIN_ZOOM) / 18));
}
const STRIPE_SIZE = 64;

function stripeTexture(hatch: string): Texture {
  const pixels = new Uint8Array(STRIPE_SIZE * 4);
  const gray = rgb(hatch);
  for (let i = 0; i < 16; i++) pixels.set([...gray, 255], i * 4);
  return new Texture({
    source: new BufferImageSource({
      resource: pixels,
      width: STRIPE_SIZE,
      height: 1,
      addressMode: 'repeat',
      scaleMode: 'linear',
      autoGenerateMipmaps: true,
    }),
  });
}

export class PixiTileSurface {
  mesh?: MeshSimple;
  hatches?: Mesh<Geometry>;
  outlines?: Mesh<Geometry>;
  fogOutlines?: Mesh<Geometry>;
  terrainUnderlay?: Mesh<Geometry>;
  private underlaySource?: BufferImageSource;
  private underlayDirty = true;
  private palette?: { source: BufferImageSource; texture: Texture; resource: Uint8Array };
  private hatchTexture = stripeTexture(LIGHT_THEME.hatch);
  private theme = LIGHT_THEME;
  private readonly retiredPalettes: Texture[] = [];
  private hatchedTiles: number[] = [];
  private q: Int32Array = new Int32Array(0);
  private r: Int32Array = new Int32Array(0);
  private fogTiles: readonly boolean[] = [];
  private fogWeights = new Uint8Array(0);

  get fogWeightBytes(): number {
    return this.fogWeights.byteLength;
  }

  get textureBytes(): number {
    return (
      (this.palette?.resource.byteLength ?? 0) +
      STRIPE_SIZE * 4 +
      (this.underlaySource?.resource.byteLength ?? 0)
    );
  }

  setTiles(tileIndex: TileIndex, zoom: number, fogTiles: readonly boolean[]): void {
    const { q, r } = tileIndex;
    this.q = q;
    this.r = r;
    if (fogTiles.length !== q.length) throw new Error('Fog mask has the wrong length');
    this.fogTiles = fogTiles;
    this.fogWeights = fogWeights(tileIndex, fogTiles);
    this.destroyMesh();
    this.hatchedTiles = [];
    if (!q.length) return;
    const positions = new Float32Array(q.length * VERTICES_PER_TILE * 2);
    const uvs = new Float32Array(positions.length);
    const indices = new Uint32Array(q.length * INDICES_PER_TILE);
    // Each tile always samples its own texel. Lens changes only upload RGBA colours.
    const width = Math.min(1024, q.length);
    const height = Math.ceil(q.length / width);
    for (let tile = 0; tile < q.length; tile++) {
      const [cx, cy] = mapPoint(...center(q[tile], r[tile]));
      const base = tile * VERTICES_PER_TILE;
      const u = ((tile % width) + 0.5) / width;
      const v = (Math.floor(tile / width) + 0.5) / height;
      let write = tile * INDICES_PER_TILE;
      for (let k = 0; k < VERTICES_PER_TILE; k++) {
        const [dx, dy] = offsets[k];
        const offset = (base + k) * 2;
        positions[offset] = cx + dx;
        positions[offset + 1] = cy + dy;
        uvs[offset] = u;
        uvs[offset + 1] = v;
      }
      for (let k = 1; k < 5; k++) {
        indices[write++] = base;
        indices[write++] = base + k;
        indices[write++] = base + k + 1;
      }
    }
    const resource = new Uint8Array(width * height * 4);
    const source = new BufferImageSource({
      resource,
      width,
      height,
      format: 'rgba8unorm',
      scaleMode: 'nearest',
    });
    const texture = new Texture({ source });
    this.palette = { source, texture, resource };
    this.mesh = new MeshSimple({ texture, vertices: positions, uvs, indices, eventMode: 'none' });
    this.mesh.autoUpdate = false;
    const positionBuffer = this.mesh.geometry.getBuffer('aPosition');
    const [inside, outside] = this.outlineIndices(tileIndex);
    const outline = (indices: Uint32Array) =>
      new Mesh({
        geometry: indexedGeometry(positionBuffer, indices, undefined, 'line-list'),
        texture: Texture.WHITE,
        tint: this.theme.outline.color,
        eventMode: 'none',
      });
    this.outlines = outline(inside);
    if (outside.length) this.fogOutlines = outline(outside);
    const stripeUVs = new Float32Array(positions.length);
    for (let i = 0; i < stripeUVs.length; i += 2) {
      const [x, y] = offsets[(i / 2) % VERTICES_PER_TILE];
      stripeUVs[i] = (x + y) / 0.18 + 0.125;
      stripeUVs[i + 1] = 0.5;
    }
    this.hatches = new Mesh({
      geometry: indexedGeometry(positionBuffer, new Uint32Array(0), stripeUVs),
      texture: this.hatchTexture,
      visible: false,
      eventMode: 'none',
    });
    this.zoom(zoom);
  }

  zoom(zoom: number): void {
    const alpha = this.theme.outline.alpha * outlineOpacity(zoom);
    if (this.outlines) {
      this.outlines.alpha = alpha;
      this.outlines.visible = alpha > 0;
    }
    if (this.fogOutlines) {
      this.fogOutlines.alpha = alpha * (this.theme.id === 'light' ? 0.6 : 1);
      this.fogOutlines.visible = alpha > 0;
    }
  }

  setTheme(theme: MapTheme, zoom: number): void {
    this.theme = theme;
    if (this.outlines) {
      this.outlines.tint = theme.outline.color;
    }
    if (this.fogOutlines) this.fogOutlines.tint = theme.outline.color;
    const previous = this.hatchTexture;
    this.hatchTexture = stripeTexture(theme.hatch);
    if (this.hatches) this.hatches.texture = this.hatchTexture;
    previous.destroy(true);
    this.zoom(zoom);
  }

  private outlineIndices({ byKey }: TileIndex): [Uint32Array, Uint32Array] {
    const indices = new Uint32Array(this.q.length * VERTICES_PER_TILE * 2);
    let write = 0;
    let end = indices.length;
    for (let tile = 0; tile < this.q.length; tile++) {
      const base = tile * VERTICES_PER_TILE;
      neighbours(this.q[tile], this.r[tile]).forEach((other, direction) => {
        // Draw shared E, NE and NW edges once, plus the other edges at the release boundary.
        const adjacent =
          this.fogTiles[tile] || direction >= 3 ? byKey.get(tileKey(other.q, other.r)) : undefined;
        if (direction >= 3 && adjacent !== undefined) return;
        const vertex = (1 - direction + VERTICES_PER_TILE) % VERTICES_PER_TILE;
        const a = base + vertex;
        const b = base + ((vertex + 1) % VERTICES_PER_TILE);
        if (this.fogTiles[tile] && (adjacent === undefined || this.fogTiles[adjacent])) {
          indices[--end] = b;
          indices[--end] = a;
        } else {
          indices[write++] = a;
          indices[write++] = b;
        }
      });
    }
    return [indices.slice(0, write), indices.slice(end)];
  }

  setLens(
    { values, status }: MetricData,
    style: LensStyle,
    waterTiles?: ReadonlySet<number>,
  ): void {
    if (values.length !== this.q.length) throw new Error('Lens values have the wrong length');
    if (!this.palette) return;
    const { source, resource } = this.palette;
    const swatches = new Map<string, Uint8Array>();
    const fogSwatches = new Map<string, Uint8Array>();
    const lattice = this.theme.lattice(this.theme.outside);
    const hatchedTiles: number[] = [];
    values.forEach((value, index) => {
      const reason = status?.[index];
      const color = waterTiles?.has(index) ? this.theme.reedBank : style.colorFor(value, reason);
      const fogged = this.fogTiles[index];
      const weight = this.fogWeights[index];
      const table = fogged ? fogSwatches : swatches;
      const key = fogged ? `${color}:${weight}:${value === null}` : color;
      let swatch = table.get(key);
      if (!swatch) {
        const channels = rgb(fogged && value !== null ? style.fog(color) : color);
        swatch = Uint8Array.of(
          ...(fogged ? fadeToLattice(channels, lattice, weight) : channels),
          255,
        );
        table.set(key, swatch);
      }
      resource.set(swatch, index * 4);
      if (isHatched(value, reason) && (!fogged || weight >= MAX_FOG_WEIGHT * 0.6))
        hatchedTiles.push(index);
    });
    source.update(0, values.length);
    this.underlayDirty = true;
    this.updateHatches(hatchedTiles);
  }

  /** Paint a terrain base with the same hex geometry, only when a close Population view needs it. */
  showPopulationTerrain(
    blend: number,
    population: readonly MetricValue[] | undefined,
    terrain: readonly MetricValue[] | undefined,
    colors: ReadonlyMap<string, string>,
  ): boolean {
    if (!this.mesh || !this.palette) return false;
    const active = blend > 0 && !!terrain && !!population;
    this.mesh.alpha = active ? 1 - blend : 1;
    if (this.terrainUnderlay) this.terrainUnderlay.visible = active;
    if (!active) return false;
    if (!this.underlaySource) {
      const { source, resource } = this.palette;
      this.underlaySource = new BufferImageSource({
        resource: new Uint8Array(resource.length),
        width: source.width,
        height: source.height,
        format: 'rgba8unorm',
        scaleMode: 'nearest',
      });
      this.terrainUnderlay = new Mesh({
        geometry: this.mesh.geometry,
        texture: new Texture({ source: this.underlaySource }),
        eventMode: 'none',
      });
    }
    if (this.underlayDirty) {
      const source = this.underlaySource;
      const pixels = source.resource as Uint8Array;
      pixels.set(this.palette.resource);
      const swatches = new Map<string, number[]>();
      terrain.forEach((value, tile) => {
        if (this.fogTiles[tile] || population[tile] == null || typeof value !== 'string') return;
        const color = colors.get(value);
        if (!color) return;
        let channels = swatches.get(color);
        if (!channels) {
          channels = rgb(color);
          swatches.set(color, channels);
        }
        pixels.set(channels, tile * 4);
      });
      source.update(0, terrain.length);
      this.underlayDirty = false;
    }
    return true;
  }

  private updateHatches(tiles: number[]): void {
    if (
      tiles.length === this.hatchedTiles.length &&
      tiles.every((tile, index) => tile === this.hatchedTiles[index])
    ) {
      return;
    }

    this.hatchedTiles = tiles;
    if (!this.hatches) return;
    const indices = new Uint32Array(tiles.length * INDICES_PER_TILE);
    let write = 0;
    for (const tile of tiles) {
      const base = tile * VERTICES_PER_TILE;
      for (let k = 1; k < 5; k++) {
        indices[write++] = base;
        indices[write++] = base + k;
        indices[write++] = base + k + 1;
      }
    }
    this.hatches.geometry.getIndex().data = indices;
    this.hatches.visible = !!tiles.length;
  }

  debugFill(index: number): string | null {
    if (!this.palette || !Number.isInteger(index) || index < 0 || index >= this.q.length)
      return null;
    const { resource } = this.palette;
    const offset = index * 4;
    return hexColor(resource[offset], resource[offset + 1], resource[offset + 2]);
  }

  destroyMesh(): void {
    if (this.terrainUnderlay) {
      this.retiredPalettes.push(this.terrainUnderlay.texture);
      this.terrainUnderlay.destroy();
    }
    this.terrainUnderlay = undefined;
    this.underlaySource = undefined;
    this.underlayDirty = true;
    const position = this.mesh?.geometry.getBuffer('aPosition');
    for (const overlay of [this.hatches, this.outlines, this.fogOutlines]) {
      if (!overlay) continue;
      const geometry = overlay.geometry;
      const disposable = geometry.buffers.filter((buffer) => buffer !== position);
      overlay.destroy();
      geometry.destroy();
      for (const buffer of disposable) buffer.destroy();
    }
    this.hatches = undefined;
    this.outlines = undefined;
    this.fogOutlines = undefined;
    if (this.mesh) {
      const geometry = this.mesh.geometry;
      this.mesh.destroy();
      geometry.destroy(true);
    }
    this.mesh = undefined;
    // Pixi's shared mesh shader retains the last texture until the next mesh draw.
    if (this.palette) this.retiredPalettes.push(this.palette.texture);
    this.palette = undefined;
  }

  releaseRetiredPalettes(): void {
    for (const texture of this.retiredPalettes.splice(0)) texture.destroy(true);
  }

  destroyTextures(): void {
    this.releaseRetiredPalettes();
    this.hatchTexture.destroy(true);
  }
}
