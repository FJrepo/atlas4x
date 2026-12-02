import type { Closure } from '../strategy/movement-graph';
import { RIESENRAD_ID } from '../eggs/riesenrad-id';
import 'pixi.js/events';
import 'pixi.js/unsafe-eval';
import { Container, Ticker, WebGLRenderer } from 'pixi.js';
import type { Viewport } from 'pixi-viewport';
import { FrameViewport } from './frame-viewport';
import { center, hexAt, RADIUS, tileKey, WIDTH, type Point } from '../core/grid/grid';
import type { Language } from '../core/format';
import type { LineFiles } from '../core/release/line-files';
import type { LakeShape } from '../core/release/lake-shapes';
import type {
  LakeFeature,
  MetricData,
  MetricValue,
  ReliefSource,
  TileIndex,
} from '../core/release/release';
import type { WonderFeature } from '../core/release/wonder-features';
import type { MunicipalityLabel } from '../core/release/places';
import type { CrossingMark } from './crossing-style';
import { marginShader, releaseMargin } from './release-margin';
import { HexLattice, opaqueInterior } from './hex-lattice';
import type { LensStyle } from './lens-style';
import { coverageBounds } from './map-fit';
import type { LandmarkHit, PixiLandmarks, PixiNationalParks } from './landmarks/pixi-landmarks';
import type { PixiYieldPips, YieldPipMode } from './pixi-yield-pips';
import type { PixiRelief, ReliefLayerStatus, ReliefStrengths } from './relief/pixi-relief';
import type { ReliefPresetId } from './relief/relief-light';
import type {
  FeatureMarker,
  MapPick,
  MapRenderer,
  MapView,
  TourTarget,
  UnitOutlineLevel,
} from './map-renderer';
import { LIGHT_THEME, type MapTheme } from './map-theme';
import type { PixiLines } from './pixi-lines';
import type { RouteSign } from './route-style';
import { placeRouteShields, ROUTE_SHIELD_ZOOM } from './route-shield-layout';
import { PixiRouteShields } from './pixi-route-shields';
import type { LabelChip } from './label-banner';
import { PixiPlaceLabels } from './pixi-place-labels';
import { coveredLabel } from './label-coverage';
import { closePlaceAnchors, type VillageSite } from './close-place-anchors';
import type { SettlementSlots } from './settlement-art';
import { TerrainArtLayer } from './terrain-art-layer';
import type { TerrainArtStatus } from './pixi-terrain-art';
import { StateBorders } from './state-borders';
import { bounds, barrierFree, distanceToSegment } from './overlap-geometry';
import type { LandmarkSite } from './landmarks/landmark-display';
import type { ScreenArea } from './place-labels';
import { CLOSE_LABEL_MIN_HEX_PX } from './terrain-detail';
import { PixiMapOverlays } from './pixi-map-overlays';
import { PixiLakeShapes } from './pixi-lake-shapes';
import { PixiTileSurface } from './pixi-tile-surface';
import { measureMapBuffers, resolutionFor, webGLContext } from './pixi-renderer-support';
import { CameraTransform, mapBounds, mapPoint } from './camera-transform';

const ZOOM_SETTLE_MS = 250;
const ZOOM_LABEL_INTERVAL_MS = 120;
const MAX_POPULATION_TERRAIN_BLEND = 0.28;

export class PixiMapRenderer implements MapRenderer {
  private readonly renderer = new WebGLRenderer();
  private readonly stage = new Container();
  private readonly ticker = new Ticker();
  private readonly marginProgram = marginShader();
  private margin?: ReturnType<typeof releaseMargin>;
  private readonly lattice = new HexLattice();
  private readonly surface = new PixiTileSurface();
  private terrainValues?: readonly MetricValue[];
  private terrainColors: ReadonlyMap<string, string> = new Map();
  private populationValues?: readonly MetricValue[];
  private terrainLens = false;
  private terrainUnderPopulation = false;
  private overlays!: PixiMapOverlays;
  private readonly lakeShapes = new PixiLakeShapes();
  private shapedWaterTiles = new Set<number>();
  private hasLakeShapes = false;
  private strategyLayer?: Container;
  private theme: MapTheme = LIGHT_THEME;
  private language: Language = 'en';
  private landmarks?: PixiLandmarks;
  private parks?: PixiNationalParks;
  private landmarkModule?: Promise<unknown>;
  private pips?: PixiYieldPips;
  private pipModule?: Promise<unknown>;
  private requestedPips: YieldPipMode | null = null;
  private landmarkRequest = 0;
  private parkRequest = 0;
  private selectedTile: number | null = null;
  private relief?: PixiRelief;
  private reliefRequest?: {
    source: ReliefSource;
    ready: Promise<PixiRelief>;
    controller: AbortController;
  };
  private reliefVisible = true;
  private reliefLight: { preset: ReliefPresetId; strengths: ReliefStrengths; lensWeight: number } =
    {
      preset: 'night',
      strengths: { inside: 0.85, outside: 0.3 },
      lensWeight: 1,
    };
  private readonly art = new TerrainArtLayer(
    () => {
      this.dirty = this.shieldsDirty = this.labelsDirty = true;
    },
    (source) => this.renderer.texture.initSource(source),
    (error) => this.onLayerError(error),
  );
  private readonly stateBorders = new StateBorders();
  private readonly lineLayer = new Container();
  private lines?: PixiLines;
  private lineFiles?: LineFiles;
  private loadingLines = false;
  private readonly labels = new PixiPlaceLabels();
  private readonly shields = new PixiRouteShields();
  private shieldsDirty = false;
  private transportVisible = true;
  private places: readonly MunicipalityLabel[] = [];
  private closePlaces: readonly MunicipalityLabel[] = [];
  private placeOwners: ReadonlyMap<number, string> = new Map();
  private villageSite?: VillageSite;
  private closeAnchorsShown = false;
  private tileIndex?: TileIndex;
  private viewport!: Viewport | FrameViewport;
  private container!: HTMLElement;
  private q: Int32Array = new Int32Array(0);
  private r: Int32Array = new Int32Array(0);
  private fogTiles: readonly boolean[] = [];
  private observer?: ResizeObserver;
  private pixelRatio?: MediaQueryList;
  private readonly reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  private view?: MapView;
  private labelArea?: ScreenArea;
  private tileBounds?: ScreenArea;
  private labelExclusions: readonly ScreenArea[] = [];
  private tourTarget: TourTarget = null;
  private labelsDirty = true;
  private labelsPanning = false;
  private zoomUntil = 0;
  private lastLabelPlacement = -Infinity;
  private zooming = false;
  private artReady = false;
  private dirty = true;
  private initialized = false;
  private destroyed = false;
  camera!: CameraTransform;
  renderedFrames = 0;

