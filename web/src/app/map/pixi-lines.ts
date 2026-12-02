import { scheduleIdle } from './idle-task';
import {
  Container,
  type Geometry,
  Graphics,
  Mesh,
  RenderLayer,
  type Shader,
  Texture,
} from 'pixi.js';
import { WIDTH, hexAt, tileKey, type Bbox, type Point } from '../core/grid/grid';
import {
  LINE_LAYERS,
  type LineFiles,
  type LineLayerId,
  type LineLevel,
} from '../core/release/line-files';
import { ReleaseError } from '../core/release/release-error';
import { isTransientFetch, retryFetch } from '../core/release/retry-fetch';
import type { TileIndex } from '../core/release/release';
import { residentLineBytes, type LineGeometry } from './line-geometry';
import { DANUBE_WIDTH_FACTOR } from './river-style';
import { lineInk, lineMask } from './line-ink';
import {
  geometryKey,
  LINE_WORKING_SET_BYTES,
  LineBudgetError,
  LineChunkCache,
  lineLevel,
  selectChunkRequests,
  type LineRequest,
} from './line-chunk-cache';
import { indexedGeometry } from './indexed-geometry';
import type { ScreenArea } from './place-labels';
import {
  CROSSING_PAINT,
  HIGHWAY_CASING_PX,
  HIGHWAY_PAINT,
  HIGHWAY_WIDTH,
  highwayClass,
  PRIMARY_ROAD_ZOOM,
  ROUTE_LINE_PAINT,
  ROUTE_SIGNS,
  routeLineOpacity,
  routeLinePaint,
} from './route-style';
import { BarrierIndex, bounds, transverseCrossing, type Barrier } from './overlap-geometry';
import type { RouteShieldAnchor } from './route-shield-layout';

// Widths are in 5 km hex units.
export const LINE_PAINT = {
  'borders-municipality': { color: 0x5a5a5a, width: 0.025 },
  rivers: { color: 0x357e98, width: 0.072 },
  ...ROUTE_LINE_PAINT,
  'borders-country': { color: 0x1f1f1f, width: 0.09 },
} satisfies Record<LineLayerId, { color: number; width: number }>;

const MIN_LINE_WIDTH = 0.5;
const RIVER_ABOVE_ROOFS = 3.75;
const CROSSOVER_ORDER = 3.5;
const DETAIL_RETRY_DELAY_MS = 150;
const OPTIONAL_LINE_LAYERS = ['borders-municipality', 'rail', 'roads-major'] as const;
type ClassGeometry = LineGeometry & {
  strokeWidth: number;
  importance: number;
  shields?: RouteShieldAnchor[];
};

const ramp = (zoom: number, from: number, to: number) =>
  Math.max(0, Math.min(1, (zoom - from) / (to - from)));
const municipalityStart = (fit: number) => Math.max(32, 1.15 * fit);

/** Keep the regional river hierarchy while slowing and then capping growth in screen pixels. */
export function riverWidthScale(zoom: number): number {
  const regional = 32;
  return zoom <= regional ? 1 : Math.min(75, regional + 0.22 * (zoom - regional)) / zoom;
}

function sameLineGeometry(a: readonly LineRequest[], b: readonly LineRequest[]): boolean {
  return (
    a.length === b.length &&
    a.every(({ path, window, highwaysOnly }, index) => {
      const { path: otherPath, window: otherWindow, highwaysOnly: otherHighwaysOnly } = b[index];
      return (
        path === otherPath &&
        highwaysOnly === otherHighwaysOnly &&
        (window === otherWindow ||
          (window && otherWindow && window.every((edge, i) => edge === otherWindow[i])))
      );
    })
  );
}

function intersects(a: ScreenArea, b: ScreenArea): boolean {
  return a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top;
}

function contains(a: ScreenArea, b: ScreenArea): boolean {
  return a.left <= b.left && a.right >= b.right && a.top <= b.top && a.bottom >= b.bottom;
}

class LineMesh extends Mesh<Geometry, Shader> {
  private area?: ScreenArea;
  private zoom = 0;
  private readonly ink?: Float32Array;
  private readonly casing?: Float32Array;
  readonly highway: boolean;

