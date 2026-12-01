import {
  CanvasSource,
  Container,
  Graphics,
  ImageSource,
  Rectangle,
  Sprite,
  Texture,
} from 'pixi.js';
import { center, vertices, type Point } from '../../core/grid/grid';
import type { Language } from '../../core/format';
import type { MetricValue, TileIndex } from '../../core/release/release';
import type { WonderFeature } from '../../core/release/wonder-features';
import { RIESENRAD_ID } from '../../eggs/riesenrad-id';
import manifest from '../../../assets/landmarks/landmarks.json';
import type { MapTheme } from '../map-theme';
import type { ScreenArea } from '../place-labels';
import { labelFits, NARROW_MAP_PX, REGIONAL_MIN_HEX_PX } from '../place-labels';
import { CLOSE_LABEL_MIN_HEX_PX } from '../terrain-detail';
import { mapPoint } from '../camera-transform';
import {
  landmarkSites,
  parkSites,
  type LandmarkSite,
  type LandmarkSprite,
  type ParkSite,
} from './landmark-display';
import {
  atlasSize,
  grow,
  inside,
  landmarkHeight,
  landmarkBox,
  PARK_NAME_MIN_ZOOM,
  forcedSelection,
  placeLandmarks,
  placeNames,
  tierVisible,
  type LandmarkCandidate,
  type LandmarkPlacement,
  type SoftObstacle,
} from './landmark-layout';
import { parkArea } from './national-parks';

type AtlasSize = 64 | 160;
interface SpriteRect {
  x: number;
  y: number;
  w: number;
  h: number;
  anchorX: number;
  anchorY: number;
}
interface ManifestSprite {
  kind: string;
  footprint: number;
  sizes: Record<string, SpriteRect>;
}
const SPRITES = manifest.sprites as Record<string, ManifestSprite>;
const ATLASES = manifest.atlases as Record<
  string,
  { image: string; width: number; height: number }
>;
const LANDMARK_GAP = 2;
const SITE_DOT_RADIUS = 2.6;
export const LANDMARK_DISPLACEMENT_PX = 28;
const ATLAS_RETRY_DELAY_MS = 5_000;
const PARK_FONT = "italic 600 12.5px Charter, 'Bitstream Charter', 'Noto Serif', Georgia, serif";
const PARK_NAME_HEIGHT = 20;

/** URL of an atlas image, next to the app (`angular.json` serves `src/assets/landmarks/`). */
export function atlasUrl(size: AtlasSize, base = document.baseURI): string {
  return new URL(`assets/landmarks/${ATLASES[String(size)].image}`, base).href;
}

async function loadAtlasSource(
  url: string,
  label: string,
  options?: RequestInit,
): Promise<ImageSource> {
  const response = await fetch(url, options);
  if (!response.ok) throw new Error(`${label}: HTTP ${response.status}`);
  // WebGL ignores UNPACK_PREMULTIPLY_ALPHA for ImageBitmaps. Decode to premultiplied texels
  // so the translucent rim blends correctly, including when the texture is mipmapped.
  const bitmap = await createImageBitmap(await response.blob(), {
    premultiplyAlpha: 'premultiply',
  });
  const source = new ImageSource({
    resource: bitmap,
    alphaMode: 'premultiplied-alpha',
    autoGenerateMipmaps: true,
    scaleMode: 'linear',
    label,
  });
  source.once('destroy', () => bitmap.close());
  return source;
}

async function loadAtlas(size: AtlasSize): Promise<Map<LandmarkSprite, Texture>> {
  const source = await loadAtlasSource(atlasUrl(size), `landmarks-${size}`, {
    priority: size === 160 ? 'low' : 'auto',
  });
  const textures = new Map<LandmarkSprite, Texture>();
  for (const [id, sprite] of Object.entries(SPRITES)) {
    const { x, y, w, h } = sprite.sizes[String(size)];
    textures.set(id as LandmarkSprite, new Texture({ source, frame: new Rectangle(x, y, w, h) }));
  }
  return textures;
}

const SPIN_FRAME_MS = 180;
interface SpinAtlas {
  source: ImageSource;
  frames: Texture[];
  anchorX: number;
  anchorY: number;
}
interface Spin extends SpinAtlas {
  key: string;
  start: number;
  index: number;
  finish: () => void;
}

interface Candidate extends LandmarkCandidate {
  site: LandmarkSite;
  atlas: AtlasSize;
}

