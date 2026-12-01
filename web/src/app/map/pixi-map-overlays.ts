import { drawClosure, type StrategyMarker } from '../strategy/closure-marker';
import type { Closure } from '../strategy/movement-graph';
import { Container, Graphics, GraphicsPath, Text } from 'pixi.js';
import { center, neighbour, tileKey, vertices, WIDTH } from '../core/grid/grid';
import type { TileIndex } from '../core/release/release';
import { crossingStrokes, type CrossingMark, type CrossingStroke } from './crossing-style';
import { hexBoundary } from './hex-boundary';
import type { FeatureMarker, MapCamera, UnitOutlineLevel } from './map-renderer';
import { LIGHT_THEME, type MapTheme } from './map-theme';
import { CROSSING_PAINT } from './route-style';
import { TileLineClip } from './tile-line-clip';
import { mapPoint } from './camera-transform';
import { intersectsLabelBox, labelFits, labelOffsets, type ScreenArea } from './place-labels';

const CROSSING_DASHES = [
  [0, 0.24],
  [0.38, 0.62],
  [0.76, 1],
] as const;

// CSS pixel widths, scaled back into map space on zoom.
const UNIT_OUTLINE_WIDTHS = {
  municipality: [2.5, 5.5],
  district: [3, 6.5],
  state: [3.5, 7.5],
} as const;
const SELECTION_EMPHASIS_MS = 180;
const CLAMPED_SELECTION_MS = 1000;
const CLAMPED_SELECTION_OPACITY = 0.42;
const MIN_SELECTION_WIDTH = 15;
const SELECTION_TAG_MAX_ZOOM = 24;
const TAG_HEIGHT = 22;
const TAG_GAP = 5;

export class PixiMapOverlays {
  private readonly crossings = new Graphics({ eventMode: 'none', visible: false });
  readonly corridorClip = new TileLineClip();
  readonly lakes = new Graphics({ eventMode: 'none' });
  readonly unesco = new Graphics({ eventMode: 'none' });
  readonly unitSelection = new Container({ eventMode: 'none' });
  private readonly unitFill = new Graphics({ eventMode: 'none' });
  private readonly unitOutlineStroke = new Graphics({ eventMode: 'none' });
  private unitPath?: GraphicsPath;
  readonly horizon = new Graphics({ eventMode: 'none', visible: false });
  readonly selection = new Container({ eventMode: 'none', visible: false });
  private readonly selectionOutline = new Graphics({ eventMode: 'none' });
  private readonly selectionEmphasis = new Graphics({ eventMode: 'none', visible: false });
  readonly selectionTagLeader = new Graphics({ eventMode: 'none', visible: false });
  readonly selectionTag = new Container({ eventMode: 'none', visible: false });
  private readonly tagPlate = new Graphics({ eventMode: 'none' });
  private readonly tagText = new Text({
    style: { fontFamily: 'system-ui, sans-serif', fontSize: 12, fontWeight: '600' },
    anchor: { x: 0, y: 0.5 },
  });
  private tagWidth = 0;
  private emphasisUntil = 0;
  private clampedSelection = false;
  private tiles?: TileIndex;
  private horizonTiles: readonly number[] = [];
  private theme = LIGHT_THEME;
  private fogTiles: readonly boolean[] = [];
  private marks: readonly CrossingMark[] = [];
  private crossingsBuilt = false;
  private unescoMarkers: readonly FeatureMarker[] = [];
  private lakeMarkers: readonly FeatureMarker[] = [];
  private selected: number | null = null;
  private selectedUnitTiles: readonly number[] = [];
  private unitLevel: UnitOutlineLevel = 'municipality';
  private closureMarker?: StrategyMarker;

  constructor(
    private readonly camera: MapCamera,
    private readonly changed: () => void,
  ) {
    this.corridorClip.addChild(this.crossings);
    this.unitSelection.addChild(this.unitFill, this.unitOutlineStroke);
    this.selection.addChild(this.selectionEmphasis, this.selectionOutline);
    this.selectionTag.addChild(this.tagPlate, this.tagText);
  }

  setTiles(tiles: TileIndex, fogTiles: readonly boolean[]): void {
    this.tiles = tiles;
    this.fogTiles = fogTiles;
    this.setCrossings([]);
    this.setLakeMarkers([]);
    this.setUnescoMarkers([]);
    this.setSelection(null);
    this.setUnitOutline([]);
    this.setStrategyClosure(null);
    this.setHorizon([]);
  }

