import { retryFetch } from '../../core/release/retry-fetch';
import { scheduleIdle } from '../idle-task';
import {
  BufferImageSource,
  Container,
  GlProgram,
  ImageSource,
  Mesh,
  MeshGeometry,
  Shader,
  Texture,
  UniformGroup,
} from 'pixi.js';
import { ROW_SPACING, WIDTH } from '../../core/grid/grid';
import type { ReliefSource, TileIndex } from '../../core/release/release';
import type { ScreenArea } from '../place-labels';
import { decodeShade, ReliefDecoder } from './relief-decoder';
import {
  chooseTiles,
  displayPieces,
  layerPath,
  readReliefIndex,
  shadePath,
  tileKeyOf,
  tileTextureBytes,
  viewRect,
  type MetreRect,
  type ReliefIndex,
  type ReliefMode,
  type ReliefPiece,
  type ReliefTile,
} from './relief-index';
import {
  flatGain,
  lightVector,
  RELIEF_FADE_START,
  RELIEF_PRESETS,
  reliefZoomFade,
  type ReliefPresetId,
} from './relief-light';
import { ReliefTileCache, type ReliefCacheStatus } from './relief-tiles';

/** GPU bytes the relief textures may use (about 18 tiles of 512² RGBA8 with mipmaps). */
export const RELIEF_TEXTURE_BUDGET = 24 * 1024 * 1024;
/** Encoded bytes the tiles of one view may need; a busier view uses the next coarser level. */
export const RELIEF_VIEW_TRANSFER_BUDGET = 6 * 1024 * 1024;

const VERTEX = /* glsl */ `
in vec2 aPosition;
in vec2 aUV;
out vec2 vUV;
out vec2 vHex;
out vec2 vCover;
uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform mat3 uTransformMatrix;
uniform vec4 uMaskRect;
uniform vec4 uCoverage;

void main() {
  mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;
  gl_Position = vec4((mvp * vec3(aPosition, 1.0)).xy, 0.0, 1.0);
  vUV = aUV;
  // Map units are hex widths east and south. Axial r = northing / row spacing, q = easting - r / 2.
  float r = -aPosition.y * ${(WIDTH / ROW_SPACING).toFixed(9)};
  vHex = vec2(aPosition.x - 0.5 * r - uMaskRect.x, r - uMaskRect.y);
  // Kilometres from the south-west corner of the relief coverage.
  vCover = vec2(aPosition.x * ${WIDTH / 1000}.0 - uCoverage.x, -aPosition.y * ${WIDTH / 1000}.0 - uCoverage.y);
}
`;

const FRAGMENT = /* glsl */ `
in vec2 vUV;
in vec2 vHex;
in vec2 vCover;
out vec4 finalColor;
uniform sampler2D uRelief;
uniform sampler2D uMask;
uniform vec4 uMaskRect;
uniform vec4 uCoverage;
uniform vec3 uLight;
uniform vec3 uAmbient;
uniform vec3 uDirect;
uniform vec4 uStrength;
uniform float uMode;

// Cube rounding of fractional axial coordinates (the grid's hexAt).
vec2 hexRound(vec2 h) {
  float s = -h.x - h.y;
  vec3 rounded = floor(vec3(h.x, h.y, s) + 0.5);
  vec3 delta = abs(rounded - vec3(h.x, h.y, s));
  if (delta.x > delta.y && delta.x > delta.z) rounded.x = -rounded.y - rounded.z;
  else if (delta.y > delta.z) rounded.y = -rounded.x - rounded.z;
  return rounded.xy;
}

void main() {
  vec2 cell = hexRound(vHex);
  float inside = 0.0;
  if (cell.x >= 0.0 && cell.y >= 0.0 && cell.x < uMaskRect.z && cell.y < uMaskRect.w) {
    inside = texture(uMask, (cell + 0.5) / uMaskRect.zw).r;
  }
  vec3 texel = texture(uRelief, vUV).rgb;
  vec3 gain;
  if (uMode > 0.5) {
    vec2 en = (texel.rg * 255.0 - 128.0) / 127.0;
    vec3 normal = normalize(vec3(en, sqrt(max(0.0, 1.0 - dot(en, en)))));
    gain = uAmbient * texel.b + uDirect * max(dot(normal, uLight), 0.0);
  } else {
    gain = vec3(texel.b * uStrength.w);
  }
  float edge = min(min(vCover.x, vCover.y), min(uCoverage.z - vCover.x, uCoverage.w - vCover.y));
  float outside = uStrength.y * clamp(edge / uStrength.z, 0.0, 1.0);
  float strength = mix(outside, uStrength.x, inside);
  vec3 factor = 1.0 + (gain - 1.0) * strength;
  // Native multiply blend: dst * (src.rgb + 1 - src.a) can brighten as well as darken.
  float alpha = clamp(1.0 - min(factor.r, min(factor.g, factor.b)), 0.0, 1.0);
  finalColor = vec4(clamp(factor - 1.0 + alpha, 0.0, 1.0), alpha);
}
`;