interface ParkName {
  park: ParkSite;
  x: number;
  y: number;
  width: number;
  height: number;
  sprite?: Sprite;
}

/** A landmark on screen, as reported to tests and the hover tooltip. */
export interface LandmarkHit {
  key: string;
  wonderId: string;
  name: string;
  tile: number;
  box: ScreenArea;
  /** Screen position of the true site (CSS px); differs from the sprite's anchor when the sprite was moved aside. */
  site?: { x: number; y: number };
  /** Actual screen position of the sprite anchor, including any layout offset. */
  foot?: { x: number; y: number };
}

/**
 * Landmark sprites and national park names in screen space, above the map and below the place labels.
 * Placement runs after the labels (which keep their priority) and on the same triggers; while panning
 * the layer shifts with the map like the labels do.
 */
export class PixiLandmarks extends Container {
  private wonders?: readonly WonderFeature[];
  private hasLakeShapes = false;
  private sites: LandmarkSite[] = [];
  private readonly regionalZooms = new Map<string, number>();
  private parks: ParkName[] = [];
  private readonly sprites = new Map<string, Sprite>();
  private readonly atlases = new Map<AtlasSize, Map<LandmarkSprite, Texture>>();
  private readonly loading = new Set<AtlasSize>();
  private readonly retryAfter = new Map<AtlasSize, number>();
  private readonly rings = new Graphics({ eventMode: 'none' });
  private readonly siteDots = new Graphics({ eventMode: 'none' });
  private readonly spriteLayer = new Container({ eventMode: 'none' });
  private readonly nameLayer = new Container({ eventMode: 'none' });
  private shown: LandmarkPlacement<Candidate>[] = [];
  private shownNames: { name: ParkName; x: number; y: number; box: ScreenArea }[] = [];
  private offsetX = 0;
  private offsetY = 0;
  private theme?: MapTheme;
  private language: Language = 'en';
  private resolution = 1;
  private selectedTile: number | null = null;
  /** Selected landmarks forced onto their site (see forcedSelection). */
  private readonly forcedKeys = new Set<string>();
  private lastZoom = NaN;
  private closeLayout = false;
  /** Last side (offset direction) of each sprite that had to move away from its site. */
  private readonly directions = new Map<string, readonly [number, number]>();
  private hoveredKey: string | null = null;
  private enabledLayer = false;
  private readonly spinAtlases = new Map<AtlasSize, SpinAtlas>();
  private spin?: Spin;

  constructor(private readonly changed: (placement?: boolean) => void) {
    super({ eventMode: 'none' });
    this.spriteLayer.sortableChildren = true;
    this.addChild(this.rings, this.spriteLayer, this.siteDots, this.nameLayer);
  }

  /** The release's wonders and the separate sprite visibility preference. */
  setWonders(wonders: readonly WonderFeature[], visible = true, hasLakeShapes = false): void {
    const enabled = visible && wonders.length > 0;
    if (
      wonders === this.wonders &&
      enabled === this.enabledLayer &&
      hasLakeShapes === this.hasLakeShapes
    )
      return;
    this.wonders = wonders;
    this.hasLakeShapes = hasLakeShapes;
    this.sites = landmarkSites(wonders).filter(({ sprite }) => !hasLakeShapes || sprite !== 'lake');
    const regional = this.sites
      .filter(({ tier }) => tier === 2)
      .sort((a, b) => SPRITES[b.sprite].footprint - SPRITES[a.sprite].footprint);
    this.regionalZooms.clear();
    regional.forEach(({ key }, index) =>
      this.regionalZooms.set(key, 18 + (8 * index) / Math.max(1, regional.length - 1)),
    );
    this.clearNames();
    this.parks = parkSites(wonders).map((park) => ({
      park,
      x: 0,
      y: 0,
      width: 0,
      height: PARK_NAME_HEIGHT,
    }));
    this.measureNames();
    this.enabledLayer = enabled;
    this.visible = this.enabledLayer;
    if (this.enabledLayer) this.ensureAtlas(64);
    this.changed();
  }

  get landmarkMunicipalities(): ReadonlySet<string> {
    return new Set(
      this.sites.filter(({ tier }) => tier <= 2).flatMap(({ municipalities }) => municipalities),
    );
  }

  setStyle(theme: MapTheme, language: Language): void {
    if (theme === this.theme && language === this.language) return;
    this.theme = theme;
    this.language = language;
    this.clearNames();
    this.measureNames();
    this.drawRings();
  }

