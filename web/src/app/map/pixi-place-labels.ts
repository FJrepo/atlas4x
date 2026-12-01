import { Container, Graphics, Sprite, Texture } from 'pixi.js';
import { WIDTH, type Bbox } from '../core/grid/grid';
import { compactCount, type Language } from '../core/format';
import { messageText } from '../core/i18n/i18n';
import { regionalOrder } from '../core/release/label-priority';
import type { MunicipalityLabel } from '../core/release/places';
import type { ClosePlace } from './close-place-anchors';
import {
  BANNER_MIN_HEX_PX,
  bannerSize,
  CHIP_GAP,
  CHIP_HEIGHT,
  CHIP_MIN_HEX_PX,
  hasBannerChips,
  type LabelChip,
} from './label-banner';
import { LIGHT_THEME, type MapTheme } from './map-theme';
import {
  labelFits,
  labelBox,
  LABEL_BACKPLATE_MIN_HEX_PX,
  municipalityLabelMinZoom,
  overviewLabelClearance,
  waterShare,
  REGIONAL_MIN_HEX_PX,
  placeLabels,
  placeTargetContains,
  placementBoxes,
  type Placement,
  type PlaceLabelTarget,
  type ScreenArea,
  type WaterTest,
} from './place-labels';
import { CLOSE_LABEL_MIN_HEX_PX } from './terrain-detail';
import { mapPoint } from './camera-transform';
import {
  BADGE_FONT,
  bannerSprite,
  bannerStyle,
  chipCaption,
  CHIP_FONT,
  closeLabelTier,
  dotSprite,
  textSprite,
  TIERS,
  type LabelVariant,
} from './place-label-sprites';

const CACHE_SIZE = 160;
const SPRITES_PER_FRAME = 4;
const LABEL_GAP = 2;
const LABEL_FADE_MS = 150;
/** Village labels (below 10,000 residents, no district guarantee): landmarks may displace them. */
const MINOR_TIER = 6;

interface Size {
  width: number;
  height: number;
}

interface Label {
  id: string;
  tile: number;
  name: string;
  /** Dot position in map units (tile widths). */
  mapX: number;
  mapY: number;
  width: number;
  height: number;
  radius: number;
  tier: MunicipalityLabel['tier'];
  population: number;
  minZoom: number;
  visibleLastDraw?: boolean;
  rowGap: number;
  priority: boolean;
  banner: boolean;
  siteArt?: ClosePlace['siteArt'];
  badge: string;
  badgeWidth: number;
  nameWidth: number;
  chips: LabelChip[];
  chipWidths: number[];
  /** Sizes of the text, backplate, banner and banner with chips. */
  sizes: Record<LabelVariant, Size>;
  /** The variant of the current sprite. */
  spriteVariant?: LabelVariant;
  nameOnly?: boolean;
  sprite?: Sprite;
  /** Sprites drawn so far, by variant. */
  variants: Partial<Record<LabelVariant, Sprite>>;
  dot?: Sprite;
}

/** A label in screen pixels for one placement pass. */
interface ScreenLabel {
  label: Label;
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
  rowGap: number;
  priority: boolean;
  backplate: boolean;
  textClearance: number;
  artGap?: number;
  nameOnly?: boolean;
}

export class PixiPlaceLabels extends Container {
  /** National order: region winners, then population. */
  private labels: Label[] = [];
  /** Regional order (tier 3 visible): region winners, district winners, then population. */
  private regional: Label[] = [];
  private shown: Placement<ScreenLabel>[] = [];
  private pending: Placement<ScreenLabel>[] = [];
  private readonly leaders = new Graphics({ eventMode: 'none' });
  private offsetX = 0;
  private offsetY = 0;
  private placedZoom = 0;
  private drawnZoom = 0;
  private measureContext?: CanvasRenderingContext2D;
  private readonly rowGaps = new Map<MunicipalityLabel['tier'], number>();
  private readonly cached = new Set<Label>();
  private resolution = 1;
  private dotTextures = new Map<number, Texture>();
  private places: readonly ClosePlace[] = [];
  private theme: MapTheme = LIGHT_THEME;
  private language: Language = 'en';
  private chipValues = new Map<string, LabelChip[]>();
  private chipsShown = false;
  private bannersShown = false;
  private backplatesShown = false;
  private closeLabels = false;
  private readonly fading = new Map<Label, number>();
  private landmarkMunicipalities: ReadonlySet<string> = new Set();
  water: WaterTest = () => false;
  covered: (bounds: Bbox) => boolean = () => true;
  focusedPlace?: string;
  private suppressed: ReadonlySet<string> = new Set();