let program: GlProgram | undefined;
const reliefProgram = () =>
  (program ??= GlProgram.from({
    vertex: VERTEX,
    fragment: FRAGMENT,
    name: 'atlas-relief',
    preferredFragmentPrecision: 'highp',
  }));

export interface ReliefStrengths {
  /** In-hex strength at full zoom (multiplied by the zoom fade). */
  inside: number;
  /** Strength under the fog ring and the outside lattice. */
  outside: number;
}

export interface ReliefLayerStatus extends ReliefCacheStatus {
  mode: ReliefMode;
  level: number | null;
  coarsened: boolean;
  pieces: number;
  wanted: number;
  preset: ReliefPresetId;
  insideStrength: number;
}

interface PieceMesh {
  mesh: Mesh<MeshGeometry, Shader>;
  texture: Texture;
  mode: ReliefMode;
}

/** Fade of the outside relief towards the coverage edge, in kilometres. */
const COVERAGE_FADE_KM = 18;
/**
 * Below this many CSS px per hex nothing is drawn or fetched (a phone's overview): the relief would be
 * minified past legibility. The outside relief fades in up to `RELIEF_FULL_OUTSIDE_ZOOM`.
 */
export const RELIEF_MIN_ZOOM = 6;
const RELIEF_FULL_OUTSIDE_ZOOM = 8;
/**
 * The overview shows only the light outside relief, so it uses the small baked shade; the normal/AO pair
 * loads from the zoom where the in-hex relief starts to fade in (with 15 % hysteresis on the way out).
 */
export const RELIEF_DYNAMIC_ZOOM = RELIEF_FADE_START;

/**
 * Relief lit from normals and AO, multiplied into the map below glyphs, lines and labels. Austrian hexes
 * (non-fog release tiles) get the in-hex strength, faded in from ~12 to ~36 px per hex; the fog ring and
 * the outside lattice get a light relief. Without lighting layers (or when a pair fails) the baked shade
 * is used. Only visible tiles load, under a texture budget, and stale loads are cancelled.
 */
export class PixiRelief extends Container {
  private readonly uniforms = new UniformGroup({
    uMaskRect: { value: new Float32Array(4), type: 'vec4<f32>' },
    uCoverage: { value: new Float32Array(4), type: 'vec4<f32>' },
    uLight: { value: new Float32Array([0, 0, 1]), type: 'vec3<f32>' },
    uAmbient: { value: new Float32Array(3), type: 'vec3<f32>' },
    uDirect: { value: new Float32Array(3), type: 'vec3<f32>' },
    uStrength: { value: new Float32Array([0, 0, COVERAGE_FADE_KM, 2]), type: 'vec4<f32>' },
  });
  private readonly maskTexture: Texture;
  private readonly cache: ReliefTileCache<Texture>;
  private readonly decoder = new ReliefDecoder();
  private readonly meshes = new Map<string, PieceMesh>();
  private readonly retired: Texture[] = [];
  private readonly lighting: boolean;
  private mode: ReliefMode;
  private wantedKey = '';
  private wanted: ReliefTile[] = [];
  private level: number | null = null;
  private coarsened = false;
  private zoom = 0;
  private preset: ReliefPresetId = 'night';
  private strengths: ReliefStrengths = { inside: 0.85, outside: 0.3 };
  private lensWeight = 1;
  private disposed = false;
  /** Texture uploads run one at a time in idle time, so tiles that finish together do not stall a frame. */
  private uploads: Promise<void> = Promise.resolve();