  setTheme(theme: MapTheme): void {
    this.theme = theme;
    this.styleSelectionTag();
    const { zoom } = this.camera.getView();
    this.drawSelection(zoom);
    this.drawUnitFill();
    this.drawUnitOutline(zoom);
    this.drawHorizon();
  }

  setHorizon(indices: readonly number[]): void {
    this.horizonTiles = indices;
    this.drawHorizon();
    this.changed();
  }

  private drawHorizon(): void {
    const { horizon, horizonTiles, tiles } = this;
    horizon.clear();
    horizon.visible = !!tiles && horizonTiles.length > 0;
    if (!horizon.visible || !tiles) return;
    for (const tile of horizonTiles) {
      horizon.poly(vertices(tiles.q[tile], tiles.r[tile]).flatMap(([x, y]) => mapPoint(x, y)));
    }
    const light = this.theme.id === 'light';
    horizon
      .fill({ color: light ? 0xf3ba36 : 0xffd378, alpha: light ? 0.46 : 0.39 })
      .stroke({ color: light ? 0x9a5b12 : 0xffd378, alpha: 0.58, width: 0.075 });
  }

  zoom(zoom: number): void {
    this.crossings.alpha = 1 - 0.26 * Math.max(0, Math.min(1, (zoom - 50) / 70));
    this.drawSelection(zoom);
    if (this.unitPath && this.unitLevel !== 'lake' && this.unitLevel !== 'site')
      this.drawUnitOutline(zoom);
    if (this.lakeMarkers.length) this.drawLakeMarkers(zoom);
    if (this.unescoMarkers.length) this.drawUnescoMarkers(zoom);
    this.closureMarker?.draw(zoom);
  }

  setStrategyClosure(closure: Closure | null): Graphics | undefined {
    if (!closure && !this.closureMarker) return undefined;
    if (closure && this.tiles) {
      const graphic = this.closureMarker?.graphic ?? new Graphics({ eventMode: 'none' });
      this.closureMarker = drawClosure(graphic, this.tiles, closure);
      this.closureMarker.draw(this.camera.getView().zoom);
    } else {
      this.closureMarker?.graphic.destroy();
      this.closureMarker = undefined;
    }
    this.changed();
    return this.closureMarker?.graphic;
  }

  get crossingCount(): number {
    return this.marks.length;
  }

  get corridorsVisible(): boolean {
    return this.crossings.visible;
  }

  setCrossings(marks: readonly CrossingMark[]): void {
    this.marks = marks;
    this.crossings.clear();
    this.crossingsBuilt = false;
    this.setCorridorsVisible(false);
  }

  setCorridorsVisible(visible: boolean): void {
    this.crossings.visible = visible && this.crossingCount > 0;
    this.corridorClip.visible = this.crossings.visible;
    if (this.crossings.visible && !this.crossingsBuilt) this.drawCrossings();
    this.changed();
  }

  private drawCrossings(): void {
    type StyledStroke = CrossingStroke & { fromFog: boolean; toFog: boolean };
    const byMode: Record<CrossingStroke['mode'], StyledStroke[]> = { road: [], rail: [] };
    for (const mark of this.marks) {
      const { tile, dir } = mark;
      const q = this.tiles!.q[tile];
      const r = this.tiles!.r[tile];
      const next = neighbour(q, r, dir);
      const nextIndex = this.tiles?.byKey.get(tileKey(next.q, next.r));
      const fromFog = this.fogTiles[tile];
      const toFog = nextIndex === undefined || this.fogTiles[nextIndex];
      for (const stroke of crossingStrokes(q, r, mark)) {
        byMode[stroke.mode].push({ ...stroke, fromFog, toFog });
      }
    }
    for (const mode of ['road', 'rail'] as const) {
      const color = CROSSING_PAINT[mode];
      for (const fogged of [false, true]) {
        const alpha = fogged ? 0.45 : 1;
        const strokes = byMode[mode].filter(
          ({ fromFog, toFog }) => fromFog === fogged || toFog === fogged,
        );
        this.crossings.beginPath();
        for (const { from, to, pattern, fromFog, toFog } of strokes) {
          if (pattern === 'dotted') continue;
          const [x, y] = mapPoint(...from);
          const [endX, endY] = mapPoint(...to);
          const [dx, dy] = [endX - x, endY - y];
          const dashes = pattern === 'dashed' ? CROSSING_DASHES : [[0, 1]];
          for (const [start, end] of dashes) {
            const a = Math.max(start, fromFog === fogged ? 0 : 0.5);
            const b = Math.min(end, toFog === fogged ? 1 : 0.5);
            if (a < b) {
              this.crossings.moveTo(x + dx * a, y + dy * a).lineTo(x + dx * b, y + dy * b);
            }
          }
        }
        this.crossings.stroke({ color, width: CROSSING_PAINT.width, alpha });

        this.crossings.beginPath();
        for (const { from, to, pattern, fromFog, toFog } of strokes) {
          if (pattern !== 'dotted') continue;
          const [x, y] = mapPoint(...from);
          const [endX, endY] = mapPoint(...to);
          for (const t of [0, 0.25, 0.5, 0.75, 1]) {
            const dotFog = t < 0.5 ? fromFog : t > 0.5 ? toFog : fromFog && toFog;
            if (dotFog === fogged) {
              this.crossings.circle(
                x + (endX - x) * t,
                y + (endY - y) * t,
                CROSSING_PAINT.dotRadius,
              );
            }
          }
        }
        this.crossings.fill({ color, alpha });
      }
    }
    this.crossingsBuilt = true;
  }