  get lineIdle(): boolean {
    return this.lines?.idle ?? !this.lineFiles;
  }

  get lineChunks() {
    return this.lines?.chunkStatus;
  }

  get bufferBytes() {
    return measureMapBuffers(
      this.surface,
      this.lines,
      this.art.implementation,
      this.stateBorders,
      this.margin?.mesh,
      this.labels.texturePixels +
        this.shields.texturePixels +
        (this.landmarks?.texturePixels ?? 0) +
        (this.relief?.textureBytes ?? 0) +
        (this.pips?.texturePixels ?? 0),
      [this.q.buffer, this.r.buffer, ...(this.pips?.arrays ?? [])],
    );
  }

  constructor(
    private readonly onPick: MapPick,
    private readonly onView: (view: MapView) => void,
    private readonly onLayerError: (error: unknown, recovered?: boolean) => void,
    private readonly onRouteLines?: (lines: readonly RouteSign[]) => void,
    private readonly onRiesenradTarget?: (target: LandmarkHit | null) => void,
    private readonly onPlaceBadges?: (badges: readonly string[]) => void,
  ) {
    this.lineLayer.addChild(this.art.settlements);
  }

  private startLines(): void {
    if (this.lines || this.loadingLines || !this.lineFiles) return;
    this.loadingLines = true;
    // The existing renderer starts its LOD catalogue after submitting the first
    // terrain frame. Fetch it alongside the line implementation.
    void this.lineFiles.levels().catch(() => undefined);
    void import('./pixi-lines')
      .then(({ PixiLines }) => {
        if (this.destroyed) return;
        const lines = new PixiLines(() => {
          this.dirty = this.shieldsDirty = this.labelsDirty = true;
        }, this.onLayerError);
        this.lines = this.lineLayer.addChild(lines);
        lines.addChild(this.art.settlements);
        if (this.tileIndex) lines.setCoverage(this.tileIndex, this.fogTiles);
        lines.setFiles(this.lineFiles!);
        lines.setTransportVisible(this.transportVisible);
        lines.setStyle(this.theme.id === 'light', !!this.populationValues);
        this.view = undefined; // Recompute the visible bounds against the latest camera.
        this.dirty = this.shieldsDirty = this.labelsDirty = true;
        lines.start();
      })
      .catch((error: unknown) => {
        if (!this.destroyed) this.onLayerError(error);
      });
  }

  async init(container: HTMLElement): Promise<void> {
    this.container = container;
    const theme = getComputedStyle(container);
    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    const context = webGLContext();
    // Software rasterizers skip the faint fog-tile art: it is fill-rate cost for little gain.
    this.art.fogArt = context.antialias;
    // The browser extensions and WebGL backend ship with this renderer chunk.
    await this.renderer.init({
      skipExtensionImports: true,
      ...context,
      resolution: resolutionFor(width, height),
      backgroundColor: theme.getPropertyValue('--map-background').trim(),
      width,
      height,
    });
    this.initialized = true;
    if (this.destroyed) {
      this.dispose();
      return;
    }
    // Compile the edition-independent program while the release files are in flight.
    this.renderer.shader.bind(this.marginProgram.shader, true);
    const canvas = this.renderer.canvas;
    canvas.setAttribute('aria-hidden', 'true');
    canvas.addEventListener('webglcontextrestored', this.redrawRestoredContext);
    container.appendChild(canvas);

    this.viewport = new FrameViewport(width, height, canvas);
    this.camera = new CameraTransform(this.viewport);
    this.overlays = new PixiMapOverlays(this.camera, () => {
      this.dirty = true;
    });
    this.viewport.addChild(
      this.art,
      this.overlays.horizon,
      this.stateBorders,
      this.lineLayer,
      this.overlays.corridorClip,
      this.lakeShapes.graphics,
      this.overlays.lakes,
      this.overlays.unesco,
      this.overlays.unitSelection,
    );
    this.stage.addChild(
      this.lattice,
      this.viewport,
      this.shields,
      this.overlays.selectionTagLeader,
      this.overlays.selection,
      this.labels,
      this.lakeShapes.labels,
      this.overlays.selectionTag,
    );

    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(container);
    this.watchPixelRatio();
    this.ticker.add((ticker) => {
      if ('update' in this.viewport) this.viewport.update(ticker.elapsedMS);
      this.drawFrame();
    });
    this.ticker.start();
  }

  async enableGestures(): Promise<void> {
    const frame = this.viewport;
    if (this.destroyed || !(frame instanceof FrameViewport)) return;
    try {
      const { Viewport, attachGestures } = await import('./viewport-camera');
      if (this.destroyed || this.viewport !== frame) return;
      const viewport = new Viewport({
        screenWidth: frame.screenWidth,
        screenHeight: frame.screenHeight,
        events: this.renderer.events,
        passiveWheel: false,
        noTicker: true,
      });
      attachGestures(this.camera, viewport);
      // removeChildren() returns reverse draw order and detaches render-layer memberships.
      for (const child of [...frame.children]) {
        const layer = child.parentRenderLayer;
        viewport.addChild(child);
        layer?.attach(child);
      }
      this.stage.addChildAt(viewport, this.stage.getChildIndex(frame));
      this.viewport = viewport;
      this.dirty = true;
      viewport.on('clicked', ({ screen }) => this.clickAt(screen));
      this.stage.removeChild(frame);
      if (frame.hasPendingInput) {
        // Pixi derives the viewport hit area on update, and the event boundary from the rendered tree.
        viewport.update(0);
        this.drawFrame();
        frame.handoff();
      }
      frame.destroy();
    } catch (error) {
      frame.stopBuffering();
      throw error;
    }
  }

