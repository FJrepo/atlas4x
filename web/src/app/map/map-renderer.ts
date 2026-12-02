import type { Closure } from '../strategy/movement-graph';
import type { Bbox, Point } from '../core/grid/grid';
import type { Language } from '../core/format';
import type { LineFiles } from '../core/release/line-files';
import type { LakeShape } from '../core/release/lake-shapes';
import type { LineChunkStatus } from './pixi-lines';
import type {
  LakeFeature,
  MetricData,
  MetricValue,
  ReliefSource,
  TileIndex,
} from '../core/release/release';
import type { ReliefLayerStatus, ReliefStrengths } from './relief/pixi-relief';
import type { ReliefPresetId } from './relief/relief-light';
import type { WonderFeature } from '../core/release/wonder-features';
import type { LandmarkHit } from './landmarks/pixi-landmarks';
import type { MapTheme } from './map-theme';
import type { LabelChip } from './label-banner';
import type { MunicipalityLabel } from '../core/release/places';
import type { CrossingMark } from './crossing-style';
import type { VillageSite } from './close-place-anchors';
import type { LensStyle } from './lens-style';
import type { LandmarkClearance } from './map-fit';
import type { PlaceLabelTarget, ScreenArea } from './place-labels';
import type { YieldPipMode } from './pixi-yield-pips';
import type { TerrainArtStatus } from './pixi-terrain-art';
import type { SettlementSlots } from './settlement-art';

export type UnitOutlineLevel = 'municipality' | 'district' | 'state' | 'lake' | 'site';

export interface FeatureMarker {
  readonly id: string;
  readonly tile: number;
  readonly point: Point;
}

export type MapPick = (
  tile: number | null,
  municipality?: string,
  feature?: string,
  landmark?: LandmarkHit,
) => void;

export interface MapView {
  /** Projected viewport centre in EPSG:3035 metres. */
  x: number;
  y: number;
  /** CSS pixels per 5 km hex width. */
  zoom: number;
}

export type TourTarget = 'field' | 'wheel' | null;

export interface MapCamera {
  /** Zoom of the fitted overview, in CSS pixels per hex. */
  readonly fitZoom: number;
  readonly userViewRevision: number;
  readonly isRefitting: boolean;
  canRefit(revision: number): boolean;
  interruptRefit(): void;
  fit(animate?: boolean): void;
  fitBbox(bbox: Bbox, releaseBbox: Bbox, hexes?: readonly Point[], animate?: boolean): void;
  getView(): MapView;
  setView(view: MapView): void;
  frame(point: Point, zoom: number, area: ScreenArea): void;
  setPanInertia(enabled: boolean): void;
  zoomBy(factor: number): void;
  reveal(
    world: Point,
    area: ScreenArea,
    overlays: readonly ScreenArea[],
    landmark?: LandmarkClearance,
  ): void;
  centreWonder(world: Point, area: ScreenArea, overlays: readonly ScreenArea[]): boolean;
  setVisibleArea(
    area: ScreenArea,
    overlays: readonly ScreenArea[],
    refit: boolean | 'animate',
  ): void;
  screenToWorld(screenX: number, screenY: number): Point;
  resize(width: number, height: number): void;
}