  setUnescoMarkers(markers: readonly FeatureMarker[]): void {
    this.unescoMarkers = markers;
    this.drawUnescoMarkers(this.camera.getView().zoom);
    this.changed();
  }

  private drawUnescoMarkers(zoom: number): void {
    this.unesco.clear();
    if (!this.unescoMarkers.length) return;
    const radius = this.unescoRadius(zoom) / zoom;
    for (const { point } of this.unescoMarkers) {
      const [x, y] = mapPoint(...point);
      this.unesco
        .poly([x, y - radius, x + radius, y, x, y + radius, x - radius, y])
        .fill(0xffe6a0)
        .stroke({ color: 0x532a13, width: 1.5 / zoom });
    }
  }

  setLakeMarkers(markers: readonly FeatureMarker[]): void {
    this.lakeMarkers = markers;
    this.drawLakeMarkers(this.camera.getView().zoom);
    this.changed();
  }

  private drawLakeMarkers(zoom: number): void {
    this.lakes.clear();
    if (!this.lakeMarkers.length) return;
    const radius = this.lakeRadius(zoom) / zoom;
    for (const { point } of this.lakeMarkers) {
      const [x, y] = mapPoint(...point);
      this.lakes.circle(x, y, radius);
    }
    this.lakes.fill(0x216483).stroke({ color: 0xffffff, width: 1 / zoom });
  }

  private unescoRadius(zoom: number): number {
    return Math.max(4, Math.min(7, zoom * 0.16));
  }

  private lakeRadius(zoom: number): number {
    return Math.max(2, Math.min(5, zoom * 0.12));
  }

  pickFeatureMarker(screenX: number, screenY: number): FeatureMarker | undefined {
    if (!this.unescoMarkers.length && !this.lakeMarkers.length) return;
    const [x, y] = this.camera.screenToWorld(screenX, screenY);
    const { zoom } = this.camera.getView();
    const scale = zoom / WIDTH;
    const dx = (marker: FeatureMarker) => Math.abs(marker.point[0] - x) * scale;
    const dy = (marker: FeatureMarker) => Math.abs(marker.point[1] - y) * scale;
    // The diamonds are drawn above the circles. Include each marker's stroke in its hit area.
    return (
      this.unescoMarkers.find((marker) => dx(marker) + dy(marker) <= this.unescoRadius(zoom) + 1) ??
      this.lakeMarkers.find(
        (marker) => Math.hypot(dx(marker), dy(marker)) <= this.lakeRadius(zoom) + 0.5,
      )
    );
  }

  setSelection(index: number | null, animate = false, name = ''): void {
    if (index === this.selected && name === this.tagText.text) return;
    if (name !== this.tagText.text) {
      this.tagText.text = name;
      this.styleSelectionTag();
    }
    if (index === this.selected) {
      this.changed();
      return;
    }
    this.selected = index;
    this.selection.visible = index !== null;
    this.selectionEmphasis.visible = animate && index !== null;
    this.selectionEmphasis.alpha = 0.22;
    this.clampedSelection = false;
    this.emphasisUntil = this.selectionEmphasis.visible
      ? performance.now() + SELECTION_EMPHASIS_MS
      : 0;
    this.drawSelection(this.camera.getView().zoom);
    this.changed();
  }