  private clickAt(screen: { x: number; y: number }): void {
    const marker = this.overlays.pickFeatureMarker(screen.x, screen.y);
    if (marker) {
      this.onPick(marker.tile, undefined, marker.id);
      return;
    }
    const place = this.pickPlace(screen.x, screen.y);
    if (place) {
      this.onPick(place.tile, place.id);
      return;
    }
    const landmark = this.landmarks?.pick(screen.x, screen.y);
    if (landmark) {
      this.onPick(landmark.tile, undefined, `site:${landmark.wonderId}`, landmark);
      return;
    }
    const index = this.pick(screen.x, screen.y);
    if (index !== null) {
      const lake = this.lakeShapes.lakeAt(...this.camera.screenToWorld(screen.x, screen.y));
      this.onPick(index, undefined, lake === undefined ? undefined : `lake:${lake}`);
    }
  }

  setTiles(tileIndex: TileIndex, fogTiles: readonly boolean[]): void {
    const { q, r } = tileIndex;
    this.q = q;
    this.r = r;
    this.lines?.setCoverage(tileIndex, fogTiles);
    this.fogTiles = fogTiles;
    this.overlays.setTiles(tileIndex, fogTiles);
    this.tileIndex = tileIndex;
    this.labels.covered = (bounds) => coveredLabel(bounds, tileIndex, fogTiles);
    const bounds = coverageBounds(tileIndex);
    this.tileBounds = bounds && mapBounds(bounds);
    this.camera.setTileBounds(this.tileBounds);
    this.margin?.destroy();
    this.margin = releaseMargin(tileIndex, fogTiles, this.marginProgram);
    this.margin.palette(this.theme.lattice(this.theme.outside), this.theme);
    this.viewport.addChildAt(
      this.margin.mesh,
      this.viewport.getChildIndex(this.overlays.unitSelection),
    );
    this.lattice.setCoveredArea(this.tileBounds && opaqueInterior(tileIndex, this.tileBounds));
    this.dirty = true;
    this.overlays.corridorClip.setCoverage();
    this.surface.setTiles(tileIndex, this.camera.getView().zoom, fogTiles);
    const { mesh, hatches, outlines, fogOutlines } = this.surface;
    // Corridors share the tile geometry as a stencil. Terrain art sits above fills and hatches.
    this.overlays.corridorClip.setCoverage(mesh?.geometry);
    if (mesh && hatches && outlines) {
      this.viewport.addChildAt(mesh, 0);
      this.viewport.addChildAt(hatches, 1);
      this.viewport.addChildAt(outlines, this.viewport.getChildIndex(this.art) + 1);
      if (fogOutlines)
        this.viewport.addChildAt(fogOutlines, this.viewport.getChildIndex(outlines) + 1);
    }
  }

  setLens(data: MetricData, style: LensStyle, population = false): void {
    const outside = style.colorFor(null, 'outside');
    this.margin?.palette(this.theme.lattice(outside), this.theme);
    const seam = this.lattice.setPalette(outside, this.theme);
    if (seam) this.renderer.background.color = seam;
    this.lakeShapes.setTerrain(data.metric === 'terrain.class');
    this.surface.setLens(
      data,
      style,
      data.metric === 'terrain.class' ? this.shapedWaterTiles : undefined,
    );
    this.populationValues = population ? data.values : undefined;
    this.lines?.setStyle(this.theme.id === 'light', population);
    this.updateTerrainBacking(this.camera.getView().zoom);
    this.dirty = true;
  }

  debugFill(index: number): string | null {
    return this.surface.debugFill(index);
  }

  setLineFiles(files: LineFiles): void {
    this.lineFiles = files;
    this.lines?.setFiles(files);
  }

  setTransportVisible(visible: boolean): void {
    this.transportVisible = visible;
    this.lines?.setTransportVisible(visible);
  }

  get visibleRouteShields() {
    return this.shields.drawn;
  }

  get crossingCount() {
    return this.overlays.crossingCount;
  }
  get corridorsVisible() {
    return this.overlays.corridorsVisible;
  }
  get unitOutline() {
    return this.overlays.unitOutline;
  }
  setCrossings(marks: readonly CrossingMark[]) {
    this.overlays.setCrossings(marks);
  }
  setCorridorsVisible(visible: boolean) {
    this.overlays.setCorridorsVisible(visible);
  }
  setUnescoMarkers(markers: readonly FeatureMarker[]) {
    this.overlays.setUnescoMarkers(markers);
  }
  setLakeMarkers(markers: readonly FeatureMarker[]) {
    this.overlays.setLakeMarkers(markers);
  }