  static async create(
    source: ReliefSource,
    tiles: TileIndex,
    fogTiles: readonly boolean[],
    onChange: () => void,
    upload: (source: ImageSource) => void,
    signal?: AbortSignal,
  ): Promise<PixiRelief> {
    const index = readReliefIndex(await retryFetch(() => source.index(signal), signal), source);
    signal?.throwIfAborted();
    return new PixiRelief(source, index, tiles, fogTiles, onChange, upload);
  }

  private constructor(
    private readonly source: ReliefSource,
    readonly index: ReliefIndex,
    tiles: TileIndex,
    fogTiles: readonly boolean[],
    private readonly onChange: () => void,
    private readonly upload: (source: ImageSource) => void,
  ) {
    super({ eventMode: 'none' });
    this.lighting = !!index.layers;
    this.mode = 'shade';
    this.maskTexture = this.buildMask(tiles, fogTiles);
    const [west, south, east, north] = index.coverage;
    this.uniforms.uniforms.uCoverage = new Float32Array([
      west / 1000,
      south / 1000,
      (east - west) / 1000,
      (north - south) / 1000,
    ]);
    this.uniforms.uniforms.uStrength[3] = 255 / index.neutral;
    this.cache = new ReliefTileCache<Texture>(
      {
        load: (tile, mode, signal) => this.loadTile(tile, mode, signal),
        release: (texture) => this.retired.push(texture),
      },
      tileTextureBytes(index),
      RELIEF_TEXTURE_BUDGET,
      () => {
        this.rebuild();
        this.onChange();
      },
    );
    this.applyLight();
  }

  /** Release tiles that belong to Austria proper (not fog) as a hex mask in axial coordinates. */
  private buildMask({ q, r }: TileIndex, fogTiles: readonly boolean[]): Texture {
    let minQ = Infinity;
    let minR = Infinity;
    let maxQ = -Infinity;
    let maxR = -Infinity;
    for (let i = 0; i < q.length; i++) {
      minQ = Math.min(minQ, q[i]);
      maxQ = Math.max(maxQ, q[i]);
      minR = Math.min(minR, r[i]);
      maxR = Math.max(maxR, r[i]);
    }
    if (!q.length) minQ = minR = maxQ = maxR = 0;
    const width = maxQ - minQ + 1;
    const height = maxR - minR + 1;
    const pixels = new Uint8Array(width * height * 4);
    for (let i = 0; i < q.length; i++) {
      if (fogTiles[i]) continue;
      const offset = ((r[i] - minR) * width + (q[i] - minQ)) * 4;
      pixels[offset] = 255;
      pixels[offset + 3] = 255;
    }
    this.uniforms.uniforms.uMaskRect = new Float32Array([minQ, minR, width, height]);
    return new Texture({
      source: new BufferImageSource({
        resource: pixels,
        width,
        height,
        format: 'rgba8unorm',
        scaleMode: 'nearest',
        alphaMode: 'no-premultiply-alpha',
      }),
    });
  }

  private async loadTile(
    tile: ReliefTile,
    mode: ReliefMode,
    signal: AbortSignal,
  ): Promise<Texture> {
    const size = this.index.tileSize;
    let bitmap: ImageBitmap;
    if (mode === 'dynamic' && this.index.layers) {
      const [normal, ao] = await Promise.all([
        this.source.read(layerPath(this.index.layers.normal, tile), signal),
        this.source.read(layerPath(this.index.layers.ao, tile), signal),
      ]);
      bitmap = await this.decoder.pack(normal, ao, size, signal);
    } else {
      bitmap = await decodeShade(await this.source.read(shadePath(this.index, tile), signal), size);
    }
    if (signal.aborted || this.disposed) {
      bitmap.close();
      throw signal.reason ?? new Error('relief layer closed');
    }
    // Only the coarsest level is ever minified (below ~12 px per hex); finer levels are magnified 1–2×.
    const texture = new Texture({
      source: new ImageSource({
        resource: bitmap,
        scaleMode: 'linear',
        addressMode: 'clamp-to-edge',
        autoGenerateMipmaps: tile.level === this.index.levels.length - 1,
        alphaMode: 'no-premultiply-alpha',
      }),
    });
    try {
      const uploaded = this.uploads.then(() => this.uploadWhenIdle(texture, signal));
      // Keep the queue moving while the individual load reports its failure to the cache.
      this.uploads = uploaded.catch(() => {});
      await uploaded;
      signal.throwIfAborted();
      return texture;
    } catch (error) {
      texture.destroy(true);
      bitmap.close();
      throw error;
    }
  }