  /** Temporarily drive the selected hex's fill from an interaction. Zero clears it. */
  setSelectionPulse(index: number, opacity: number): void {
    if (index !== this.selected) return;
    const wasVisible = this.selectionEmphasis.visible;
    this.emphasisUntil = 0;
    this.clampedSelection = false;
    this.selectionEmphasis.visible = opacity > 0;
    this.selectionEmphasis.alpha = opacity;
    if (this.selectionEmphasis.visible && !wasVisible)
      this.drawSelection(this.camera.getView().zoom);
    this.changed();
  }

  pulseClampedSelection(index: number): void {
    if (index !== this.selected) return;
    this.setSelectionPulse(index, CLAMPED_SELECTION_OPACITY);
    this.clampedSelection = true;
    this.emphasisUntil = performance.now() + CLAMPED_SELECTION_MS;
  }

  fadeSelection(reducedMotion: boolean): boolean {
    if (!this.selectionEmphasis.visible || !this.emphasisUntil) return false;
    const remaining = this.emphasisUntil - performance.now();
    if (this.clampedSelection) {
      this.selectionEmphasis.visible = remaining > 0;
      const progress = 1 - remaining / CLAMPED_SELECTION_MS;
      const opacity = reducedMotion
        ? CLAMPED_SELECTION_OPACITY
        : CLAMPED_SELECTION_OPACITY * (0.5 + 0.5 * Math.cos(Math.PI * progress));
      const changed = !this.selectionEmphasis.visible || opacity !== this.selectionEmphasis.alpha;
      this.selectionEmphasis.alpha = opacity;
      return changed;
    }
    this.selectionEmphasis.visible = !reducedMotion && remaining > 0;
    this.selectionEmphasis.alpha = 0.22 * Math.max(0, remaining / SELECTION_EMPHASIS_MS);
    return true;
  }

  setUnitOutline(indices: readonly number[], level: UnitOutlineLevel = 'municipality'): void {
    if (indices === this.selectedUnitTiles && level === this.unitLevel) return;
    if (!indices.length && !this.selectedUnitTiles.length) return;
    this.selectedUnitTiles = indices;
    this.unitLevel = level;
    this.unitPath = undefined;
    if (indices.length) {
      const path = new GraphicsPath();
      for (const ring of hexBoundary(indices, this.tiles!)) {
        path.poly(ring.flatMap(([x, y]) => mapPoint(x, y)));
      }
      this.unitPath = path;
    }
    this.drawUnitFill();
    this.drawUnitOutline(this.camera.getView().zoom);
    this.changed();
  }

  private drawUnitFill(): void {
    this.unitFill.clear();
    if (!this.unitPath) return;
    const { q, r } = this.tiles!;
    for (const tile of this.selectedUnitTiles) {
      this.unitFill.poly(vertices(q[tile], r[tile]).flatMap(([x, y]) => mapPoint(x, y)));
    }
    this.unitFill.fill(this.theme.unitFill);
  }

  private drawUnitOutline(zoom: number): void {
    const stroke = this.unitOutlineStroke.clear();
    if (!this.unitPath) return;
    if (this.unitLevel === 'lake' || this.unitLevel === 'site') {
      stroke.path(this.unitPath).stroke({ color: this.theme.unitStroke, pixelLine: true });
      return;
    }
    const [core, casing] = UNIT_OUTLINE_WIDTHS[this.unitLevel];
    stroke
      .path(this.unitPath)
      .stroke({ color: this.theme.selectionCasing, width: casing / zoom, join: 'round' })
      .path(this.unitPath)
      .stroke({ color: this.theme.selection, width: core / zoom, join: 'round' });
  }

  get unitOutline(): readonly number[] {
    return this.selectedUnitTiles;
  }

  private styleSelectionTag(): void {
    this.tagText.style.fill = this.theme.chipInk;
    this.tagPlate.clear();
    if (!this.tagText.text) return;
    this.tagWidth = Math.ceil(this.tagText.width) + 14;
    this.tagText.position.set(7, TAG_HEIGHT / 2);
    this.tagPlate
      .roundRect(0, 0, this.tagWidth, TAG_HEIGHT, 5)
      .fill(this.theme.chipFill)
      .stroke({ color: this.theme.selection, width: 1.25 });
  }