  setSelected(tile: number | null): void {
    if (tile !== this.selectedTile) this.forcedKeys.clear();
    this.selectedTile = tile;
    this.changed();
  }

  setHovered(key: string | null): void {
    if (key === this.hoveredKey) return;
    this.hoveredKey = key;
    for (const { candidate } of this.shown) this.styleSprite(candidate);
    this.drawRings();
  }

  private ensureAtlas(size: AtlasSize): void {
    if (
      this.destroyed ||
      this.atlases.has(size) ||
      this.loading.has(size) ||
      Date.now() < (this.retryAfter.get(size) ?? 0)
    )
      return;
    this.loading.add(size);
    loadAtlas(size)
      .then((textures) => {
        if (this.destroyed) {
          for (const texture of new Set([...textures.values()].map(({ source }) => source)))
            texture.destroy();
          return;
        }
        this.atlases.set(size, textures);
        this.changed();
      })
      .catch(() => {
        // Sprites are decoration: the wonders stay in the index and the inspector.
        this.retryAfter.set(
          size,
          this.retryAfter.has(size) ? Infinity : Date.now() + ATLAS_RETRY_DELAY_MS,
        );
      })
      .finally(() => this.loading.delete(size));
  }

  private textures(
    wanted: AtlasSize,
    allowUpgrade: boolean,
  ): [AtlasSize, Map<LandmarkSprite, Texture>] | null {
    this.ensureAtlas(allowUpgrade ? wanted : 64);
    const exact = this.atlases.get(wanted);
    if (exact) return [wanted, exact];
    const other: AtlasSize = wanted === 64 ? 160 : 64;
    const fallback = this.atlases.get(other);
    return fallback ? [other, fallback] : null;
  }

  /** Allow place text to find another side before a fixed true site is obscured by it. */
  siteBoxes(
    offsetX: number,
    offsetY: number,
    zoom: number,
    screenWidth: number,
    area: ScreenArea,
    wonderId?: string,
  ): ScreenArea[] {
    if (!this.enabledLayer || !this.atlases.size) return [];
    const atlas = this.atlases.has(160) ? 160 : 64;
    const boxes: ScreenArea[] = [];
    const near = grow(area, 80);
    for (const site of this.sites) {
      if (wonderId && site.wonderId !== wonderId) continue;
      if (site.tier > 2) continue;
      if (!tierVisible(site.tier, zoom, site.minZoom ?? this.regionalZooms.get(site.key))) continue;
      const [mx, my] = mapPoint(...site.point);
      const x = mx * zoom + offsetX;
      const y = my * zoom + offsetY;
      if (!inside(near, x, y)) continue;
      const height = this.spriteHeight(site, zoom, screenWidth <= NARROW_MAP_PX);
      boxes.push(landmarkBox({ x, y, ...this.spriteSize(site, height, atlas) }, x, y));
    }
    return boxes;
  }

  private spriteHeight(site: LandmarkSite, zoom: number, narrow: boolean): number {
    const scale =
      narrow && site.tier === 1 ? 0.8 + 0.2 * Math.min(1, Math.max(0, (zoom - 14) / 5)) : 1;
    return landmarkHeight(zoom, site.tier, SPRITES[site.sprite].footprint) * scale;
  }

  private spriteSize(site: LandmarkSite, height: number, atlas: AtlasSize) {
    const { w, h, anchorX, anchorY } = SPRITES[site.sprite].sizes[String(atlas)];
    const scale = height / h;
    return { width: w * scale, height, anchorX: anchorX * scale, anchorY: anchorY * scale };
  }