  setLakeShapes(lakes?: readonly LakeShape[]): void {
    this.hasLakeShapes = lakes !== undefined;
    this.shapedWaterTiles = new Set(lakes?.flatMap(({ waterTiles }) => waterTiles));
    this.lakeShapes.setLakes(lakes ?? []);
    this.labelsDirty = this.dirty = true;
  }
  setStrategyClosure(closure: Closure | null): void {
    const marker = this.overlays.setStrategyClosure(closure);
    if (!marker) {
      this.strategyLayer?.destroy();
      this.strategyLayer = undefined;
    } else if (!this.strategyLayer) {
      const layer = new Container({ eventMode: 'none' });
      const { x, y } = this.viewport;
      layer.position.set(x, y);
      layer.scale.set(this.camera.getView().zoom);
      layer.addChild(marker);
      this.stage.addChild(layer);
      this.strategyLayer = layer;
    }
  }
  setSelection(index: number | null, name?: string, municipality?: string) {
    this.selectedTile = index;
    const focus = index === null ? undefined : (municipality ?? this.placeOwners.get(index));
    if (focus !== this.labels.focusedPlace) {
      this.labels.focusedPlace = focus;
      this.labelsDirty = true;
    }
    this.overlays.setSelection(index, this.reducedMotion?.matches === false, name);
    this.landmarks?.setSelected(index);
  }
  setSelectionPulse(index: number, opacity: number): void {
    if (!this.destroyed) this.overlays.setSelectionPulse(index, opacity);
  }

  pulseClampedSelection(index: number): void {
    if (!this.destroyed) this.overlays.pulseClampedSelection(index);
  }
  setUnitOutline(indices: readonly number[], level?: UnitOutlineLevel) {
    this.overlays.setUnitOutline(indices, level);
  }

  setPlaceLabels(
    labels: readonly MunicipalityLabel[],
    owners?: ReadonlyMap<number, string>,
    villageSite?: VillageSite,
  ): void {
    this.places = labels;
    this.placeOwners = owners ?? new Map();
    this.villageSite = villageSite;
    this.closePlaces =
      this.tileIndex && villageSite
        ? closePlaceAnchors(labels, this.tileIndex, [], this.placeOwners, villageSite)
        : labels;
    this.labels.setPlaces(this.closeAnchorsShown ? this.closePlaces : labels);
    this.labelsDirty = true;
  }

  setWaterTiles(water: readonly boolean[]): void {
    this.labels.water = (x, y) => {
      const { q, r } = hexAt(x, y);
      const index = this.tileIndex?.byKey.get(tileKey(q, r));
      return (
        this.lakeShapes.lakeAt(x, y) !== undefined ||
        (index !== undefined &&
          ((water[index] === true && !this.shapedWaterTiles.has(index)) ||
            !!this.art.implementation?.lakeAt(index, x / WIDTH, -y / WIDTH)))
      );
    };
    this.labelsDirty = true;
  }

  get labelIdle(): boolean {
    if (
      this.labelsDirty ||
      this.camera.isRefitting ||
      this.zooming ||
      this.labels.hasPending ||
      this.labels.isFading
    )
      return false;
    // Camera requests can land between ticks, while the previous labels are still on screen.
    const { x, y, zoom } = this.camera.getView();
    return this.view?.x === x && this.view.y === y && this.view.zoom === zoom;
  }

  get visibleLabels(): readonly string[] {
    return this.labels.visibleNames;
  }

  get visiblePlaceTargets() {
    return this.labels.visibleTargets();
  }

  pickPlace(x: number, y: number) {
    const place = this.labels.pick(x, y);
    // The overview wheel stays on its site and may touch the Vienna banner. Preserve the
    // municipality dot as a target and let the wheel receive gestures over its visible body.
    if (
      place &&
      !this.closeAnchorsShown &&
      Math.hypot(x - place.dot.x, y - place.dot.y) > place.dot.radius &&
      this.landmarks?.pick(x, y)?.wonderId === RIESENRAD_ID
    )
      return undefined;
    return place;
  }

  setLabelExclusions(boxes: readonly ScreenArea[]): void {
    this.labelExclusions = boxes;
    this.labelsDirty = true;
  }

  setTourTarget(target: TourTarget): void {
    if (this.tourTarget === target) return;
    this.tourTarget = target;
    this.labelsDirty = true;
  }

  private tourLabelExclusions(
    x: number,
    y: number,
    zoom: number,
    screenWidth: number,
    area: ScreenArea,
  ): readonly ScreenArea[] {
    if (this.tourTarget === 'wheel') {
      const sites = this.landmarks?.siteBoxes(x, y, zoom, screenWidth, area, RIESENRAD_ID);
      if (sites?.length) return [...this.labelExclusions, ...sites];
    }
    if (this.tourTarget === 'field' && this.selectedTile !== null && this.tileIndex) {
      const tile = this.selectedTile;
      const [mx, my] = mapPoint(...center(this.tileIndex.q[tile], this.tileIndex.r[tile]));
      const cx = x + mx * zoom;
      const cy = y + my * zoom;
      const height = (RADIUS / WIDTH) * zoom;
      return [
        ...this.labelExclusions,
        { left: cx - zoom / 2, right: cx + zoom / 2, top: cy - height, bottom: cy + height },
      ];
    }
    return this.labelExclusions;
  }

  pick(screenX: number, screenY: number): number | null {
    const selected = this.overlays.pickSelectionTag(screenX, screenY);
    if (selected !== null) return selected;
    const { q, r } = hexAt(...this.camera.screenToWorld(screenX, screenY));
    return this.tileIndex?.byKey.get(tileKey(q, r)) ?? null;
  }

  get canvasSize() {
    const { width, height } = this.renderer.canvas;
    return { width, height };
  }

  private readonly watchPixelRatio = () => {
    this.pixelRatio?.removeEventListener('change', this.watchPixelRatio);
    this.pixelRatio = matchMedia(`(resolution: ${devicePixelRatio || 1}dppx)`);
    this.pixelRatio.addEventListener('change', this.watchPixelRatio);
    this.resize();
  };

  resize(): void {
    const { clientWidth: width, clientHeight: height } = this.container;
    if (width <= 0 || height <= 0) return;
    const resized = width !== this.viewport.screenWidth || height !== this.viewport.screenHeight;
    const resolution = resolutionFor(width, height);
    if (resized || resolution !== this.renderer.resolution) {
      this.renderer.resize(width, height, resolution);
      if (resized) this.camera.resize(width, height);
      if (this.camera) this.art.implementation?.update(this.camera.getView().zoom, resolution);
      this.labelsDirty = true;
      this.dirty = true;
    }
  }