  constructor() {
    super({ eventMode: 'none' });
    this.addChild(this.leaders);
  }

  /** Theme colours and the language of the population badges. Redraws every label. */
  setStyle(theme: MapTheme, language: Language): void {
    if (theme === this.theme && language === this.language) return;
    this.theme = theme;
    this.language = language;
    this.clearDots();
    this.setPlaces(this.places);
  }

  /** Key values for the banner chips, by municipality ID. */
  setChips(chips: ReadonlyMap<string, LabelChip[]>): void {
    this.chipValues = new Map(chips);
    // Only the banners' chip variant changes: keep every other sprite and measurement.
    const measure = this.textMeasure();
    measure.font = CHIP_FONT;
    for (const label of this.labels) {
      if (!label.banner || !label.rowGap) continue;
      label.chips = hasBannerChips(label.tier) ? (this.chipValues.get(label.id) ?? []) : [];
      label.chipWidths = label.chips.map(
        (chip) => Math.ceil(measure.measureText(chipCaption(chip, this.language)).width) + 24,
      );
      label.sizes.chips = bannerSize(
        label.nameWidth,
        label.badgeWidth,
        bannerStyle(label.tier).height,
        label.chipWidths,
      );
      const stale = label.variants.chips;
      if (!stale) continue;
      if (label.sprite === stale) {
        label.sprite = undefined;
        label.spriteVariant = undefined;
      }
      stale.destroy({ texture: true, textureSource: true });
      delete label.variants.chips;
    }
  }

  setPlaces(places: readonly ClosePlace[]): void {
    this.clearLabels();
    this.places = places;
    const byPlace = new Map<MunicipalityLabel, Label>();
    this.labels = places.map((place) => {
      const { id, tile, name, point, overview, population, siteArt } = place;
      const landmark = this.landmarkMunicipalities.has(id);
      const tier = landmark && !overview ? closeLabelTier(place.tier) : place.tier;
      const [mapX, mapY] = mapPoint(...point);
      const label: Label = {
        id,
        tile,
        name,
        mapX,
        mapY,
        width: 0,
        height: 0,
        radius: TIERS[tier].radius,
        tier,
        population,
        minZoom: municipalityLabelMinZoom({ ...place, landmark }),
        rowGap: 0,
        priority: tier <= 5 || !!siteArt,
        banner: (overview || siteArt === 'industry') && population > 0,
        siteArt,
        badge: '',
        badgeWidth: 0,
        nameWidth: 0,
        chips: [],
        chipWidths: [],
        sizes: {} as Label['sizes'],
        variants: {},
      };
      byPlace.set(place, label);
      return label;
    });
    this.regional = regionalOrder(places).map((place) => byPlace.get(place)!);
  }

  setLandmarkMunicipalities(ids: ReadonlySet<string>): void {
    const previous = this.landmarkMunicipalities;
    if (ids.size === previous.size && [...ids].every((id) => previous.has(id))) return;
    this.landmarkMunicipalities = ids;
    // Keep the already rendered labels when the lazy landmark metadata arrives.
    for (const [index, place] of this.places.entries()) {
      const landmark = ids.has(place.id);
      if (place.overview || landmark === previous.has(place.id)) continue;
      const label = this.labels[index];
      label.minZoom = municipalityLabelMinZoom({ ...place, landmark });
      const tier = landmark ? closeLabelTier(place.tier) : place.tier;
      if (tier === label.tier) continue;
      label.tier = tier;
      label.radius = TIERS[tier].radius;
      label.priority = tier <= 5 || !!label.siteArt;
      label.rowGap = 0;
      if (this.cached.delete(label)) this.removeLabel(label);
    }
  }