  place(
    offsetX: number,
    offsetY: number,
    zoom: number,
    area: ScreenArea,
    resolution: number,
    obstacles: readonly ScreenArea[],
    minor: readonly SoftObstacle[] = [],
    allowUpgrade = true,
    screenWidth = Infinity,
    siteClearance?: (site: LandmarkSite, reach: number) => ((point: Point) => boolean) | undefined,
  ): string[] {
    this.offsetX = offsetX;
    this.offsetY = offsetY;
    this.position.set(0, 0);
    if (resolution !== this.resolution) {
      this.resolution = resolution;
      this.clearNames();
      this.measureNames();
    }
    const previous = new Set(this.shown.map(({ candidate }) => candidate.site.key));
    const lastOffsets = new Map(
      this.shown.map(({ candidate, x, y }) => [
        candidate.site.key,
        [x - candidate.x, y - candidate.y] as const,
      ]),
    );
    this.shown = [];
    this.shownNames = [];
    if (!this.enabledLayer) {
      this.hideAll(previous);
      return [];
    }
    const inset = {
      left: area.left + 1,
      top: area.top + 1,
      right: area.right - 1,
      bottom: area.bottom - 1,
    };
    const candidates: Candidate[] = [];
    this.closeLayout = zoom >= CLOSE_LABEL_MIN_HEX_PX * (this.closeLayout ? 0.9 : 1);
    const narrow = screenWidth <= NARROW_MAP_PX;
    const compact = narrow && zoom < REGIONAL_MIN_HEX_PX;
    for (const site of this.sites) {
      const selected = site.tile === this.selectedTile;
      const forced = forcedSelection(site.key, selected, previous.has(site.key), this.forcedKeys);
      const retained = previous.has(site.key) && !!this.sprites.get(site.key)?.visible;
      const minZoom = site.minZoom ?? this.regionalZooms.get(site.key);
      if (!forced && !tierVisible(site.tier, retained ? zoom / 0.9 : zoom, minZoom)) continue;
      const city =
        compact && site.tier === 1 && site.municipalities.length === 1
          ? site.municipalities[0]
          : undefined;
      const [mx, my] = mapPoint(...site.point);
      const x = mx * zoom + offsetX;
      const y = my * zoom + offsetY;
      // Cheap reject before sizing: well outside the area.
      if (
        x < inset.left - 200 ||
        x > inset.right + 200 ||
        y < inset.top - 200 ||
        y > inset.bottom + 200
      ) {
        continue;
      }
      const height = this.spriteHeight(site, zoom, narrow);
      const atlas = this.textures(atlasSize(height, resolution), allowUpgrade);
      if (!atlas) continue;
      const waterSite = ['bridge', 'lake', 'waterfall', 'dam'].includes(site.sprite);
      const maxDisplacement = Math.min(LANDMARK_DISPLACEMENT_PX, zoom / 4);
      const clear = siteClearance?.(site, maxDisplacement);
      const accepts =
        siteClearance &&
        ((footX: number, footY: number) => {
          if (footX === x && footY === y) return waterSite || !clear || clear([mx, my]);
          return (
            !waterSite &&
            !!clear &&
            inside(inset, footX, footY) &&
            Math.hypot(footX - x, footY - y) <= maxDisplacement + 0.001 &&
            clear([mx + (footX - x) / zoom, my + (footY - y) / zoom])
          );
        });
      const size = this.spriteSize(site, height, atlas[0]);
      // Keep the wheel's keyboard and gesture target reachable when the true Vienna sites
      // are too close to show all their sprites. At close zoom it uses the ordinary layout.
      const prioritizeWheel =
        !!siteClearance &&
        !this.closeLayout &&
        site.wonderId === RIESENRAD_ID &&
        labelFits(landmarkBox({ x, y, ...size }, x, y), inset, []);
      candidates.push({
        site,
        atlas: atlas[0],
        x,
        y,
        ...size,
        forced: forced || prioritizeWheel,
        selected,
        retained,
        tier: site.tier,
        cluster: city,
        displace: site.tier <= 2,
        // Most close-scale sprites have reached their size cap. Keep the previous CSS offset
        // through zoom changes while it still clears the geometry and the other labels.
        previous: siteClearance || zoom === this.lastZoom ? lastOffsets.get(site.key) : undefined,
        direction: zoom === this.lastZoom ? undefined : this.directions.get(site.key),
        maxDisplacement: siteClearance ? (clear && !waterSite ? maxDisplacement : 0) : undefined,
        accepts,
        fallbackAtSite: siteClearance ? (this.closeLayout ? 'keep' : 'declutter') : undefined,
      });
    }
    this.shown = placeLandmarks(candidates, inset, obstacles, LANDMARK_GAP, minor);
    this.lastZoom = zoom;
    // Remember the side each displaced sprite took; a sprite back on its site keeps its last side.
    for (const { candidate, x, y } of this.shown) {
      const dx = x - candidate.x;
      const dy = y - candidate.y;
      if (dx !== 0 || dy !== 0) this.directions.set(candidate.site.key, [dx, dy]);
    }
    const displaced = this.shown.flatMap(({ displaced }) => displaced);
    const keys = new Set(this.shown.map(({ candidate }) => candidate.site.key));
    this.hideAll([...previous].filter((key) => !keys.has(key)));
    // Close true-site fallbacks can overlap. Keep the layout winner in front in both drawing and picking.
    for (const [index, placement] of this.shown.entries()) this.positionSprite(placement, -index);

    if (zoom >= PARK_NAME_MIN_ZOOM && this.theme) {
      const gone = new Set(displaced);
      const taken = [
        ...obstacles,
        ...minor.filter(({ id }) => !gone.has(id)).flatMap(({ boxes }) => boxes),
        ...this.shown.map(({ box }) => grow(box, LANDMARK_GAP)),
      ];
      const names = this.parks.map((name) => {
        const [mx, my] = mapPoint(...name.park.point);
        return Object.assign(name, { x: mx * zoom + offsetX, y: my * zoom + offsetY });
      });
      this.shownNames = placeNames(names, inset, taken, LANDMARK_GAP);
    }
    for (const name of this.parks) if (name.sprite) name.sprite.visible = false;
    for (const { name, x, y } of this.shownNames) {
      name.sprite ??= this.nameLayer.addChild(this.nameSprite(name));
      name.sprite.position.set(Math.round(x), Math.round(y));
      name.sprite.visible = true;
    }
    this.drawRings();
    return displaced;
  }