  constructor(
    readonly payload: ClassGeometry,
    private readonly layer: LineLayerId,
    mask: ReturnType<typeof lineMask> | undefined,
  ) {
    const geometry = indexedGeometry(payload.positions, payload.indices);
    const style = mask && payload.stroke && lineInk(geometry, mask, payload.stroke);
    super({
      geometry,
      shader: style?.shader,
      texture: Texture.WHITE,
      tint: LINE_PAINT[layer].color,
      eventMode: 'none',
      zIndex: -payload.importance,
    });
    this.ink = style?.ink;
    this.casing = style?.casing;
    this.highway = highwayClass(layer, payload.importance);
    // Keep the existing class reveal thresholds when using the slimmer geometry.
    const route = routeLinePaint(layer);
    this.minZoom = this.highway
      ? 0
      : route
        ? route.visibleFrom * Math.sqrt(payload.importance)
        : MIN_LINE_WIDTH / payload.strokeWidth;
  }

  private readonly minZoom: number;

  restyle(zoom: number, light: boolean, population: boolean, roofs: boolean): void {
    if (!this.ink) return;
    if (this.layer === 'rivers') this.tint = light ? 0x357e98 : 0x498ba2;
    const core = this.payload.strokeWidth * zoom;
    const cap = this.layer === 'borders-municipality' ? 1.5 : 3.5;
    const highway = HIGHWAY_PAINT[light ? 'light' : 'dark'];
    const motorway = this.payload.importance === 1;
    const width = HIGHWAY_WIDTH[motorway ? 1 : 2];
    const inner = this.highway
      ? Math.min(width.max, Math.max(width.min, core))
      : this.layer === 'rivers'
        ? core * riverWidthScale(zoom)
        : core;
    const populationRoad = this.layer === 'roads-major' && population && !this.highway;
    const casingWidth = populationRoad ? 2 : this.highway ? (roofs ? 1.5 : HIGHWAY_CASING_PX) : 0;
    const outer = inner + casingWidth;
    this.ink[0] =
      core <= 0 ? 1 : this.layer.startsWith('borders-') ? Math.min(1, cap / core) : outer / core;
    this.ink[1] = outer > 0 ? inner / outer : 1;
    this.ink[2] = this.highway ? 0.35 : this.layer === 'rivers' && light ? 0.45 : 1;
    if (this.layer === 'roads-major') {
      this.alpha = this.highway ? 0.94 : routeLineOpacity(this.layer, zoom);
      if (this.highway) this.tint = motorway ? highway.motorway : highway.trunk;
      const color = populationRoad ? CROSSING_PAINT.road : highway.casing;
      const alpha = populationRoad ? 0.6 : 1;
      this.casing!.set([
        ((color >> 16) / 255) * alpha,
        (((color >> 8) & 255) / 255) * alpha,
        ((color & 255) / 255) * alpha,
        alpha,
      ]);
    }
  }

  trim(view: ScreenArea, zoom: number, transport: boolean): void {
    this.renderable =
      zoom >= this.minZoom && (transport || (!this.highway && this.layer !== 'rail'));
    if (!this.renderable) return;
    if (this.area && contains(this.area, view) && zoom <= this.zoom * 1.5) return;
    const pad = 180 / zoom;
    const area = {
      left: view.left - pad,
      top: view.top - pad,
      right: view.right + pad,
      bottom: view.bottom + pad,
    };
    this.area = area;
    this.zoom = zoom;
    const { batches, indices } = this.payload;
    const visible = batches.filter((batch) => intersects(batch, area));
    const count = visible.reduce((sum, { start, end }) => sum + end - start, 0);
    this.visible = count > 0;
    if (!count) return;
    const buffer = this.geometry.getIndex();
    if (count === indices.length) {
      if (buffer.data !== indices) buffer.data = indices;
      return;
    }
    const clipped = new Uint32Array(count);
    let offset = 0;
    for (const { start, end } of visible) {
      clipped.set(indices.subarray(start, end), offset);
      offset += end - start;
    }
    buffer.data = clipped;
  }

  override destroy(): void {
    const geometry = this.geometry;
    this.shader?.destroy();
    super.destroy();
    geometry.destroy(true);
  }
}

function layerOpacity(layer: LineLayerId, zoom: number, fit: number): number {
  if (layer === 'borders-municipality') {
    const start = municipalityStart(fit);
    return ramp(zoom, start, start + 16) * (1 - 0.45 * ramp(zoom, 90, 160));
  }
  return layer === 'rail' ? routeLineOpacity(layer, zoom) : 1;
}

interface DrawnLayer {
  path: string;
  group: Container<LineMesh>;
}

interface ChunkLayer {
  group: Container<LineMesh>;
  requests: readonly LineRequest[];
  level: number;
}

export interface LineChunkStatus {
  level: string | undefined;
  visible: string[];
  missing: string[];
  resident: number;
  reserved: number;
  limit: number;
  cancelled: number;
}