  prepareView(view: MapView): void {
    this.art.readyForFrame(view.zoom, false);
  }

  private drawFrame(): void {
    const view = this.camera.getView();
    if (!this.art.readyForFrame(view.zoom, this.renderedFrames > 0)) return;
    this.lakeShapes.prepareFrame(view.zoom);
    const zoomChanged = view.zoom !== this.view?.zoom;
    const close = view.zoom >= CLOSE_LABEL_MIN_HEX_PX;
    if (close !== this.closeAnchorsShown) {
      this.closeAnchorsShown = close;
      if (this.closePlaces !== this.places) {
        this.labels.setPlaces(close ? this.closePlaces : this.places);
        this.labelsDirty = true;
      }
    }
    const now = performance.now();
    if (zoomChanged && this.renderedFrames) this.zoomUntil = now + ZOOM_SETTLE_MS;
    const zooming = now < this.zoomUntil;
    const settled = this.zooming && !zooming;
    this.zooming = zooming;
    const moved = view.x !== this.view?.x || view.y !== this.view?.y;
    const workspace = this.camera.visibleArea;
    const changedArea = this.labelArea !== workspace;
    const place =
      this.labelsDirty ||
      changedArea ||
      settled ||
      (zoomChanged && (!zooming || now - this.lastLabelPlacement >= ZOOM_LABEL_INTERVAL_MS)) ||
      (!zooming && this.labelsPanning && !moved);
    const { x, y, screenWidth, screenHeight } = this.viewport;
    const reducedMotion = this.reducedMotion?.matches ?? false;
    if (this.overlays.fadeSelection(reducedMotion)) this.dirty = true;
    if (zoomChanged && this.populationValues) this.updateTerrainBacking(view.zoom);
    const art = this.art.implementation;
    if (art && (!this.artReady || zoomChanged || settled)) {
      art.update(view.zoom, this.renderer.resolution, !zooming);
      this.artReady = true;
    }
    if (zoomChanged || moved || changedArea) {
      this.overlays.selection.position.set(x, y);
      this.strategyLayer?.position.set(x, y);
      if (zoomChanged) {
        this.overlays.selection.scale.set(view.zoom);
        this.strategyLayer?.scale.set(view.zoom);
        this.overlays.zoom(view.zoom);
        this.parks?.zoom(view.zoom);
        this.stateBorders.update(view.zoom);
        this.surface.zoom(view.zoom);
      }
      const area = {
        left: -x / view.zoom,
        top: -y / view.zoom,
        right: (screenWidth - x) / view.zoom,
        bottom: (screenHeight - y) / view.zoom,
      };
      this.lines?.move(view.zoom, this.camera.fitZoom, area);
      if (this.relief?.visible) this.relief.update(view.zoom, area);
      this.view = view;
      this.onView(view);
      this.dirty = true;
    }
    const roofs = this.art.implementation?.hasSettlements ?? false;
    this.lines?.setSettlementPass(roofs);
    if (this.lines?.drawCrossovers()) this.dirty = true;
    const mapBox = (box: ScreenArea): ScreenArea => ({
      left: (box.left - x) / view.zoom,
      top: (box.top - y) / view.zoom,
      right: (box.right - x) / view.zoom,
      bottom: (box.bottom - y) / view.zoom,
    });
    const artClearance = (box: ScreenArea) =>
      !!this.art.implementation?.settlementIntersects(mapBox(box));
    this.labelsPanning = moved && !zoomChanged;
    if (place || moved || zoomChanged || this.labels.hasPending) {
      const bounds = this.tileBounds;
      const labelArea = bounds
        ? {
            left: Math.max(workspace.left, bounds.left * view.zoom + x),
            top: Math.max(workspace.top, bounds.top * view.zoom + y),
            right: Math.min(workspace.right, bounds.right * view.zoom + x),
            bottom: Math.min(workspace.bottom, bounds.bottom * view.zoom + y),
          }
        : workspace;
      const labelExclusions = this.tourLabelExclusions(x, y, view.zoom, screenWidth, labelArea);
      if (place) {
        this.lastLabelPlacement = now;
        this.labels.place(
          x,
          y,
          view.zoom,
          this.camera.fitZoom,
          labelArea,
          this.renderer.resolution,
          labelExclusions,
          screenWidth,
          close ? this.landmarks?.siteBoxes(x, y, view.zoom, screenWidth, labelArea) : undefined,
          roofs ? artClearance : undefined,
          roofs && close ? (box) => this.lines?.riverTouches(mapBox(box)) ?? false : undefined,
        );
        this.labelArea = workspace;
        this.labelsDirty = false;
      }
      if (place || zoomChanged) {
        if (this.landmarks) {
          const { fixed, minor } = this.labels.occupiedBoxes(x, y, view.zoom);
          const displaced = this.landmarks.place(
            x,
            y,
            view.zoom,
            labelArea,
            this.renderer.resolution,
            [...this.labelExclusions, ...fixed],
            minor,
            !zooming,
            screenWidth,
            (site, reach) => this.landmarkClearance(site, reach, view.zoom),
          );
          this.labels.suppress(displaced);
          this.placePips(x, y, view.zoom, workspace, displaced);
        } else this.placePips(x, y, view.zoom, workspace, []);
      }
      this.labels.draw(x, y, view.zoom, labelArea, labelExclusions, now, reducedMotion);
      this.landmarks?.draw(x, y, labelArea, this.labelExclusions);
      this.lakeShapes.placeLabels(x, y, view.zoom, labelArea, this.selectionTagExclusions());
      this.onRiesenradTarget?.(this.landmarks?.riesenradTarget ?? null);
      this.onPlaceBadges?.(this.labels.visibleBadges);
      this.pips?.draw(x, y);
      this.dirty = true;
    }
    if (
      !this.transportVisible ||
      view.zoom < Math.max(ROUTE_SHIELD_ZOOM, 1.25 * this.camera.fitZoom)
    )
      this.shields.hide();
    else if (this.shieldsDirty || place || moved || zoomChanged) {
      this.shieldsDirty = false;
      const { fixed, minor } = this.labels.occupiedBoxes(x, y, view.zoom);
      const shields = placeRouteShields(
        this.lines?.shieldAnchors() ?? [],
        x,
        y,
        view.zoom,
        workspace,
        [
          ...this.labelExclusions,
          ...fixed,
          ...minor.flatMap(({ boxes }) => boxes),
          ...(this.landmarks?.visibleLandmarks.map(({ box }) => box) ?? []),
        ],
        (point) => {
          const { q, r } = hexAt(...point);
          const index = this.tileIndex?.byKey.get(tileKey(q, r));
          return index !== undefined && !this.fogTiles[index];
        },
        artClearance,
      );
      this.shields.update(shields, this.theme.id, this.renderer.resolution);
      this.dirty = true;
    }
    if (this.labels.fade(now, reducedMotion)) this.dirty = true;
    if (this.landmarks?.updateSpin(now, reducedMotion)) this.dirty = true;
    if (this.dirty) {
      this.overlays.positionSelectionTag(x, y, view.zoom, workspace, () =>
        this.selectionTagExclusions(),
      );
      this.margin?.setScale(view.zoom * this.renderer.resolution);
      this.lattice.cover(screenWidth, screenHeight, x, y, view.zoom);
      this.renderer.render({ container: this.stage });
      this.onRouteLines?.(this.lines?.visibleRouteLines ?? []);
      this.art.implementation?.countFrame();
      if (this.surface.mesh) {
        this.renderedFrames++;
        this.startLines();
        this.surface.releaseRetiredPalettes();
        this.relief?.releaseRetired();
      }
      this.dirty = false;
    }
  }