  private textMeasure(): CanvasRenderingContext2D {
    return (this.measureContext ??= document.createElement('canvas').getContext('2d')!);
  }

  private measure(label: Label): void {
    const context = this.textMeasure();
    const { tier, name, population, id } = label;
    const style = TIERS[tier];
    context.font = style.font;
    let rowGap = this.rowGaps.get(tier);
    if (rowGap === undefined) {
      rowGap = Math.ceil(context.measureText('n').width) + 1;
      this.rowGaps.set(tier, rowGap);
    }
    label.rowGap = rowGap;
    const text = { width: Math.ceil(context.measureText(name).width) + 8, height: style.height };
    label.sizes = { text, backplate: text, close: text, banner: text, chips: text };
    if (!label.banner) return;
    const { font, height } = bannerStyle(tier);
    context.font = font;
    label.nameWidth = Math.ceil(context.measureText(name).width);
    label.badge = compactCount(population, this.language);
    context.font = BADGE_FONT;
    label.badgeWidth = Math.ceil(context.measureText(label.badge).width) + 16;
    label.sizes.banner = bannerSize(label.nameWidth, label.badgeWidth, height);
    label.chips = hasBannerChips(tier) ? (this.chipValues.get(id) ?? []) : [];
    context.font = CHIP_FONT;
    label.chipWidths = label.chips.map(
      (chip) => Math.ceil(context.measureText(chipCaption(chip, this.language)).width) + 24,
    );
    label.sizes.chips = bannerSize(label.nameWidth, label.badgeWidth, height, label.chipWidths);
  }

  private clearLabels(): void {
    for (const label of this.cached) this.removeLabel(label);
    this.cached.clear();
    this.shown = [];
    this.pending = [];
    this.fading.clear();
  }

  private clearDots(): void {
    for (const texture of this.dotTextures.values()) texture.destroy(true);
    this.dotTextures.clear();
  }

  private variant(label: Label): LabelVariant {
    if (label.nameOnly) return this.backplatesShown ? 'backplate' : 'text';
    if (!label.banner || !this.bannersShown) {
      return this.closeLabels ? 'close' : this.backplatesShown ? 'backplate' : 'text';
    }
    return this.chipsShown && label.chips.length > 0 ? 'chips' : 'banner';
  }

  private removeLabel(label: Label): void {
    for (const sprite of Object.values(label.variants)) {
      sprite.destroy({ texture: true, textureSource: true });
    }
    label.variants = {};
    label.dot?.destroy();
    label.sprite = undefined;
    label.spriteVariant = undefined;
    label.dot = undefined;
  }

  override destroy(): void {
    this.clearLabels();
    this.clearDots();
    this.leaders.destroy();
    super.destroy();
  }