export interface MapRenderer {
  enableGestures?(): Promise<void>;
  readonly camera: MapCamera;
  /** Prepare art for a restored camera while the shell lays out the map controls. */
  prepareView?(view: MapView): void;
  readonly renderedFrames: number;
  readonly lineIdle: boolean;
  readonly lineChunks: LineChunkStatus | undefined;
  readonly labelIdle: boolean;
  readonly bufferBytes: { typedArrays: number; gpuBuffers: number; texturePixels: number };
  init(container: HTMLElement): Promise<void>;
  setTiles(tiles: TileIndex, fogTiles: readonly boolean[]): void;
  setLens(data: MetricData, style: LensStyle, population?: boolean): void;
  setLineFiles(files: LineFiles): void;
  setTransportVisible(visible: boolean): void;
  readonly visibleRouteShields: readonly { route: string; x: number; y: number }[];
  setCrossings(marks: readonly CrossingMark[]): void;
  setCorridorsVisible(visible: boolean): void;
  readonly corridorsVisible: boolean;
  readonly crossingCount: number;
  /** Wonders supply the label hierarchy even when their sprites are hidden. */
  setLandmarks(wonders: readonly WonderFeature[], visible?: boolean): Promise<void>;
  /** National park tint and outline from the per-tile park share (null hides them). */
  setNationalParks(share: readonly MetricValue[] | null, tint: boolean): Promise<void>;
  /** The landmark or park name under a screen point (CSS px). */
  pickLandmark(screenX: number, screenY: number): LandmarkHit | null;
  setLandmarkHover(key: string | null): void;
  spinRiesenrad(key: string, signal: AbortSignal): Promise<void>;
  setHorizon(indices: readonly number[]): void;
  /** Landmarks and park names drawn for the current view, in placement order. */
  readonly visibleLandmarks: readonly LandmarkHit[];
  /** Landmark atlas sizes loaded so far (64, 160). */
  readonly landmarkAtlases: readonly number[];
  /** Loads relief after the first frame and reports whether it supports selectable lighting. */
  setRelief(source: ReliefSource | null): Promise<boolean>;
  setReliefVisible(visible: boolean): void;
  /** Light preset, strengths (in-hex and outside) and the in-hex weight of the active lens. */
  setReliefLight(preset: ReliefPresetId, strengths: ReliefStrengths, lensWeight: number): void;
  readonly reliefStatus: (ReliefLayerStatus & { visible: boolean; idle: boolean }) | null;
  /** Yield pips of the active yield lens (`null` hides them); the layer module loads on first use. */
  setYieldPips(mode: YieldPipMode | null): Promise<void>;
  /** Hexes and tokens of the pip layer after the last placement. */
  readonly yieldPips: { tiles: number; tokens: number; displacedLabels: number; visible: boolean };
  setUnescoMarkers(markers: readonly FeatureMarker[]): void;
  setLakeMarkers(markers: readonly FeatureMarker[]): void;
  setLakeShapes(lakes?: readonly LakeShape[]): void;
  setStrategyClosure(closure: Closure | null): void;
  setSelection(index: number | null, name?: string, municipality?: string): void;
  setSelectionPulse(index: number, opacity: number): void;
  pulseClampedSelection(index: number): void;
  setUnitOutline(indices: readonly number[], level?: UnitOutlineLevel): void;
  readonly unitOutline: readonly number[];
  setPlaceLabels(
    labels: readonly MunicipalityLabel[],
    owners?: ReadonlyMap<number, string>,
    villageSite?: VillageSite,
  ): void;
  setLabelExclusions(boxes: readonly ScreenArea[]): void;
  setTourTarget(target: TourTarget): void;
  /** Water tiles (by tile index); labels avoid covering them when another side is free. */
  setWaterTiles(water: readonly boolean[]): void;
  /** Names of the place label sprites drawn for the current view, in placement order. */
  readonly visibleLabels: readonly string[];
  /** Names drawn as town banners for the current view. */
  readonly visibleBanners: readonly string[];
  readonly visiblePlaceTargets: readonly PlaceLabelTarget[];
  readonly visibleBannerChips: readonly string[];
  setLabelChips(chips: ReadonlyMap<string, LabelChip[]>): void;
  /** Theme colours of the map and labels; call `setLens` afterwards to refill the tiles. */
  setTheme(theme: MapTheme, language: Language): void;
  setTerrainArt(
    terrain: readonly MetricValue[],
    colors: ReadonlyMap<string, string>,
    lakes?: ReadonlyMap<number, readonly LakeFeature[]>,
  ): void;
  setTerrainDetail(
    forest?: readonly MetricValue[],
    built?: readonly MetricValue[],
    slots?: SettlementSlots,
  ): void;
  setTerrainArtVisible(visible: boolean): void;
  readonly terrainArtVisible: boolean;
  /** Baked or procedural terrain art, active tiers and texture bytes. */
  readonly terrainArtStatus: TerrainArtStatus;
  setStates(states: readonly (string | null)[]): void;
  readonly stateColors: { id: string; color: string }[];
  setStateBordersVisible(visible: boolean): void;
  readonly stateBordersVisible: boolean;
  readonly canvasSize: { width: number; height: number };
  debugFill(index: number): string | null;
  /** Screen coordinates are CSS pixels relative to the canvas. */
  pick(screenX: number, screenY: number): number | null;
  pickPlace(screenX: number, screenY: number): PlaceLabelTarget | undefined;
  resize(): void;
  destroy(): void;
}