  /** Shifts the placed sprites with a pan and hides those that slide under a map control. */
  draw(
    offsetX: number,
    offsetY: number,
    area: ScreenArea,
    exclusions: readonly ScreenArea[],
  ): void {
    const dx = offsetX - this.offsetX;
    const dy = offsetY - this.offsetY;
    this.position.set(dx, dy);
    const fits = (box: ScreenArea) =>
      labelFits(
        { left: box.left + dx, right: box.right + dx, top: box.top + dy, bottom: box.bottom + dy },
        area,
        exclusions,
      );
    let visibleChanged = false;
    for (const { candidate, box } of this.shown) {
      const sprite = this.sprites.get(candidate.site.key);
      if (!sprite) continue;
      const visible = fits(box);
      if (visible !== sprite.visible) {
        sprite.visible = visible;
        visibleChanged = true;
      }
    }
    if (visibleChanged) this.drawRings();
    for (const { name, box } of this.shownNames) if (name.sprite) name.sprite.visible = fits(box);
  }

  /** The landmark or park name under a screen point (CSS px), topmost first. */
  pick(screenX: number, screenY: number): LandmarkHit | null {
    const x = screenX - this.position.x;
    const y = screenY - this.position.y;
    for (const placement of this.shown) {
      const { candidate, leader } = placement;
      if (
        leader &&
        this.sprites.get(candidate.site.key)?.visible &&
        Math.hypot(x - candidate.x, y - candidate.y) <= SITE_DOT_RADIUS + 2
      )
        return this.placementHit(placement);
    }
    for (const placement of this.shown) {
      const { candidate, box } = placement;
      const sprite = this.sprites.get(candidate.site.key);
      if (sprite?.visible && inside(box, x, y)) return this.placementHit(placement);
    }
    for (const { name, box } of this.shownNames) {
      if (name.sprite?.visible && inside(box, x, y)) {
        return {
          key: name.park.wonderId,
          wonderId: name.park.wonderId,
          name: name.park.name[this.language],
          tile: name.park.tile,
          box: this.moved(box),
        };
      }
    }
    return null;
  }

  /** Boxes of the placed sprites and park names, in the frame of the last `place` (for the yield pips). */
  get occupiedBoxes(): ScreenArea[] {
    if (!this.visible) return [];
    return [...this.shown.map(({ box }) => box), ...this.shownNames.map(({ box }) => box)];
  }

  /** Landmarks and park names drawn for the current view, in placement order. */
  get visibleLandmarks(): LandmarkHit[] {
    if (!this.visible) return [];
    const sprites = this.shown
      .filter(({ candidate }) => this.sprites.get(candidate.site.key)?.visible)
      .map((placement) => this.placementHit(placement));
    const names = this.shownNames
      .filter(({ name }) => name.sprite?.visible)
      .map(({ name, box }) => ({
        key: name.park.wonderId,
        wonderId: name.park.wonderId,
        name: name.park.name[this.language],
        tile: name.park.tile,
        box: this.moved(box),
      }));
    return [...sprites, ...names];
  }

  get riesenradTarget(): LandmarkHit | null {
    if (!this.visible) return null;
    const placement = this.shown.find(({ candidate }) => candidate.site.wonderId === RIESENRAD_ID);
    if (!placement || !this.sprites.get(placement.candidate.site.key)?.visible) return null;
    return this.placementHit(placement);
  }