/** One live mesh per layer and class. Idle work follows the latest camera. */
export class PixiLines extends Container {
  private files?: LineFiles;
  private levels?: readonly LineLevel[];
  private catalogueRetryAt = 0;
  private catalogueError?: unknown;
  private level?: number;
  private desired = new Map<LineLayerId, string>();
  private readonly drawn = new Map<LineLayerId, DrawnLayer>();
  private readonly failed = new Map<LineLayerId, { path: string; error: unknown }>();
  private view?: { zoom: number; fitZoom: number; area: ScreenArea };
  private started = false;
  private afterPaint?: number;
  private timer?: number;
  private cancelScheduled?: () => void;
  private loading = false;
  private readonly workers = new Set<Worker>();
  private readonly builds = new Map<Worker, () => void>();
  private coverage?: Pick<TileIndex, 'q' | 'r'>;
  private coverageByKey?: TileIndex['byKey'];
  private fog: readonly boolean[] = [];
  private coverageMask?: ReturnType<typeof lineMask>;
  private light = true;
  private population = false;
  private transport = true;
  private chunks?: LineChunkCache<LineMesh[]>;
  private visibleChunks: LineRequest[] = [];
  private requestedChunks: LineRequest[] = [];
  private readonly fallbackLevels = new Map<LineLayerId, LineLevel>();
  private readonly droppedLayers = new Set<(typeof OPTIONAL_LINE_LAYERS)[number]>();
  private fallbackDemand?: readonly LineRequest[];
  private detailRetry?: number;
  private readonly chunkLayers = new Map<LineLayerId, ChunkLayer>();
  private swapFrame?: number;
  private roofs = false;
  private overlap?: BarrierIndex;
  private readonly highwaysAboveRoofs = new RenderLayer({ sortableChildren: true });
  private readonly crossover = new Graphics({ eventMode: 'none', zIndex: CROSSOVER_ORDER });
  private crossoverView?: ScreenArea;
  private crossoverZoom = 0;

  constructor(
    private readonly changed: () => void,
    private readonly report: (error: unknown, recovered?: boolean) => void,
  ) {
    super({ eventMode: 'none', sortableChildren: true });
    this.highwaysAboveRoofs.zIndex = 3.4;
    this.addChild(this.highwaysAboveRoofs, this.crossover);
  }

  setFiles(files: LineFiles): void {
    this.files = files;
    if (files.spatial) {
      this.chunks = new LineChunkCache(
        LINE_WORKING_SET_BYTES,
        async ({ layer, path, window, highwaysOnly }, budget, signal) => {
          const bytes = await files.bytes(layer, path, signal);
          signal.throwIfAborted();
          const meshes = await this.build(layer, path, bytes, budget, signal, window, highwaysOnly);
          signal.throwIfAborted();
          return {
            bytes: meshes.reduce((total, mesh) => total + residentLineBytes(mesh), 0),
            value: meshes.map((payload) => this.makeMesh(payload, layer)),
          };
        },
        (meshes) => {
          for (const mesh of meshes) mesh.destroy();
        },
        () => {
          this.scheduleSwap();
          this.schedule();
        },
        this.report,
      );
    }
  }

  setCoverage({ q, r, byKey }: TileIndex, fog: readonly boolean[]): void {
    this.coverage = { q, r };
    this.coverageByKey = byKey;
    this.fog = fog;
    this.coverageMask?.source.destroy();
    this.coverageMask = undefined;
    for (const worker of this.workers) worker.postMessage({ coverage: this.coverage });
    for (const { group } of this.drawn.values()) group.destroy({ children: true });
    this.drawn.clear();
    this.invalidateOverlap();
    for (const { error } of this.failed.values()) this.report(error, true);
    this.failed.clear();
  }

  get maskBytes(): number {
    return this.coverageMask?.bytes ?? 0;
  }

  private makeMesh(payload: ClassGeometry, layer: LineLayerId): LineMesh {
    const mask = payload.stroke
      ? (this.coverageMask ??= lineMask(this.coverage!, this.fog))
      : undefined;
    const mesh = new LineMesh(payload, layer, mask);
    mesh.restyle(this.view?.zoom ?? 0, this.light, this.population, this.roofs);
    return mesh;
  }

  setStyle(light: boolean, population: boolean): void {
    this.light = light;
    this.population = population;
    for (const mesh of this.meshes)
      mesh.restyle(this.view?.zoom ?? 0, light, population, this.roofs);
    this.crossoverView = undefined;
  }

  setTransportVisible(visible: boolean): void {
    if (visible === this.transport) return;
    this.transport = visible;
    this.crossoverView = undefined;
    if (this.view) {
      this.choose();
      this.trimDrawn(this.view.area, this.view.zoom);
    }
    this.changed();
  }