  place(
    offsetX: number,
    offsetY: number,
    zoom: number,
    fitZoom: number,
    area: ScreenArea,
    resolution: number,
    exclusions: readonly ScreenArea[],
    screenWidth: number,
    siteBoxes: readonly ScreenArea[] = [],
    settlement?: (box: ScreenArea) => boolean,
    river?: (box: ScreenArea) => boolean,
  ): void {
    if (!this.labels.length) return;
    if (resolution !== this.resolution) {
      this.clearLabels();
      this.clearDots();
      this.resolution = resolution;
    }
    const ratio = Math.max(1, zoom / fitZoom);
    const limit = Math.min(
      100,
      Math.max(2, Math.ceil(Math.min(26, this.labels.length / 2) * ratio)),
    );
    this.offsetX = offsetX;
    this.offsetY = offsetY;
    this.placedZoom = zoom;
    this.drawnZoom = zoom;
    this.chipsShown = zoom >= CHIP_MIN_HEX_PX;
    this.bannersShown = zoom >= BANNER_MIN_HEX_PX;
    this.backplatesShown = zoom >= LABEL_BACKPLATE_MIN_HEX_PX;
    this.closeLabels = zoom >= CLOSE_LABEL_MIN_HEX_PX;
    // zoom is CSS pixels per tile width (map units are tile widths)
    const regional = zoom >= REGIONAL_MIN_HEX_PX;
    const candidates = [
      ...this.visibleLabels(
        offsetX,
        offsetY,
        zoom,
        area,
        regional,
        overviewLabelClearance(zoom, screenWidth),
        !!settlement,
      ),
    ];
    if (this.closeLabels) {
      const placePriority = ({ label }: ScreenLabel) =>
        label.id === this.focusedPlace ? 0 : label.tier <= 2 ? 1 : label.siteArt ? 2 : 3;
      candidates.sort((a, b) => placePriority(a) - placePriority(b));
    }
    const toWorld = (x: number, y: number): [number, number] => [
      ((x - offsetX) / zoom) * 5000,
      (-(y - offsetY) / zoom) * 5000,
    ];
    const placements = placeLabels(
      candidates,
      area,
      LABEL_GAP,
      limit,
      exclusions,
      (text, label) => {
        const bankCost =
          label.label.banner && this.bannersShown
            ? this.bannerCost(text, label.x, label.y, offsetX, offsetY, zoom, !!label.nameOnly)
            : 0;
        if (!Number.isFinite(bankCost)) return Infinity;
        const water = waterShare(text, toWorld, this.water);
        const siteOverlap = labelFits(text, area, siteBoxes) ? 0 : 10;
        const lineOverlap = label.artGap && river?.(text) ? 4 : 0;
        const cost =
          bankCost +
          water * (label.label.siteArt === 'landmark' ? 18 : 1) +
          siteOverlap +
          lineOverlap;
        if (!label.artGap || !settlement?.(text)) return cost;
        // Prefer a clear side, then the smallest roof overlap if the surrounding tiles are built up.
        const { left, top, right, bottom } = text;
        const dx = (right - left) / 4;
        const dy = (bottom - top) / 2;
        let hits = 0;
        for (let col = 0; col < 4; col++) {
          for (let row = 0; row < 2; row++) {
            const x = left + col * dx;
            const y = top + row * dy;
            if (settlement({ left: x, top: y, right: x + dx, bottom: y + dy })) hits++;
          }
        }
        return cost + 8 + hits;
      },
      (candidate) =>
        candidate.label.banner && this.bannersShown
          ? {
              ...candidate,
              ...candidate.label.sizes.backplate,
              nameOnly: true,
              backplate: true,
              artGap: undefined,
            }
          : undefined,
    );
    const next = new Set(placements.map(({ label }) => label.label));
    for (const {
      label: { label },
    } of this.shown) {
      this.hide(label);
      if (!next.has(label)) {
        label.visibleLastDraw = false;
        this.fading.delete(label);
      }
    }
    this.suppressed = new Set();
    this.shown = placements;
    this.pending = [];
    for (const placement of placements) {
      const label = placement.label.label;
      label.nameOnly = placement.label.nameOnly;
      // Each variant keeps its own sprite for zooming back and forth.
      const variant = this.variant(label);
      if (label.sprite && label.spriteVariant !== variant) {
        label.sprite.visible = false;
        label.sprite = label.variants[variant];
        label.spriteVariant = variant;
      }
      if (label.sprite && label.dot) this.positionSprite(placement);
      else this.pending.push(placement);
    }
  }

  /**
   * Padded text and dot boxes of the labels from the last `place`, in that call's screen frame:
   * `fixed` for towns, banners and every dot, `minor` (by municipality id) for the texts of
   * small villages (tier 6), which a landmark may displace.
   */
  occupiedBoxes(offsetX: number, offsetY: number, zoom: number) {
    const fixed: ScreenArea[] = [];
    const minor: { id: string; boxes: ScreenArea[] }[] = [];
    const dx = offsetX - this.offsetX;
    const dy = offsetY - this.offsetY;
    const dz = zoom - this.placedZoom;
    for (const placement of this.shown) {
      const label = placement.label.label;
      if (zoom < label.minZoom) continue;
      const [text, dot] = placementBoxes(
        this.shift(placement, dx + label.mapX * dz, dy + label.mapY * dz),
        LABEL_GAP,
      );
      const variant = this.variant(label);
      if (label.tier === MINOR_TIER && variant !== 'banner' && variant !== 'chips') {
        minor.push({ id: label.id, boxes: [text, dot] });
      } else fixed.push(text, dot);
    }
    return { fixed, minor };
  }