  private landmarkClearance(site: LandmarkSite, reach: number, zoom: number) {
    const tiles = this.tileIndex;
    if (!tiles) return;
    const origin: Point = [site.point[0] / WIDTH, -site.point[1] / WIDTH];
    const barriers = this.lines?.barriersNear(origin, (reach + 4) / zoom + 0.04);
    if (!barriers) return;
    return (foot: Point) => {
      const { q, r } = hexAt(foot[0] * WIDTH, -foot[1] * WIDTH);
      if (q !== tiles.q[site.tile] || r !== tiles.r[site.tile]) return false;
      if (this.art.implementation?.settlementIntersects(bounds(foot, foot, 2.5 / zoom), true))
        return false;
      if (
        barriers.some(
          (line) =>
            distanceToSegment(foot, line) <=
            (line.water
              ? line.width / 2 + 0.75 / zoom
              : Math.min(line.width / 2, 2.25 / zoom) + 0.75 / zoom),
        )
      )
        return false;
      return (
        (foot[0] === origin[0] && foot[1] === origin[1]) || barrierFree(origin, foot, barriers)
      );
    };
  }

  private selectionTagExclusions(): ScreenArea[] {
    const boxes = [...this.labelExclusions];
    for (const { text, chips, dot } of this.labels.visibleTargets()) {
      const radius = dot.radius + 1;
      boxes.push(text, ...(chips ?? []), {
        left: dot.x - radius,
        top: dot.y - radius,
        right: dot.x + radius,
        bottom: dot.y + radius,
      });
    }
    for (const { box } of this.landmarks?.visibleLandmarks ?? []) boxes.push(box);
    return boxes;
  }

  /**
   * Yield pips after the labels and landmarks are placed: hexes keep clear of town labels, banners,
   * dots, landmark sprites and park names, and of village names where they can (the total view's
   * badges may displace a village name, like a landmark). Hexes up to half a screen beyond the
   * workspace get pips too, so a short pan does not reveal empty hexes before the next placement.
   */
  private placePips(
    x: number,
    y: number,
    zoom: number,
    workspace: ScreenArea,
    displaced: readonly string[],
  ): void {
    const pips = this.pips;
    if (!pips?.active) return;
    const { fixed, minor } = this.labels.occupiedBoxes(x, y, zoom);
    const gone = new Set(displaced);
    const width = workspace.right - workspace.left;
    const height = workspace.bottom - workspace.top;
    const area = {
      left: workspace.left - width / 2,
      top: workspace.top - height / 2,
      right: workspace.right + width / 2,
      bottom: workspace.bottom + height / 2,
    };
    const covered = pips.place(
      x,
      y,
      zoom,
      area,
      [...fixed, ...(this.landmarks?.occupiedBoxes ?? [])],
      minor.filter(({ id }) => !gone.has(id)),
    );
    if (covered.length) this.labels.suppress([...displaced, ...covered]);
  }

  /** Yield pips for the active yield lens (`null` removes them). The layer module loads on first use. */
  async setYieldPips(mode: YieldPipMode | null): Promise<void> {
    this.requestedPips = mode;
    if (!mode && !this.pips) return;
    this.pipModule ??= import('./pixi-yield-pips')
      .then(({ PixiYieldPips }) => {
        if (this.destroyed) return;
        const layer = new PixiYieldPips();
        layer.setTiles(this.q, this.r, this.fogTiles);
        // Above the map, below landmarks, labels and the selection outline.
        this.stage.addChildAt(layer, this.stage.getChildIndex(this.viewport) + 1);
        this.pips = layer;
      })
      .catch((error: unknown) => {
        this.pipModule = undefined;
        throw error;
      });
    await this.pipModule;
    if (this.destroyed || !this.pips || this.requestedPips !== mode) return;
    this.pips.setMode(mode);
    this.labelsDirty = true;
    this.dirty = true;
  }