  setSettlementPass(visible: boolean): void {
    if (visible === this.roofs) return;
    this.roofs = visible;
    const layers = this.chunks ? this.chunkLayers : this.drawn;
    const roads = layers.get('roads-major');
    if (visible && roads)
      this.highwaysAboveRoofs.attach(...roads.group.children.filter((mesh) => mesh.highway));
    else this.highwaysAboveRoofs.detachAll();
    const river = layers.get('rivers');
    if (river) river.group.zIndex = this.layerOrder('rivers');
    this.setStyle(this.light, this.population);
  }

  private layerOrder(layer: LineLayerId): number {
    return this.roofs && layer === 'rivers' ? RIVER_ABOVE_ROOFS : LINE_LAYERS.indexOf(layer);
  }

  private invalidateOverlap(): void {
    this.overlap = undefined;
    this.crossoverView = undefined;
  }

  private barrierIndex(): BarrierIndex {
    if (this.overlap) return this.overlap;
    const index = new BarrierIndex();
    const layers = this.chunks ? this.chunkLayers : this.drawn;
    for (const layer of ['rivers', 'roads-major'] as const) {
      for (const { payload, highway } of layers.get(layer)?.group.children ?? []) {
        if (payload.barriers && (layer === 'rivers' || highway))
          index.add(payload.barriers, payload.strokeWidth, layer === 'rivers');
      }
    }
    return (this.overlap = index);
  }

  /** A missing or coarser barrier layer cannot establish that an offset stays on the same side. */
  barriersNear(point: Point, reach: number): Barrier[] | undefined {
    if (!this.files || !this.levels || this.level === undefined) return;
    const level = this.levels[this.level];
    const area = bounds(point, point, reach);
    if (!this.view || !contains(this.view.area, bounds(point, point))) return;
    for (const layer of ['rivers', 'roads-major'] as const) {
      const canonical = this.files.canonical[layer];
      if (!canonical) continue;
      const active = this.fallbackLevels.get(layer) ?? level;
      const path = active.layers[layer];
      const detail = active.id === 'detail' || path === canonical;
      if (!path || !detail) return;
      if (this.chunks) {
        const drawn = this.chunkLayers.get(layer);
        for (const request of this.visibleChunks) {
          if (request.layer !== layer) continue;
          if (request.window) {
            const [west, south, east, north] = request.window.map(
              (coordinate) => coordinate / WIDTH,
            );
            if (!contains({ left: west, top: -north, right: east, bottom: -south }, area)) return;
          }
          if (!drawn?.requests.some((ready) => geometryKey(ready) === geometryKey(request))) return;
        }
      } else if (this.drawn.get(layer)?.path !== path) return;
    }
    return [...this.barrierIndex().in(area)];
  }

  riverTouches(box: ScreenArea): boolean {
    for (const line of this.barrierIndex().in(box)) if (line.water) return true;
    return false;
  }

  /** A narrow rim follows the river for just the width of a transverse motorway crossing. */
  drawCrossovers(): boolean {
    if (!this.view || !this.roofs || !this.transport) {
      if (!this.crossover.visible) return false;
      this.crossover.visible = false;
      return true;
    }
    const { area, zoom } = this.view;
    // Keep a padded drawing while panning. Only new geometry or a changed zoom rebuilds it.
    if (
      this.crossoverView &&
      contains(this.crossoverView, area) &&
      zoom === this.crossoverZoom &&
      this.crossover.visible
    )
      return false;
    const pad = 96 / zoom;
    this.crossoverView = {
      left: area.left - pad,
      right: area.right + pad,
      top: area.top - pad,
      bottom: area.bottom + pad,
    };
    this.crossoverZoom = zoom;
    this.crossover.visible = true;
    this.crossover.clear();
    const barriers = this.barrierIndex();
    for (const river of barriers.in(this.crossoverView)) {
      if (!river.water) continue;
      const [x, y] = river.a;
      const dx = river.b[0] - x;
      const dy = river.b[1] - y;
      const length = Math.hypot(dx, dy);
      const runs: [number, number][] = [];
      for (const road of barriers.in(bounds(river.a, river.b))) {
        if (road.water) continue;
        const crossing = transverseCrossing(river, road, 0.35);
        if (!crossing) continue;
        const { q, r } = hexAt((x + dx * crossing.t) * WIDTH, -(y + dy * crossing.t) * WIDTH);
        const tile = this.coverageByKey?.get(tileKey(q, r));
        if (tile === undefined || this.fog[tile]) continue;
        const max =
          road.width === HIGHWAY_WIDTH[1].hex ? HIGHWAY_WIDTH[1].max : HIGHWAY_WIDTH[2].max;
        const half = (Math.min(max, road.width * zoom) / 2 + 1) / (crossing.sin * length * zoom);
        runs.push([Math.max(0, crossing.t - half), Math.min(1, crossing.t + half)]);
      }
      // Adjacent signed carriageways share a rim when their crossing windows overlap.
      runs.sort(([a], [b]) => a - b);
      for (let i = 0; i < runs.length; i++) {
        const [start, initialEnd] = runs[i];
        let end = initialEnd;
        while (i + 1 < runs.length && runs[i + 1][0] <= end) end = Math.max(end, runs[++i][1]);
        this.crossover.moveTo(x + dx * start, y + dy * start).lineTo(x + dx * end, y + dy * end);
      }
      if (runs.length)
        this.crossover.stroke({
          color: this.light ? 0x535c64 : 0x88939c,
          width: river.width * riverWidthScale(zoom) + 1.5 / zoom,
        });
    }
    return true;
  }