  /** Hides these labels (municipality ids) until the next `place`: landmarks displaced them. */
  suppress(ids: Iterable<string>): void {
    this.suppressed = new Set(ids);
    for (const { label } of this.shown) {
      if (this.suppressed.has(label.label.id)) this.hide(label.label);
    }
  }

  get hasPending(): boolean {
    return this.pending.length > 0;
  }

  get isFading(): boolean {
    return this.fading.size > 0;
  }

  fade(now: number, reducedMotion: boolean): boolean {
    if (!this.fading.size) return false;
    for (const [label, start] of this.fading) {
      const alpha = reducedMotion ? 1 : Math.min(1, (now - start) / LABEL_FADE_MS);
      if (label.sprite) label.sprite.alpha = alpha;
      if (label.dot) label.dot.alpha = alpha;
      if (alpha === 1) this.fading.delete(label);
    }
    return true;
  }

  /** Names whose text and anchor are visible on the stage after the most recent draw. */
  get visibleNames(): string[] {
    return this.shown.flatMap(({ label: { label } }) =>
      label.sprite?.visible && label.dot?.visible ? [label.name] : [],
    );
  }

  /** Names drawn as town banners for the current view. */
  get visibleBanners(): string[] {
    return this.shown.flatMap(({ label: { label } }) =>
      (label.spriteVariant === 'banner' || label.spriteVariant === 'chips') && label.sprite?.visible
        ? [label.name]
        : [],
    );
  }

  get visibleChipNames(): string[] {
    return this.shown.flatMap(({ label: { label } }) =>
      label.spriteVariant === 'chips' && label.sprite?.visible ? [label.name] : [],
    );
  }

  private badgeReadings(label: Label): string[] {
    const lang = this.language;
    const readings = [
      messageText('bannerLegend', lang) + ': ' + Math.round(label.population).toLocaleString(lang),
    ];
    if (label.spriteVariant === 'chips') {
      for (const { icon, text } of label.chips) {
        readings.push(
          messageText(icon === 'jobs' ? 'legendJobs' : 'legendTertiary', lang) + ': ' + text,
        );
      }
    }
    return readings;
  }

  get visibleBadges(): string[] {
    return this.shown.flatMap(({ label: { label } }) =>
      label.sprite?.visible && (label.spriteVariant === 'banner' || label.spriteVariant === 'chips')
        ? [label.name + ' · ' + this.badgeReadings(label).join(' · ')]
        : [],
    );
  }

  visibleTargets(): PlaceLabelTarget[] {
    return this.shown.flatMap(({ label: { label } }) => {
      const { id, name, tile, sprite, dot, radius } = label;
      if (!sprite?.visible || !dot?.visible || sprite.alpha === 0) return [];
      const bounds = labelBox(sprite.x + this.x, sprite.y + this.y, sprite.width, sprite.height, 0);
      let text = bounds;
      let chips: ScreenArea[] | undefined;
      if (label.spriteVariant === 'chips') {
        const plate = label.sizes.banner;
        text = { ...bounds, right: bounds.left + plate.width, bottom: bounds.top + plate.height };
        let left = bounds.left + label.badgeWidth / 2 + 5;
        const top = bounds.top + plate.height - 1 + CHIP_GAP;
        chips = label.chipWidths.map((width) => {
          const box = { left, top, right: left + width, bottom: top + CHIP_HEIGHT };
          left += width + CHIP_GAP;
          return box;
        });
      }
      return [
        {
          id,
          name,
          tile,
          text,
          chips,
          readings:
            label.spriteVariant === 'banner' || chips ? this.badgeReadings(label) : undefined,
          dot: { x: dot.x + this.x, y: dot.y + this.y, radius: radius + 0.7 },
        },
      ];
    });
  }