  async spinRiesenrad(key: string, signal: AbortSignal): Promise<void> {
    const placement = this.shown.find(({ candidate }) => candidate.site.key === key);
    if (!placement || signal.aborted) return;
    const size = placement.candidate.atlas;
    const atlas = this.spinAtlases.get(size) ?? (await this.loadSpinAtlas(size, signal));
    if (!atlas || this.destroyed || signal.aborted || !this.enabledLayer) return;
    await new Promise<void>((resolve) => {
      const finish = () => {
        this.spin = undefined;
        signal.removeEventListener('abort', finish);
        this.refreshSpinSprite(key);
        this.changed(false);
        resolve();
      };
      this.spin = {
        ...atlas,
        key,
        start: performance.now(),
        index: 0,
        finish,
      };
      signal.addEventListener('abort', finish, { once: true });
      this.refreshSpinSprite(key);
      this.changed(false);
    });
  }

  private async loadSpinAtlas(
    size: AtlasSize,
    signal: AbortSignal,
  ): Promise<SpinAtlas | undefined> {
    const { default: spin } = await import('../../../assets/landmarks/riesenrad-spin.json');
    const tier = String(size) as '64' | '160';
    const image = spin.atlases[tier].image;
    const source = await loadAtlasSource(
      new URL(`assets/landmarks/${image}`, document.baseURI).href,
      image,
      { signal },
    );
    if (this.destroyed || signal.aborted) {
      source.destroy();
      return;
    }
    const { anchorX, anchorY, frames } = spin.sizes[tier];
    const atlas = {
      source,
      anchorX,
      anchorY,
      frames: frames.map(
        ({ x, y, w, h }) => new Texture({ source, frame: new Rectangle(x, y, w, h) }),
      ),
    };
    // Pixi can keep the old texture in a render batch until the next placement or draw.
    this.spinAtlases.set(size, atlas);
    return atlas;
  }

  updateSpin(now: number, reducedMotion: boolean): boolean {
    const spin = this.spin;
    if (!spin) return false;
    const index = Math.max(0, Math.floor((now - spin.start) / SPIN_FRAME_MS));
    if (reducedMotion || !this.enabledLayer || index >= spin.frames.length) {
      spin.finish();
      return true;
    }
    if (index === spin.index) return false;
    spin.index = index;
    this.refreshSpinSprite(spin.key);
    return true;
  }

  private refreshSpinSprite(key: string): void {
    const placement = this.shown.find(({ candidate }) => candidate.site.key === key);
    const sprite = this.sprites.get(key);
    if (placement && sprite) this.applySpriteTexture(placement.candidate, sprite);
  }

  get atlasesLoaded(): number[] {
    return [...this.atlases.keys()];
  }

  get texturePixels(): number {
    let bytes = 0;
    for (const size of this.atlases.keys()) {
      const { width, height } = ATLASES[String(size)];
      bytes += Math.round(width * height * 4 * (4 / 3)); // with mipmaps
    }
    for (const { source } of this.spinAtlases.values()) {
      bytes += Math.round(source.pixelWidth * source.pixelHeight * 4 * (4 / 3));
    }
    for (const { sprite } of this.parks) {
      if (sprite) bytes += sprite.texture.source.pixelWidth * sprite.texture.source.pixelHeight * 4;
    }
    return bytes;
  }

  private hit(site: LandmarkSite, box: ScreenArea): LandmarkHit {
    return {
      key: site.key,
      wonderId: site.wonderId,
      name: site.name[this.language],
      tile: site.tile,
      box: this.moved(box),
    };
  }

  private placementHit({ candidate, box, x, y }: LandmarkPlacement<Candidate>): LandmarkHit {
    const { x: dx, y: dy } = this.position;
    return {
      ...this.hit(candidate.site, box),
      site: { x: candidate.x + dx, y: candidate.y + dy },
      foot: { x: x + dx, y: y + dy },
    };
  }

  private moved(box: ScreenArea): ScreenArea {
    const { x, y } = this.position;
    return { left: box.left + x, right: box.right + x, top: box.top + y, bottom: box.bottom + y };
  }

  private positionSprite({ candidate, x, y }: LandmarkPlacement<Candidate>, zIndex: number): void {
    const texture = this.atlases.get(candidate.atlas)!.get(candidate.site.sprite)!;
    let sprite = this.sprites.get(candidate.site.key);
    if (!sprite) {
      sprite = this.spriteLayer.addChild(
        new Sprite({ texture, eventMode: 'none', roundPixels: false }),
      );
      this.sprites.set(candidate.site.key, sprite);
    }
    this.applySpriteTexture(candidate, sprite);
    sprite.position.set(x, y);
    sprite.visible = true;
    sprite.zIndex = zIndex;
  }