  get idle(): boolean {
    return (
      !this.files ||
      (!!this.levels &&
        !this.loading &&
        this.cancelScheduled === undefined &&
        (this.chunks
          ? !this.chunks.pending &&
            !this.chunks.retrying &&
            this.detailRetry === undefined &&
            this.swapFrame === undefined
          : !this.next()))
    );
  }

  get visibleRouteLines() {
    const layers = this.chunks ? this.chunkLayers : this.drawn;
    const roads = layers.get('roads-major')?.group;
    const rail = layers.get('rail')?.group;
    const drawn = (mesh: LineMesh) => mesh.visible && mesh.renderable;
    return ROUTE_SIGNS.filter((sign) =>
      sign === 'rail'
        ? this.transport && rail?.visible && rail.children.some(drawn)
        : roads?.visible &&
          roads.children.some((mesh) => mesh.highway === (sign === 'highway') && drawn(mesh)),
    );
  }

  *shieldAnchors(): IterableIterator<RouteShieldAnchor> {
    const roads = (this.chunks ? this.chunkLayers : this.drawn).get('roads-major')?.group;
    if (!this.transport || !roads?.visible) return;
    for (const mesh of roads.children) {
      if (mesh.visible && mesh.renderable && mesh.payload.shields) yield* mesh.payload.shields;
    }
  }

  get chunkStatus(): LineChunkStatus | undefined {
    if (!this.chunks) return undefined;
    return {
      ...this.chunks.stats,
      level: this.levels?.[this.level ?? 0]?.id,
      visible: this.visibleChunks.map(({ path }) => path),
      missing: this.visibleChunks
        .filter(
          (request) =>
            !this.chunkLayers
              .get(request.layer)
              ?.requests.some((drawn) => geometryKey(drawn) === geometryKey(request)),
        )
        .map(({ path }) => path),
    };
  }

  start(): void {
    if (!this.files || this.started) return;
    this.started = true;
    this.afterPaint = requestAnimationFrame(() => {
      this.afterPaint = undefined;
      // Leave startup a separate paint and a brief quiet window before prefetch.
      this.timer = window.setTimeout(
        () => {
          this.timer = undefined;
          this.schedule();
        },
        this.chunks ? 0 : 150,
      );
    });
  }

  move(zoom: number, fitZoom: number, area: ScreenArea): void {
    const previous = this.view;
    this.view = { zoom, fitZoom, area };
    if (this.chunks || zoom !== previous?.zoom || fitZoom !== previous.fitZoom) this.choose();
    if (this.started && this.catalogueRetryAt) this.schedule();
    if (this.swapFrame !== undefined) {
      // Attach resident chunks in the same frame as a camera move across a seam.
      cancelAnimationFrame(this.swapFrame);
      this.swapFrame = undefined;
      this.swapChunks();
    }
    this.trimDrawn(area, zoom, zoom !== previous?.zoom);
  }

  private trimDrawn(area: ScreenArea, zoom: number, restyle = false): void {
    const fitZoom = this.view!.fitZoom;
    for (const [layer, { group }] of this.drawn) {
      group.alpha = layerOpacity(layer, zoom, fitZoom);
      if (group.visible)
        for (const mesh of group.children) {
          if (restyle) mesh.restyle(zoom, this.light, this.population, this.roofs);
          mesh.trim(area, zoom, this.transport);
        }
    }
    for (const [layer, { group }] of this.chunkLayers) {
      group.alpha = layerOpacity(layer, zoom, fitZoom);
      for (const mesh of group.children) {
        if (restyle) mesh.restyle(zoom, this.light, this.population, this.roofs);
        mesh.trim(area, zoom, this.transport);
      }
    }
  }