  pick(x: number, y: number): PlaceLabelTarget | undefined {
    return this.visibleTargets().find((target) => placeTargetContains(target, x, y));
  }

  get texturePixels(): number {
    let bytes = 0;
    for (const { variants } of this.cached) {
      for (const sprite of Object.values(variants)) {
        bytes += sprite.texture.source.pixelWidth * sprite.texture.source.pixelHeight * 4;
      }
    }
    return bytes;
  }

  draw(
    offsetX: number,
    offsetY: number,
    zoom: number,
    area: ScreenArea,
    exclusions: readonly ScreenArea[],
    now: number,
    reducedMotion: boolean,
  ): void {
    const dx = offsetX - this.offsetX;
    const dy = offsetY - this.offsetY;
    this.position.set(dx, dy);
    const dz = zoom - this.placedZoom;
    for (const placement of this.pending.splice(0, SPRITES_PER_FRAME)) {
      const label = placement.label.label;
      const variant = this.variant(label);
      label.sprite = label.variants[variant] ?? this.makeSprite(label);
      label.spriteVariant = variant;
      label.dot ??= this.makeDot(label);
      this.positionSprite(placement, dz);
    }

    const reproject = this.drawnZoom !== zoom;
    this.drawnZoom = zoom;
    const occupied: ScreenArea[] = [];
    this.leaders.clear();
    for (const placement of this.shown) {
      const { label } = placement.label;
      const { sprite, dot } = label;
      if (!sprite || !dot) continue;
      const shiftX = label.mapX * dz;
      const shiftY = label.mapY * dz;
      if (reproject) this.positionAnchors(placement, shiftX, shiftY);
      const boxes = placementBoxes(this.shift(placement, dx + shiftX, dy + shiftY), LABEL_GAP);
      const visible =
        !this.suppressed.has(label.id) &&
        zoom >= label.minZoom &&
        (!dz ||
          !label.banner ||
          !this.bannersShown ||
          Number.isFinite(
            this.bannerCost(
              boxes[0],
              dot.x + dx,
              dot.y + dy,
              offsetX,
              offsetY,
              zoom,
              !!label.nameOnly,
            ),
          )) &&
        boxes.every(
          (box) => labelFits(box, area, exclusions) && (dz >= 0 || labelFits(box, area, occupied)),
        );
      if (visible && dz < 0) occupied.push(...boxes);
      sprite.visible = visible;
      dot.visible = visible;
      if (!visible) this.fading.delete(label);
      else if (!label.visibleLastDraw && label.minZoom > 0 && !reducedMotion) {
        this.fading.set(label, now);
      }
      label.visibleLastDraw = visible;
      if (!this.fading.has(label)) sprite.alpha = dot.alpha = 1;
      if (visible && placement.label.artGap) this.drawLeader(label, sprite, dot);
    }
    for (const label of this.cached) {
      if (this.cached.size <= CACHE_SIZE) break;
      this.removeLabel(label);
      this.cached.delete(label);
    }
  }

  private bannerCost(
    box: ScreenArea,
    dotX: number,
    dotY: number,
    offsetX: number,
    offsetY: number,
    zoom: number,
    nameOnly: boolean,
  ): number {
    const middleX = (box.left + box.right) / 2;
    const middleY = (box.top + box.bottom) / 2;
    const reach = Math.min(64, Math.max(32, zoom * 0.55));
    if (Math.hypot(middleX - dotX, middleY - dotY) > reach) return Infinity;
    const scale = WIDTH / zoom;
    if (
      this.covered([
        (box.left - 1 - offsetX) * scale,
        (offsetY - box.bottom - 1) * scale,
        (box.right + 1 - offsetX) * scale,
        (offsetY - box.top + 1) * scale,
      ])
    )
      return 0;
    // Overview letters can straddle a coastal or border dot. Prefer domestic ink first.
    // The plate and every chip always need the entire footprint in coverage.
    if (nameOnly && zoom < LABEL_BACKPLATE_MIN_HEX_PX) {
      const x = (middleX - offsetX) * scale,
        y = (offsetY - middleY) * scale;
      return this.covered([x, y, x, y]) ? 100 : 200;
    }
    return Infinity;
  }