  private applySpriteTexture(candidate: Candidate, sprite: Sprite): void {
    const spin = this.spin;
    if (spin?.key === candidate.site.key) {
      sprite.texture = spin.frames[spin.index];
      sprite.anchor.set(
        spin.anchorX / sprite.texture.frame.width,
        spin.anchorY / sprite.texture.frame.height,
      );
    } else {
      sprite.texture = this.atlases.get(candidate.atlas)!.get(candidate.site.sprite)!;
      sprite.anchor.set(candidate.anchorX / candidate.width, candidate.anchorY / candidate.height);
    }
    this.styleSprite(candidate);
  }

  private styleSprite(candidate: Candidate): void {
    const sprite = this.sprites.get(candidate.site.key);
    if (!sprite) return;
    const hovered = candidate.site.key === this.hoveredKey;
    const scale = (candidate.height / sprite.texture.frame.height) * (hovered ? 1.08 : 1);
    sprite.scale.set(scale);
  }

  /** A soft ring on the ground under the hovered and the selected landmark. */
  private drawRings(): void {
    this.rings.clear();
    this.siteDots.clear();
    if (!this.theme) return;
    const visible = this.shown.filter(
      ({ candidate }) => this.sprites.get(candidate.site.key)?.visible,
    );
    // A leader and a dot connect the offset illustration to its true site.
    for (const { candidate, x, y, leader } of visible) {
      if (!leader) continue;
      this.rings.moveTo(candidate.x, candidate.y).lineTo(x, y);
    }
    this.rings.stroke({ color: this.theme.labelHalo, width: 3, alpha: 0.75, cap: 'round' });
    for (const { candidate, x, y, leader } of visible) {
      if (!leader) continue;
      this.rings.moveTo(candidate.x, candidate.y).lineTo(x, y);
    }
    this.rings.stroke({ color: this.theme.labelInk, width: 1.2, alpha: 0.9, cap: 'round' });
    for (const { candidate, leader } of visible) {
      if (leader) this.siteDots.circle(candidate.x, candidate.y, SITE_DOT_RADIUS);
    }
    this.siteDots
      .fill({ color: this.theme.landmarkRing })
      .stroke({ color: this.theme.labelHalo, width: 1.2 });
    for (const { candidate, x, y } of visible) {
      const selected = candidate.site.tile === this.selectedTile;
      const hovered = candidate.site.key === this.hoveredKey;
      if (!selected && !hovered) continue;
      const rx = candidate.width * 0.36;
      const ry = rx * 0.42;
      this.rings
        .ellipse(x, y, rx, ry)
        .fill({ color: this.theme.landmarkRing, alpha: selected ? 0.28 : 0.16 })
        .stroke({
          color: this.theme.landmarkRing,
          width: selected ? 2 : 1.5,
          alpha: selected ? 0.95 : 0.7,
        });
    }
  }

  private hideAll(keys: Iterable<string>): void {
    for (const key of keys) {
      const sprite = this.sprites.get(key);
      if (sprite) sprite.visible = false;
    }
  }

  private measureNames(): void {
    const context = document.createElement('canvas').getContext('2d')!;
    context.font = PARK_FONT;
    for (const name of this.parks) {
      name.width = Math.ceil(context.measureText(name.park.name[this.language]).width) + 10;
    }
  }

  private clearNames(): void {
    for (const name of this.parks) {
      name.sprite?.destroy({ texture: true, textureSource: true });
      name.sprite = undefined;
    }
  }

  private nameSprite(name: ParkName): Sprite {
    const theme = this.theme!;
    const resolution = this.resolution;
    const { width, height } = name;
    const source = new CanvasSource({
      resource: document.createElement('canvas'),
      resolution,
      width,
      height,
    });
    const context = source.context2D;
    context.scale(resolution, resolution);
    context.font = PARK_FONT;
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.lineJoin = 'round';
    context.lineWidth = 3;
    context.strokeStyle = theme.park.halo;
    context.fillStyle = theme.park.ink;
    const text = name.park.name[this.language];
    context.strokeText(text, width / 2, height / 2);
    context.fillText(text, width / 2, height / 2);
    return new Sprite({ texture: new Texture({ source }), anchor: 0.5, eventMode: 'none' });
  }