  private uploadWhenIdle(texture: Texture, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const cancel = scheduleIdle(() => {
        signal.removeEventListener('abort', abort);
        try {
          // An evicted tile may still be awaiting the next frame's cleanup.
          this.releaseRetired();
          this.upload(texture.source);
          resolve();
        } catch (error) {
          reject(error);
        }
      }, 100);
      const abort = () => {
        cancel();
        reject(signal.reason);
      };
      signal.addEventListener('abort', abort, { once: true });
    });
  }

  /** Light preset and strengths; `lensWeight` scales the in-hex relief for data lenses. */
  setLight(preset: ReliefPresetId, strengths: ReliefStrengths, lensWeight = 1): void {
    this.preset = preset;
    this.strengths = strengths;
    this.lensWeight = lensWeight;
    this.applyLight();
  }

  private applyLight(): void {
    const preset = RELIEF_PRESETS[this.preset];
    const light = lightVector(preset.azimuth, preset.elevation);
    const flat = flatGain(preset, light);
    const denominator = preset.ambient + preset.direct * light[2];
    const u = this.uniforms.uniforms;
    u.uLight = new Float32Array(light);
    // gain / flat = AO · ambientTerm + max(N·L, 0) · directTerm, so flat open ground is exactly 1.
    u.uAmbient = new Float32Array(
      [0, 1, 2].map((c) => (preset.ambient * preset.ambientRgb[c]) / denominator / flat[c]),
    );
    u.uDirect = new Float32Array(
      [0, 1, 2].map((c) => (preset.direct * preset.directRgb[c]) / denominator / flat[c]),
    );
    const strength = u.uStrength as Float32Array;
    const outsideFade = Math.min(
      1,
      Math.max(0, (this.zoom - RELIEF_MIN_ZOOM) / (RELIEF_FULL_OUTSIDE_ZOOM - RELIEF_MIN_ZOOM)),
    );
    u.uStrength = new Float32Array([
      this.strengths.inside * this.lensWeight * reliefZoomFade(this.zoom),
      this.strengths.outside * outsideFade,
      strength[2],
      strength[3],
    ]);
    this.uniforms.update();
  }

  suspend(): void {
    this.wantedKey = 'none';
    this.wanted = [];
    this.level = null;
    this.rebuild();
  }

  /** Follows the camera: `area` is the visible map in hex widths (x east, y south). */
  update(zoom: number, area: ScreenArea): void {
    if (this.disposed) return;
    if (zoom !== this.zoom) {
      this.zoom = zoom;
      this.applyLight();
    }
    const rect: MetreRect = viewRect(area);
    if (this.lighting) {
      const threshold = this.mode === 'dynamic' ? RELIEF_DYNAMIC_ZOOM * 0.85 : RELIEF_DYNAMIC_ZOOM;
      this.mode = zoom >= threshold ? 'dynamic' : 'shade';
    }
    if (zoom < RELIEF_MIN_ZOOM) {
      if (this.wantedKey === 'none') return;
      this.wantedKey = 'none';
      this.wanted = [];
      this.level = null;
      this.rebuild();
      return;
    }
    const choice = chooseTiles(
      this.index,
      zoom,
      rect,
      this.mode,
      { textureBytes: RELIEF_TEXTURE_BUDGET, transferBytes: RELIEF_VIEW_TRANSFER_BUDGET },
      (path) => this.source.size(path),
      this.level ?? undefined,
    );
    // Load the tiles nearest the view centre first.
    const cx = (rect[0] + rect[2]) / 2;
    const cy = (rect[1] + rect[3]) / 2;
    const span = this.index.tileSize * this.index.levels[choice.level].pixelSize;
    const tiles = choice.tiles
      .map((tile) => ({
        tile,
        d: Math.hypot((tile.tx + 0.5) * span - cx, (tile.ty + 0.5) * span - cy),
      }))
      .sort((a, b) => a.d - b.d)
      .slice(0, Math.floor(RELIEF_TEXTURE_BUDGET / tileTextureBytes(this.index)))
      .map(({ tile }) => tile);
    // The set (in canonical order) decides whether anything changed; the order only sets load priority.
    const key = `${this.mode}|${tiles.map(tileKeyOf).sort().join(',')}`;
    this.level = choice.level;
    this.coarsened = choice.coarsened;
    if (key === this.wantedKey) return;
    this.wantedKey = key;
    this.wanted = tiles;
    this.rebuild();
  }

  /** Recomputes the drawn pieces from the ready tiles and tells the cache what to keep. */
  private rebuild(): void {
    if (this.disposed) return;
    const before = displayPieces(this.index, this.wanted, this.cache.ready);
    this.cache.want(this.wanted, this.mode, new Set(before.map(({ tile }) => tileKeyOf(tile))));
    const pieces = displayPieces(this.index, this.wanted, this.cache.ready);
    const next = new Map<string, ReliefPiece>();
    for (const piece of pieces) next.set(`${tileKeyOf(piece.tile)}@${piece.rect.join(',')}`, piece);
    for (const [key, entry] of this.meshes) {
      const resident = next.has(key) ? this.cache.get(next.get(key)!.tile) : undefined;
      if (resident && resident.texture === entry.texture) continue;
      this.destroyMesh(entry.mesh);
      this.meshes.delete(key);
    }
    for (const [key, piece] of next) {
      if (this.meshes.has(key)) continue;
      const resident = this.cache.get(piece.tile);
      if (!resident) continue;
      this.meshes.set(key, this.createMesh(piece, resident.texture, resident.mode));
    }
  }

  private destroyMesh(mesh: PieceMesh['mesh']): void {
    mesh.shader?.destroy();
    mesh.geometry.destroy(true);
    mesh.destroy();
  }

  private createMesh(piece: ReliefPiece, texture: Texture, mode: ReliefMode): PieceMesh {
    const [west, south, east, north] = piece.rect;
    const [tw, ts, te, tn] = (() => {
      const span = this.index.tileSize * this.index.levels[piece.tile.level].pixelSize;
      return [
        piece.tile.tx * span,
        piece.tile.ty * span,
        (piece.tile.tx + 1) * span,
        (piece.tile.ty + 1) * span,
      ];
    })();
    const u = (x: number) => (x - tw) / (te - tw);
    // Image row 0 is the north edge.
    const v = (y: number) => (tn - y) / (tn - ts);
    const positions = new Float32Array([
      west / WIDTH,
      -north / WIDTH,
      east / WIDTH,
      -north / WIDTH,
      east / WIDTH,
      -south / WIDTH,
      west / WIDTH,
      -south / WIDTH,
    ]);
    const uvs = new Float32Array([
      u(west),
      v(north),
      u(east),
      v(north),
      u(east),
      v(south),
      u(west),
      v(south),
    ]);
    const geometry = new MeshGeometry({
      positions,
      uvs,
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    });
    const shader = new Shader({
      glProgram: reliefProgram(),
      resources: {
        reliefUniforms: this.uniforms,
        pieceUniforms: new UniformGroup({
          uMode: { value: mode === 'dynamic' ? 1 : 0, type: 'f32' },
        }),
        uRelief: texture.source,
        uMask: this.maskTexture.source,
      },
    });
    const mesh = new Mesh({ geometry, shader, eventMode: 'none' });
    mesh.blendMode = 'multiply';
    this.addChild(mesh);
    return { mesh, texture, mode };
  }

  /** Destroys textures evicted from the cache once no submitted frame uses them. */
  releaseRetired(): void {
    for (const texture of this.retired.splice(0)) {
      const resource = texture.source.resource as ImageBitmap | undefined;
      texture.destroy(true);
      resource?.close?.();
    }
  }

  get idle(): boolean {
    return this.cache.idle;
  }

  get textureBytes(): number {
    return this.cache.status.textureBytes;
  }

  get status(): ReliefLayerStatus {
    return {
      ...this.cache.status,
      mode: this.mode,
      level: this.level,
      coarsened: this.coarsened,
      pieces: this.meshes.size,
      wanted: this.wanted.length,
      preset: this.preset,
      insideStrength: this.uniforms.uniforms.uStrength[0],
    };
  }

  override destroy(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const { mesh } of this.meshes.values()) this.destroyMesh(mesh);
    this.meshes.clear();
    this.cache.destroy();
    this.decoder.destroy();
    super.destroy({ children: true });
    this.releaseRetired();
    this.maskTexture.destroy(true);
  }
}