  private choose(): void {
    if (!this.view || !this.levels) return;
    const { zoom, fitZoom } = this.view;
    const previousLevel = this.level;
    this.level = lineLevel(this.levels, zoom, this.level);
    const level = this.levels[this.level];
    const { layers } = level;
    const active = new Map<LineLayerId, number>();
    for (const layer of LINE_LAYERS) {
      const minZoom = layer === 'borders-municipality' ? municipalityStart(fitZoom) : 0;
      const maxWidth = LINE_PAINT[layer].width * (layer === 'rivers' ? DANUBE_WIDTH_FACTOR : 1);
      const strokeMinZoom =
        layer === 'roads-major'
          ? this.transport
            ? 0
            : PRIMARY_ROAD_ZOOM
          : (routeLinePaint(layer)?.visibleFrom ?? MIN_LINE_WIDTH / maxWidth);
      const enabled = layer !== 'rail' || this.transport;
      const path = enabled && zoom >= minZoom && zoom >= strokeMinZoom ? layers[layer] : undefined;
      if (this.chunks) {
        if (path) active.set(layer, maxWidth);
        continue;
      }
      const failure = this.failed.get(layer);
      if (failure && path !== failure.path) {
        this.failed.delete(layer);
        this.report(failure.error, true);
      }
      if (path) this.desired.set(layer, path);
      else this.desired.delete(layer);
      const drawn = this.drawn.get(layer);
      if (drawn) drawn.group.visible = !!path;
    }
    if (this.chunks) {
      const spatial = this.files!.spatial!;
      const requested = selectChunkRequests(
        spatial,
        level,
        active,
        this.view.area,
        zoom,
        this.requestedChunks.some((request) => request.window !== undefined),
      );
      if (previousLevel !== this.level) {
        this.resetLineDetail();
        this.cancelDetailRetry();
      }
      if (this.fallbackDemand && !sameLineGeometry(requested.visible, this.requestedChunks)) {
        this.cancelDetailRetry();
        // Keep the coarse layer while the preferred window or chunk set wavers at a seam.
        if (!sameLineGeometry(requested.visible, this.fallbackDemand)) {
          this.detailRetry = window.setTimeout(() => {
            this.detailRetry = undefined;
            this.resetLineDetail();
            this.choose();
          }, DETAIL_RETRY_DELAY_MS);
        }
      }
      this.requestedChunks = requested.visible;
      const simplified = this.fallbackLevels.size || this.droppedLayers.size;
      const { visible, prefetch } = simplified
        ? selectChunkRequests(
            spatial,
            level,
            new Map(
              [...active].filter(
                ([layer]) =>
                  (layer !== 'borders-municipality' && layer !== 'rail') ||
                  !this.droppedLayers.has(layer),
              ),
            ),
            this.view.area,
            zoom,
            this.visibleChunks.some((request) => request.window !== undefined),
            this.fallbackLevels,
          )
        : requested;
      if (this.droppedLayers.has('roads-major')) {
        for (const request of [...visible, ...prefetch]) {
          if (request.layer === 'roads-major') request.highwaysOnly = true;
        }
      }
      if (!sameLineGeometry(visible, this.visibleChunks)) {
        this.visibleChunks = visible;
        this.scheduleSwap();
      }
      this.chunks.setDemand(visible, prefetch);
    }
    this.schedule();
  }

  private cancelDetailRetry(): void {
    if (this.detailRetry !== undefined) clearTimeout(this.detailRetry);
    this.detailRetry = undefined;
  }

  private resetLineDetail(): void {
    this.fallbackLevels.clear();
    this.droppedLayers.clear();
    this.fallbackDemand = undefined;
  }

  private lowerLineDetail(failed: LineRequest): void {
    if (!this.visibleChunks.some((request) => geometryKey(request) === geometryKey(failed))) return;
    const levels = this.levels!;
    const lower = (layer: LineLayerId) => {
      const current = this.fallbackLevels.get(layer);
      const index = current ? levels.indexOf(current) : this.level!;
      const coarser = levels
        .slice(0, index)
        .reverse()
        .find((level) => level.layers[layer]);
      if (!coarser) return false;
      this.fallbackLevels.set(layer, coarser);
      return true;
    };
    const visible = new Set(this.visibleChunks.map(({ layer }) => layer));
    const optional = OPTIONAL_LINE_LAYERS.find(
      (layer) => visible.has(layer) && !this.droppedLayers.has(layer),
    );
    let action: string;
    if (optional === 'borders-municipality' && lower(optional)) {
      action = 'coarser municipal borders';
    } else if (optional) {
      this.droppedLayers.add(optional);
      action = optional === 'roads-major' ? 'omit primary roads' : `omit ${optional}`;
    } else {
      // Keep the essential layers, using published coarser geometry if needed.
      const layer = [failed.layer, ...visible].find(lower);
      action = layer ? `coarser ${layer}` : 'no coarser geometry available';
      if (!layer) {
        this.logBudget(failed, action);
        return;
      }
    }
    this.logBudget(failed, action);
    this.fallbackDemand = this.requestedChunks;
    this.cancelDetailRetry();
    this.choose();
  }