  private drawLeader(label: Label, banner: Sprite, dot: Sprite): void {
    const { width, height } = label.sizes.banner;
    // The banner plate starts at the left/top of the complete chip texture.
    const left = banner.x - banner.width / 2;
    const top = banner.y - banner.height / 2;
    const x = Math.max(left, Math.min(left + width, dot.x));
    const y = Math.max(top, Math.min(top + height, dot.y));
    if (Math.hypot(x - dot.x, y - dot.y) <= label.radius + 6) return;
    this.leaders
      .moveTo(dot.x, dot.y)
      .lineTo(x, y)
      .stroke({ color: this.theme.labelHalo, width: 2.5, alpha: 0.85 });
    this.leaders
      .moveTo(dot.x, dot.y)
      .lineTo(x, y)
      .stroke({ color: this.theme.labelInk, width: 1, alpha: 0.85 });
  }

  private shift(placement: Placement<ScreenLabel>, dx: number, dy: number): Placement<ScreenLabel> {
    return {
      label: { ...placement.label, x: placement.label.x + dx, y: placement.label.y + dy },
      textX: placement.textX + dx,
      textY: placement.textY + dy,
    };
  }

  private hide(label: Label): void {
    if (label.sprite) label.sprite.visible = false;
    if (label.dot) label.dot.visible = false;
  }

  private positionAnchors(
    { label: { label, x, y }, textX, textY }: Placement<ScreenLabel>,
    dx: number,
    dy: number,
  ): void {
    label.sprite!.position.set(Math.round(textX) + dx, Math.round(textY) + dy);
    label.dot!.position.set(x + dx, y + dy);
  }

  private positionSprite(placement: Placement<ScreenLabel>, dz = 0): void {
    const { label } = placement.label;
    this.positionAnchors(placement, label.mapX * dz, label.mapY * dz);
    const visible = !this.suppressed.has(label.id);
    label.sprite!.visible = visible;
    label.dot!.visible = visible;
    this.cached.delete(label);
    this.cached.add(label);
  }

  private *visibleLabels(
    offsetX: number,
    offsetY: number,
    zoom: number,
    area: ScreenArea,
    regional: boolean,
    textClearance: number,
    artVisible: boolean,
  ): Generator<ScreenLabel> {
    for (const label of regional ? this.regional : this.labels) {
      if (zoom < label.minZoom) continue;
      const x = label.mapX * zoom + offsetX;
      const y = label.mapY * zoom + offsetY;
      if (x >= area.left && x <= area.right && y >= area.top && y <= area.bottom) {
        label.nameOnly = false;
        if (!label.rowGap) this.measure(label);
        const variant = this.variant(label);
        if (variant === 'close' && label.sizes.close === label.sizes.text) {
          const style = TIERS[closeLabelTier(label.tier)];
          const context = this.textMeasure();
          context.font = style.font;
          label.sizes.close = {
            width: Math.ceil(context.measureText(label.name).width) + 8,
            height: style.height,
          };
        }
        const { width, height } = label.sizes[variant];
        label.width = width;
        label.height = height;
        const { radius, rowGap, priority } = label;
        yield {
          label,
          x,
          y,
          width,
          height,
          radius,
          rowGap,
          priority,
          backplate: variant === 'backplate' || variant === 'close',
          textClearance,
          artGap:
            artVisible && this.closeLabels && (label.banner || label.siteArt)
              ? Math.min(12, zoom * 0.12)
              : undefined,
        };
      }
    }
  }

  private makeSprite(label: Label): Sprite {
    const variant = this.variant(label);
    const sprite = this.addChild(
      variant === 'banner' || variant === 'chips'
        ? bannerSprite(label, variant === 'chips', this.theme, this.resolution, this.language)
        : textSprite(label, this.theme, this.resolution, variant),
    );
    label.variants[variant] = sprite;
    return sprite;
  }

  private makeDot({ radius }: Label): Sprite {
    return this.addChild(dotSprite(radius, this.theme, this.resolution, this.dotTextures));
  }
}