  override destroy(): void {
    this.spin?.finish();
    this.clearNames();
    const sources = new Set(
      [...this.atlases.values()].flatMap((textures) =>
        [...textures.values()].map(({ source }) => source),
      ),
    );
    for (const source of sources) source.destroy();
    this.atlases.clear();
    for (const { source, frames } of this.spinAtlases.values()) {
      for (const frame of frames) frame.destroy();
      source.destroy();
    }
    this.spinAtlases.clear();
    super.destroy({ children: true });
  }
}

/** National parks in map units: a share-weighted tint and an outline along the hex edges. */
export class PixiNationalParks extends Container {
  private readonly fill = new Graphics({ eventMode: 'none' });
  private readonly line = new Graphics({ eventMode: 'none' });
  private readonly band = new Graphics({ eventMode: 'none' });
  private area?: ReturnType<typeof parkArea>;
  private theme?: MapTheme;
  private zoomLevel = 1;
  private tinted = true;
  private tiles?: TileIndex;
  private share?: readonly MetricValue[] | null;

  constructor() {
    super({ eventMode: 'none' });
    this.addChild(this.fill, this.band, this.line);
  }

  setShare(share: readonly MetricValue[] | null, tiles: TileIndex, fog: readonly boolean[]): void {
    if (share === this.share && tiles === this.tiles) return;
    this.share = share;
    this.tiles = tiles;
    this.area = share ? parkArea(share, tiles, fog) : undefined;
    this.drawFill();
    this.drawLine();
  }

  /** The tint repeats the national park lens: hide it there and keep the outline. */
  setTint(visible: boolean): void {
    this.tinted = visible;
    this.fill.visible = visible;
  }

  setTheme(theme: MapTheme): void {
    if (theme === this.theme) return;
    this.theme = theme;
    this.drawFill();
    this.drawLine();
  }

  zoom(zoom: number): void {
    if (zoom === this.zoomLevel) return;
    this.zoomLevel = zoom;
    this.drawLine();
  }

  get hasArea(): boolean {
    return !!this.area?.tint.length;
  }

  private drawFill(): void {
    this.fill.clear();
    this.fill.visible = this.tinted;
    if (!this.area || !this.theme) return;
    const { fill, fillAlpha } = this.theme.park;
    // Four alpha steps keep the number of fills small.
    const { q, r } = this.tiles!;
    for (const step of [1, 2, 3, 4]) {
      const tiles = this.area.tint.filter(
        ({ share }) => Math.min(4, Math.ceil(share * 4)) === step,
      );
      if (!tiles.length) continue;
      for (const { tile } of tiles) {
        this.fill.poly(vertices(q[tile], r[tile]).flatMap(([x, y]) => mapPoint(x, y)));
      }
      this.fill.fill({ color: fill, alpha: fillAlpha * (0.25 + 0.75 * (step / 4)) });
    }
  }

  private drawLine(): void {
    this.line.clear();
    this.band.clear();
    if (!this.area || !this.theme || !this.area.outline.length || !this.tiles) return;
    const { fill, line, lineAlpha } = this.theme.park;
    const zoom = this.zoomLevel;
    // A band inside the park edge, like the state borders: a few pixels wide at every zoom.
    const bandPx = Math.max(2.5, Math.min(9, zoom * 0.08));
    const t = Math.min(0.35, (2 * bandPx) / zoom);
    const { q, r } = this.tiles;
    for (const { tile, from, to } of this.area.outline) {
      const [cx, cy] = mapPoint(...center(q[tile], r[tile]));
      const [ax, ay] = mapPoint(...from);
      const [bx, by] = mapPoint(...to);
      this.band.poly([
        ax,
        ay,
        bx,
        by,
        bx + (cx - bx) * t,
        by + (cy - by) * t,
        ax + (cx - ax) * t,
        ay + (cy - ay) * t,
      ]);
      this.line.moveTo(ax, ay).lineTo(bx, by);
    }
    this.band.fill({ color: fill, alpha: this.theme.park.bandAlpha });
    const width = Math.max(1.1, Math.min(2.2, zoom * 0.04)) / zoom;
    // On the smallest overviews the hex steps of the outline would read as noise: fade it.
    const alpha = lineAlpha * Math.min(1, Math.max(0.35, zoom / 9));
    this.line.stroke({ color: line, alpha, width, join: 'round', cap: 'round' });
  }
}