  private logBudget({ path }: LineRequest, action: string): void {
    console.debug(`Atlas4X line working set: ${action} (${path})`, this.chunks!.stats);
  }

  private scheduleSwap(): void {
    if (this.swapFrame !== undefined || this.destroyed) return;
    this.swapFrame = requestAnimationFrame(() => {
      this.swapFrame = undefined;
      this.swapChunks();
    });
  }

  private swapChunks(): void {
    const cache = this.chunks!;
    const level = this.level!;
    const view = this.view!;
    let changed = false;
    let transitioning = false;
    for (const layer of LINE_LAYERS) {
      const fallback = this.fallbackLevels.get(layer);
      const layerLevel = fallback ? this.levels!.indexOf(fallback) : level;
      const requests = this.visibleChunks.filter((request) => request.layer === layer);
      let drawn = this.chunkLayers.get(layer);
      if (
        (layer === 'rivers' || (drawn?.group.children.length && drawn.level !== layerLevel)) &&
        requests.some((request) => !cache.settled(request))
      ) {
        transitioning = true;
        continue;
      }
      const previous = drawn?.requests;
      const ready = requests.flatMap((request) => {
        if (cache.get(geometryKey(request)) !== undefined) return [request];
        const fallback = previous?.find((old) => old.path === request.path);
        return fallback && cache.get(geometryKey(fallback)) !== undefined ? [fallback] : [];
      });
      const meshes = ready.flatMap((request) => cache.get(geometryKey(request))!);
      const allowed =
        layer === 'roads-major' && this.droppedLayers.has(layer)
          ? meshes.filter((mesh) => mesh.highway)
          : meshes;
      if (
        drawn?.level === layerLevel &&
        previous?.length === ready.length &&
        ready.every((request, i) => geometryKey(request) === geometryKey(previous[i])) &&
        drawn.group.children.length === allowed.length
      )
        continue;
      if (!drawn) {
        if (!ready.length) continue;
        const group = new Container<LineMesh>({
          eventMode: 'none',
          sortableChildren: true,
          zIndex: this.layerOrder(layer),
          alpha: layerOpacity(layer, view.zoom, view.fitZoom),
        });
        drawn = { group, requests: [], level: layerLevel };
        this.chunkLayers.set(layer, drawn);
        this.addChild(group);
      }
      drawn.group.removeChildren();
      for (const mesh of allowed) {
        mesh.restyle(view.zoom, this.light, this.population, this.roofs);
        mesh.trim(view.area, view.zoom, this.transport);
        drawn.group.addChild(mesh);
        if (this.roofs && mesh.highway) this.highwaysAboveRoofs.attach(mesh);
      }
      drawn.requests = ready;
      drawn.level = layerLevel;
      if (layer === 'rivers' || layer === 'roads-major') this.invalidateOverlap();
      changed = true;
    }
    if (!transitioning && this.levels![level].id === 'overview') {
      cache.retain(new Set(this.visibleChunks.map(geometryKey)));
    }
    if (changed) this.changed();
  }

  private next(): [LineLayerId, string] | undefined {
    for (const [layer, path] of this.desired) {
      if (this.drawn.get(layer)?.path !== path && this.failed.get(layer)?.path !== path)
        return [layer, path];
    }
    return undefined;
  }

  private schedule(): void {
    if (
      this.loading ||
      this.cancelScheduled !== undefined ||
      (!this.catalogueDue() && (this.chunks ? !this.chunks.canStart : !this.next()))
    )
      return;
    const run = () => {
      this.cancelScheduled = undefined;
      if (!this.catalogueDue() && this.chunks) {
        const chunks = this.chunks;
        void chunks.loadNext().then((failed) => {
          if (failed && !this.destroyed) this.lowerLineDetail(failed);
        });
        this.schedule();
      } else void this.loadNext();
    };
    this.cancelScheduled = scheduleIdle(run, 250);
  }

  private catalogueDue(): boolean {
    return (
      !this.levels || (this.catalogueRetryAt > 0 && performance.now() >= this.catalogueRetryAt)
    );
  }