  positionSelectionTag(
    x: number,
    y: number,
    zoom: number,
    area: ScreenArea,
    exclusions: () => readonly ScreenArea[],
  ): void {
    const tag = this.selectionTag;
    const leader = this.selectionTagLeader;
    tag.visible = false;
    leader.visible = false;
    const tile = this.selected;
    const tiles = this.tiles;
    if (
      tile === null ||
      !tiles ||
      tile < 0 ||
      tile >= tiles.count ||
      !this.tagText.text ||
      zoom >= SELECTION_TAG_MAX_ZOOM
    )
      return;

    const [u, v] = mapPoint(...center(tiles.q[tile], tiles.r[tile]));
    const tileX = x + u * zoom;
    const tileY = y + v * zoom;
    const left = area.left + 2;
    const right = area.right - 2;
    const top = area.top + 2;
    const bottom = area.bottom - 2;
    if (tileX < left || tileX > right || tileY < top || tileY > bottom) return;

    const offset = Math.max(zoom, MIN_SELECTION_WIDTH) / 2 + TAG_GAP + 2;
    const tagY = Math.max(top, Math.min(bottom - TAG_HEIGHT, tileY - TAG_HEIGHT / 2));
    const tagX = Math.max(left, Math.min(right - this.tagWidth, tileX - this.tagWidth / 2));
    // Try nearby spaces first.
    const candidates = [0, 12, 24, 36, 48, 60].flatMap((gap) =>
      labelOffsets({ width: this.tagWidth, height: TAG_HEIGHT, radius: offset + gap }).map(
        ([dx, dy]) => [
          dx === 0 ? tagX : tileX + dx - this.tagWidth / 2,
          dy === 0 ? tagY : tileY + dy - TAG_HEIGHT / 2,
        ],
      ),
    );
    const blocked = exclusions();
    const bounds = { left, top, right, bottom };
    const position = candidates.find(([x, y]) =>
      labelFits(
        { left: x, top: y, right: x + this.tagWidth, bottom: y + TAG_HEIGHT },
        bounds,
        blocked,
      ),
    );
    if (!position) return;
    const [tagLeft, tagTop] = position;
    const lineX = Math.max(tagLeft, Math.min(tagLeft + this.tagWidth, tileX));
    const lineY = Math.max(tagTop, Math.min(tagTop + TAG_HEIGHT, tileY));
    if (!blocked.some((box) => intersectsLabelBox(tileX, tileY, lineX, lineY, box))) {
      leader
        .clear()
        .moveTo(tileX, tileY)
        .lineTo(lineX, lineY)
        .stroke({ color: this.theme.selection, width: 1.5, alpha: 0.85 });
      leader.visible = true;
    }
    tag.position.set(tagLeft, tagTop);
    tag.visible = true;
  }

  pickSelectionTag(x: number, y: number): number | null {
    const tag = this.selectionTag;
    return tag.visible &&
      x >= tag.x &&
      x <= tag.x + this.tagWidth &&
      y >= tag.y &&
      y <= tag.y + TAG_HEIGHT
      ? this.selected
      : null;
  }

  private drawSelection(zoom: number): void {
    this.selectionOutline.clear();
    this.selectionEmphasis.clear();
    if (this.selected === null || this.selected < 0 || this.selected >= this.tiles!.q.length)
      return;
    const points = vertices(this.tiles!.q[this.selected], this.tiles!.r[this.selected]).flatMap(
      ([x, y]) => mapPoint(x, y),
    );
    const [cx, cy] = mapPoint(
      ...center(this.tiles!.q[this.selected], this.tiles!.r[this.selected]),
    );
    const scale = Math.max(1, MIN_SELECTION_WIDTH / zoom);
    const outline = points.map((value, index) => {
      const origin = index % 2 ? cy : cx;
      return origin + (value - origin) * scale;
    });
    this.selectionOutline
      .poly(outline)
      .fill({ color: this.theme.selection, alpha: 0.12 })
      .stroke({ color: this.theme.selectionCasing, width: 7 / zoom, join: 'round' })
      .poly(outline)
      .stroke({ color: this.theme.selection, width: 3 / zoom, join: 'round' });
    if (this.selectionEmphasis.visible) {
      this.selectionEmphasis.poly(points).fill(this.theme.selection);
    }
  }
}