  /** Hexes and tokens of the pip layer after the last placement. */
  get yieldPips(): { tiles: number; tokens: number; displacedLabels: number; visible: boolean } {
    const pips = this.pips;
    return {
      tiles: pips?.shownTiles ?? 0,
      tokens: pips?.shownTokens ?? 0,
      displacedLabels: pips?.displacedLabels ?? 0,
      visible: !!pips?.visible,
    };
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.initialized) this.dispose();
  }

  private readonly redrawRestoredContext = () => {
    this.dirty = this.labelsDirty = true;
  };

  private dispose(): void {
    this.reliefRequest?.controller.abort();
    this.renderer.canvas.removeEventListener('webglcontextrestored', this.redrawRestoredContext);
    this.relief?.destroy();
    this.relief = undefined;
    this.observer?.disconnect();
    this.pixelRatio?.removeEventListener('change', this.watchPixelRatio);
    this.overlays?.corridorClip.setCoverage();
    this.surface.destroyMesh();
    this.ticker.destroy();
    this.lakeShapes.releaseGradient();
    this.margin?.destroy();
    this.marginProgram.shader.destroy();
    this.stage.destroy({ children: true, context: true });
    this.renderer.destroy({ removeView: true });
    this.surface.destroyTextures();
  }

  /** Switches the map's theme colours. Call `setLens` afterwards to refill the tiles. */
  setTheme(theme: MapTheme, language: Language): void {
    this.labels.setStyle(theme, language);
    this.lakeShapes.setTheme(theme);
    this.language = language;
    this.landmarks?.setStyle(theme, language);
    this.parks?.setTheme(theme);
    this.labelsDirty = true;
    this.dirty = true;
    if (theme === this.theme) return;
    this.theme = theme;
    this.renderer.background.color = theme.background;
    this.surface.setTheme(theme, this.camera.getView().zoom);
    this.lines?.setStyle(theme.id === 'light', !!this.populationValues);
    this.overlays.setTheme(theme);
  }

  /** Terrain classes for the procedural art; set the fog mask first. */
  setTerrainArt(
    terrain: readonly MetricValue[],
    colors: ReadonlyMap<string, string>,
    lakes?: ReadonlyMap<number, readonly LakeFeature[]>,
  ): void {
    this.terrainValues = this.shapedWaterTiles.size
      ? terrain.map((value, index) => (this.shapedWaterTiles.has(index) ? null : value))
      : terrain;
    this.terrainColors = colors;
    this.art.setTiles(this.q, this.r, this.terrainValues, this.fogTiles, lakes);
    this.art.implementation?.update(this.camera.getView().zoom);
    this.dirty = true;
  }

  setTerrainDetail(
    forest?: readonly MetricValue[],
    built?: readonly MetricValue[],
    slots?: SettlementSlots,
  ): void {
    if (this.tileIndex && built) {
      this.closePlaces = closePlaceAnchors(
        this.places,
        this.tileIndex,
        built,
        this.placeOwners,
        this.villageSite,
        slots,
      );
      if (this.closeAnchorsShown) {
        this.labels.setPlaces(this.closePlaces);
        this.labelsDirty = true;
      }
    }
    this.art.setDetail(forest, built, slots?.cells);
    this.dirty = this.shieldsDirty = true;
  }

  setTerrainArtVisible(visible: boolean): void {
    this.terrainLens = visible;
    this.art.setEnabled(visible || this.terrainUnderPopulation);
    this.dirty = this.shieldsDirty = this.labelsDirty = true;
  }

  private updateTerrainBacking(zoom: number): void {
    const blend = MAX_POPULATION_TERRAIN_BLEND * Math.max(0, Math.min(1, (zoom - 90) / 70));
    const active = this.surface.showPopulationTerrain(
      blend,
      this.populationValues,
      this.terrainValues,
      this.terrainColors,
    );
    // Settlements draw above the fill. Match the fade of the art still under it.
    this.art.settlements.alpha = active ? blend : 1;
    if (active === this.terrainUnderPopulation) return;
    this.terrainUnderPopulation = active;
    const { terrainUnderlay, mesh, outlines } = this.surface;
    if (active && terrainUnderlay && !terrainUnderlay.parent)
      this.viewport.addChildAt(terrainUnderlay, 0);
    const next = active ? mesh : outlines;
    if (next) {
      this.viewport.removeChild(this.art);
      this.viewport.addChildAt(this.art, this.viewport.getChildIndex(next));
    }
    this.art.setEnabled(this.terrainLens || active);
  }

  get terrainArtVisible(): boolean {
    return this.art.implementation?.visible ?? false;
  }

  get terrainArtStatus(): TerrainArtStatus {
    return this.art.status;
  }

  /** The state of each tile (null for none), drawn as coloured hex-edge bands. */
  setStates(states: readonly (string | null)[]): void {
    if (!this.tileIndex) return;
    this.stateBorders.setStates(this.tileIndex, states);
    this.stateBorders.update(this.camera.getView().zoom);
    this.dirty = true;
  }

  get stateColors(): { id: string; color: string }[] {
    const colors = this.stateBorders.stateColors;
    return this.stateBorders.stateIds.map((id, index) => ({ id, color: colors[index] }));
  }

  setStateBordersVisible(visible: boolean): void {
    this.stateBorders.setVisible(visible, this.camera.getView().zoom);
    this.dirty = true;
  }

  get stateBordersVisible(): boolean {
    return this.stateBorders.visible;
  }

  setLabelChips(chips: ReadonlyMap<string, LabelChip[]>): void {
    this.labels.setChips(chips);
    this.labelsDirty = true;
    this.dirty = true;
  }

  get visibleBannerChips(): readonly string[] {
    return this.labels.visibleChipNames;
  }

  get visibleBanners(): readonly string[] {
    return this.labels.visibleBanners;
  }

  /**
   * The relief layer (lazy module, index and tiles). Call after the first frame; `null` removes it.
   * Resolves once the index is read (tiles keep loading in the background).
   */
  async setRelief(source: ReliefSource | null): Promise<boolean> {
    if (this.destroyed) return false;
    const pending = this.reliefRequest;
    if (pending?.source === source) {
      const layer = await pending.ready;
      return !this.destroyed && this.reliefRequest === pending && !!layer.index.layers;
    }
    pending?.controller.abort();
    this.relief?.destroy();
    this.relief = undefined;
    this.reliefRequest = undefined;
    this.dirty = true;
    if (!source || !this.tileIndex) return false;
    const tiles = this.tileIndex;
    const fog = this.fogTiles.length ? this.fogTiles : new Array<boolean>(tiles.count).fill(false);
    const controller = new AbortController();
    const request = {
      source,
      controller,
      ready: import('./relief/pixi-relief')
        .then(({ PixiRelief }) =>
          PixiRelief.create(
            source,
            tiles,
            fog,
            () => {
              this.dirty = true;
            },
            (texture) => this.renderer.texture.initSource(texture),
            controller.signal,
          ),
        )
        .catch((error: unknown) => {
          if (this.reliefRequest === request) this.reliefRequest = undefined;
          throw error;
        }),
    };
    this.reliefRequest = request;
    const layer = await request.ready;
    if (this.destroyed || this.reliefRequest !== request) {
      layer.destroy();
      return false;
    }
    this.relief = layer;
    const { preset, strengths, lensWeight } = this.reliefLight;
    layer.setLight(preset, strengths, lensWeight);
    layer.visible = this.reliefVisible;
    // Above the fills and no-data hatches, below terrain art, outlines, borders, lines and labels.
    const below = this.surface.hatches ?? this.surface.mesh;
    this.viewport.addChildAt(layer, below ? this.viewport.getChildIndex(below) + 1 : 0);
    this.updateRelief();
    return !!layer.index.layers;
  }

  private updateRelief(): void {
    if (!this.relief?.visible) return;
    const { x, y, screenWidth, screenHeight } = this.viewport;
    const { zoom } = this.camera.getView();
    this.relief.update(zoom, {
      left: -x / zoom,
      top: -y / zoom,
      right: (screenWidth - x) / zoom,
      bottom: (screenHeight - y) / zoom,
    });
    this.dirty = true;
  }

  setReliefVisible(visible: boolean): void {
    this.reliefVisible = visible;
    if (!this.relief) {
      if (!visible) {
        this.reliefRequest?.controller.abort();
        this.reliefRequest = undefined;
      }
      return;
    }
    this.relief.visible = visible;
    if (!visible) this.relief.suspend();
    this.updateRelief();
    this.dirty = true;
  }

  setReliefLight(preset: ReliefPresetId, strengths: ReliefStrengths, lensWeight: number): void {
    this.reliefLight = { preset, strengths, lensWeight };
    this.relief?.setLight(preset, strengths, lensWeight);
    this.dirty = true;
  }

  get reliefStatus(): (ReliefLayerStatus & { visible: boolean; idle: boolean }) | null {
    const relief = this.relief;
    return relief ? { ...relief.status, visible: relief.visible, idle: relief.idle } : null;
  }

  /** Loads the landmark layer module once, after the first frame (it is not on the startup path). */
  private loadLandmarkLayer(): Promise<unknown> {
    this.landmarkModule ??= import('./landmarks/pixi-landmarks')
      .then(({ PixiLandmarks, PixiNationalParks }) => {
        if (this.destroyed) return;
        const changed = (placement = true) => {
          if (placement) this.labelsDirty = true;
          this.dirty = true;
        };
        this.landmarks = new PixiLandmarks(changed);
        this.landmarks.setStyle(this.theme, this.language);
        this.landmarks.setSelected(this.selectedTile);
        this.stage.addChildAt(this.landmarks, this.stage.getChildIndex(this.overlays.selection));
        this.parks = new PixiNationalParks();
        this.parks.setTheme(this.theme);
        this.parks.zoom(this.camera.getView().zoom);
        this.viewport.addChildAt(this.parks, this.viewport.getChildIndex(this.lineLayer));
      })
      .catch((error: unknown) => {
        this.landmarkModule = undefined;
        throw error;
      });
    return this.landmarkModule;
  }

  async setLandmarks(wonders: readonly WonderFeature[], visible = true): Promise<void> {
    const request = ++this.landmarkRequest;
    if (!wonders.length && !this.landmarks) return;
    await this.loadLandmarkLayer();
    if (this.destroyed || request !== this.landmarkRequest) return;
    this.landmarks?.setWonders(wonders, visible, this.hasLakeShapes);
    if (this.landmarks)
      this.labels.setLandmarkMunicipalities(this.landmarks.landmarkMunicipalities);
  }

  async setNationalParks(share: readonly MetricValue[] | null, tint: boolean): Promise<void> {
    if (this.destroyed) return;
    const request = ++this.parkRequest;
    if (!share && !this.parks) return;
    await this.loadLandmarkLayer();
    if (this.destroyed || request !== this.parkRequest || !this.parks || !this.tileIndex) return;
    this.parks.setShare(share, this.tileIndex, this.fogTiles);
    this.parks.setTint(tint);
    this.dirty = true;
  }

  pickLandmark(screenX: number, screenY: number): LandmarkHit | null {
    return this.landmarks?.pick(screenX, screenY) ?? null;
  }

  setLandmarkHover(key: string | null): void {
    if (!this.landmarks) return;
    this.landmarks.setHovered(key);
    this.dirty = true;
  }

  async spinRiesenrad(key: string, signal: AbortSignal): Promise<void> {
    await this.landmarks?.spinRiesenrad(key, signal);
  }

  setHorizon(indices: readonly number[]): void {
    if (!this.destroyed) this.overlays.setHorizon(indices);
  }

  get visibleLandmarks(): LandmarkHit[] {
    return this.landmarks?.visibleLandmarks ?? [];
  }

  get landmarkAtlases(): number[] {
    return this.landmarks?.atlasesLoaded ?? [];
  }
}