  private async loadNext(): Promise<void> {
    if (!this.files) return;
    this.loading = true;
    try {
      if (this.catalogueDue()) {
        try {
          this.levels = await retryFetch(() => this.files!.levels());
          this.catalogueRetryAt = 0;
          if (!this.destroyed && this.catalogueError) this.report(this.catalogueError, true);
          this.catalogueError = undefined;
        } catch (error) {
          this.catalogueError = error;
          if (!this.destroyed) this.report(error);
          this.catalogueRetryAt = isTransientFetch(error) ? performance.now() + 1500 : 0;
          this.levels = [{ minPxPerHex: 0, layers: this.chunks ? {} : this.files.canonical }];
        }
        if (!this.destroyed) this.choose();
        return;
      }

      const request = this.next();
      if (!request) return;
      const [layer, path] = request;
      const coverage = this.coverage;
      const current = () =>
        !this.destroyed && this.coverage === coverage && this.desired.get(layer) === path;
      try {
        const meshes = await retryFetch(async () => {
          if (!current()) return;
          const bytes = await this.files!.bytes(layer, path);
          if (current()) return this.build(layer, path, bytes);
          return;
        });
        if (!meshes || !current()) return;
        const group = new Container<LineMesh>({
          eventMode: 'none',
          zIndex: this.layerOrder(layer),
          alpha: layerOpacity(layer, this.view?.zoom ?? 0, this.view?.fitZoom ?? 0),
        });
        for (const payload of meshes) {
          const mesh = this.makeMesh(payload, layer);
          if (this.view) mesh.trim(this.view.area, this.view.zoom, this.transport);
          group.addChild(mesh);
          if (this.roofs && mesh.highway) this.highwaysAboveRoofs.attach(mesh);
        }
        this.drawn.get(layer)?.group.destroy({ children: true });
        this.drawn.set(layer, { path, group });
        this.addChild(group);
        if (layer === 'rivers' || layer === 'roads-major') this.invalidateOverlap();
        this.changed();
      } catch (error) {
        if (current()) {
          this.failed.set(layer, { path, error });
          this.report(error);
        }
      }
    } finally {
      this.loading = false;
      if (!this.destroyed) this.schedule();
    }
  }

  private build(
    layer: LineLayerId,
    path: string,
    bytes: ArrayBuffer,
    budget?: number,
    signal?: AbortSignal,
    window?: Bbox,
    highwaysOnly?: boolean,
  ): Promise<ClassGeometry[]> {
    let worker = [...this.workers].find((worker) => !this.builds.has(worker));
    if (!worker) {
      worker = new Worker(new URL('./line-geometry.worker', import.meta.url), {
        type: 'module',
      });
      this.workers.add(worker);
      worker.postMessage({ coverage: this.coverage });
    }
    const activeWorker = worker;
    return new Promise((resolve, reject) => {
      const invalid = new ReleaseError('invalid', path);
      const cleanup = () => {
        signal?.removeEventListener('abort', abort);
        this.builds.delete(activeWorker);
      };
      const discard = (error: unknown) => {
        cleanup();
        activeWorker.terminate();
        this.workers.delete(activeWorker);
        reject(error);
      };
      const abort = () => discard(signal?.reason ?? invalid);
      this.builds.set(activeWorker, abort);
      signal?.addEventListener('abort', abort, { once: true });
      activeWorker.onmessage = ({
        data,
      }: MessageEvent<{ meshes?: ClassGeometry[]; overBudget?: boolean }>) => {
        cleanup();
        if (data.meshes) resolve(data.meshes);
        else reject(data.overBudget ? new LineBudgetError(path) : invalid);
      };
      activeWorker.onerror = activeWorker.onmessageerror = () =>
        discard(signal?.reason ?? new ReleaseError('fetch', path));
      activeWorker.postMessage(
        { layer, path, bytes, width: LINE_PAINT[layer].width, budget, window, highwaysOnly },
        [bytes],
      );
    });
  }

  get meshes(): readonly LineMesh[] {
    return (
      this.chunks?.values.flat() ?? [...this.drawn.values()].flatMap(({ group }) => group.children)
    );
  }

  override destroy(): void {
    if (this.afterPaint !== undefined) cancelAnimationFrame(this.afterPaint);
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.cancelDetailRetry();
    this.cancelScheduled?.();
    this.cancelScheduled = undefined;
    if (this.swapFrame !== undefined) cancelAnimationFrame(this.swapFrame);
    this.chunks?.destroy();
    for (const abort of this.builds.values()) abort();
    for (const worker of this.workers) worker.terminate();
    this.workers.clear();
    this.drawn.clear();
    super.destroy({ children: true });
    this.coverageMask?.source.destroy();
  }
}
