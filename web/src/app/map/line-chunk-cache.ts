import { WIDTH, type Bbox } from '../core/grid/grid';
import type { LineFiles, LineLayerId, LineLevel } from '../core/release/line-files';
import { ReleaseError } from '../core/release/release-error';
import type { ScreenArea } from './place-labels';

export interface LineRequest {
  layer: LineLayerId;
  path: string;
  bytes: number;
  bounds?: Bbox;
  /** Optional EPSG:3035 window used to limit tessellation within the published chunk. */
  window?: Bbox;
  highwaysOnly?: boolean;
}

export const LINE_WORKING_SET_BYTES = 22 * 1024 * 1024;
// Keep the geometry-window threshold independent of extra in-flight staging room.
const WINDOWED_ESTIMATE_BYTES = 18 * 1024 * 1024;
const WINDOW_STEP = 8 * WIDTH;
const RETRY_DELAYS_MS = [250, 500, 1000];

export const geometryKey = ({ path, window, highwaysOnly }: LineRequest): string =>
  path + (window ? `@${window.join(',')}` : '') + (highwaysOnly ? '@highways' : '');

export function lineLevel(levels: readonly LineLevel[], zoom: number, previous = 0): number {
  let level = previous;
  while (level + 1 < levels.length && zoom >= levels[level + 1].minPxPerHex) level++;
  while (level > 0 && zoom < levels[level].minPxPerHex * 0.9) level--;
  return level;
}

function projected(view: ScreenArea, pad: number): Bbox {
  return [
    (view.left - pad) * WIDTH,
    -(view.bottom + pad) * WIDTH,
    (view.right + pad) * WIDTH,
    -(view.top - pad) * WIDTH,
  ];
}

export function overlaps(a: Bbox, b: Bbox): boolean {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

export function selectChunkRequests(
  spatial: NonNullable<LineFiles['spatial']>,
  level: LineLevel,
  active: ReadonlyMap<LineLayerId, number>,
  view: ScreenArea,
  zoom: number,
  windowed = false,
  fallbackLevels?: ReadonlyMap<LineLayerId, LineLevel>,
): { visible: LineRequest[]; prefetch: LineRequest[] } {
  const visible: LineRequest[] = [];
  const prefetch: LineRequest[] = [];
  for (const [layer, width] of active) {
    const chosen = fallbackLevels?.get(layer) ?? level;
    const path = chosen.layers[layer];
    if (!path) continue;
    const chunks =
      chosen.id === 'regional' || chosen.id === 'detail'
        ? spatial.index[chosen.id].get(layer)
        : undefined;
    if (!chunks) {
      visible.push({ layer, path, bytes: spatial.size(path) });
      continue;
    }
    // Bevels and butt ends reach at most a half-width past the centre line.
    const area = projected(view, width / 2 + 0.0001);
    const ahead = projected(view, width / 2 + 180 / zoom);
    for (const chunk of chunks) {
      if (overlaps(area, chunk.bounds)) visible.push({ ...chunk, layer });
      else if (overlaps(ahead, chunk.bounds)) prefetch.push({ ...chunk, layer });
    }
  }
  // Whole chunks are cheaper to reuse. At dense intersections the decoded file sizes
  // estimate that full mesh backing arrays and indices can exhaust the reservation.
  const total = visible.reduce((sum, request) => sum + request.bytes, 0);
  if (total * (windowed ? 4 : 3.5) <= WINDOWED_ESTIMATE_BYTES) return { visible, prefetch };
  const [west, south, east, north] = projected(view, 1 + 180 / zoom);
  const window: Bbox = [
    Math.floor(west / WINDOW_STEP) * WINDOW_STEP,
    Math.floor(south / WINDOW_STEP) * WINDOW_STEP,
    Math.ceil(east / WINDOW_STEP) * WINDOW_STEP,
    Math.ceil(north / WINDOW_STEP) * WINDOW_STEP,
  ];
  const limitGeometry = (request: LineRequest): LineRequest => {
    const bounds = request.bounds;
    if (
      !bounds ||
      (window[0] <= bounds[0] &&
        window[1] <= bounds[1] &&
        window[2] >= bounds[2] &&
        window[3] >= bounds[3])
    )
      return request;
    return {
      ...request,
      window: [
        Math.max(bounds[0], window[0]),
        Math.max(bounds[1], window[1]),
        Math.min(bounds[2], window[2]),
        Math.min(bounds[3], window[3]),
      ],
    };
  };
  return { visible: visible.map(limitGeometry), prefetch: prefetch.map(limitGeometry) };
}

export class LineBudgetError extends Error {}

interface Resident<T> {
  value: T;
  bytes: number;
}

interface FailedChunk {
  attempts: number;
  timer?: ReturnType<typeof setTimeout>;
  error?: unknown;
}

/** Shared reservations for up to two cancellable builds, including input and worker geometry. */
export class LineChunkCache<T> {
  private visible = new Map<string, LineRequest>();
  private prefetch = new Map<string, LineRequest>();
  private readonly resident = new Map<string, Resident<T>>();
  private readonly failed = new Map<string, FailedChunk>();
  private readonly invalid = new Map<string, ReleaseError>();
  private visibleError?: unknown;
  private readonly limited = new Set<string>();
  private readonly jobs = new Map<string, { controller: AbortController; bytes: number }>();
  private readonly exclusive = new Set<string>();
  private destroyed = false;
  private used = 0;
  private cancelled = 0;

  constructor(
    readonly capacity: number,
    private readonly load: (
      request: LineRequest,
      budget: number,
      signal: AbortSignal,
    ) => Promise<Resident<T>>,
    private readonly dispose: (value: T) => void,
    private readonly changed: () => void,
    private readonly report: (error: unknown, recovered?: boolean) => void,
  ) {}

  setDemand(visible: readonly LineRequest[], prefetch: readonly LineRequest[]): void {
    const active = new Map(visible.map((request) => [geometryKey(request), request]));
    const next = new Map(prefetch.map((request) => [geometryKey(request), request]));
    if (
      active.size !== this.visible.size ||
      [...active.keys()].some((path) => !this.visible.has(path))
    ) {
      this.limited.clear();
      // Touch current entries in insertion order so recently displayed chunks outlive older ones.
      for (const path of active.keys()) {
        const entry = this.resident.get(path);
        if (entry) {
          this.resident.delete(path);
          this.resident.set(path, entry);
        }
      }
    }
    for (const [key, failure] of this.failed) {
      if (!active.has(key) && (!next.has(key) || failure.error !== undefined)) {
        clearTimeout(failure.timer);
        this.failed.delete(key);
      }
    }
    this.visible = active;
    this.prefetch = next;
    this.reportVisibleError();
    for (const [key, { controller }] of this.jobs) {
      if (
        !controller.signal.aborted &&
        !active.has(key) &&
        (!next.has(key) || this.nextVisible())
      ) {
        this.cancelled++;
        controller.abort();
      }
    }
    for (const key of this.exclusive) {
      if (!active.has(key) && !next.has(key)) this.exclusive.delete(key);
    }
  }

  private reportVisibleError(): void {
    let next: unknown;
    for (const [key, { path }] of this.visible) {
      next = this.invalid.get(path) ?? this.failed.get(key)?.error;
      if (next !== undefined) break;
    }
    if (next === this.visibleError) return;
    if (this.visibleError !== undefined) this.report(this.visibleError, true);
    this.visibleError = next;
    if (next !== undefined) this.report(next);
  }

  get(path: string): T | undefined {
    return this.resident.get(path)?.value;
  }
  get values(): T[] {
    return Array.from(this.resident.values(), ({ value }) => value);
  }
  get stats() {
    return {
      resident: this.used,
      reserved: this.reserved,
      limit: this.capacity,
      cancelled: this.cancelled,
    };
  }
  get pending(): boolean {
    return this.jobs.size > 0 || !!this.next();
  }
  private get reserved(): number {
    let bytes = 0;
    for (const job of this.jobs.values()) bytes += job.bytes;
    return bytes;
  }

  private loadsAlone(key: string): boolean {
    // Keep an HTTP retry from fetching again solely because it shared a geometry reservation.
    return this.exclusive.has(key) || this.failed.has(key);
  }

  private startable(): LineRequest | undefined {
    if (this.destroyed || this.jobs.size >= 2) return;
    const request = this.next();
    if (!request || !this.jobs.size) return request;
    const key = geometryKey(request);
    if (this.loadsAlone(key) || this.loadsAlone(this.jobs.keys().next().value!)) return;
    let available = this.capacity - this.used - this.reserved;
    if (this.visible.has(key)) {
      for (const [path, entry] of this.resident) {
        if (!this.visible.has(path)) available += entry.bytes;
      }
    }
    return available >= this.target(request) ? request : undefined;
  }

  get canStart(): boolean {
    return !!this.startable();
  }

  get retrying(): boolean {
    for (const [key, failure] of this.failed) {
      if (failure.timer !== undefined && this.visible.has(key)) return true;
    }
    return false;
  }
  settled(request: LineRequest): boolean {
    // A failed chunk must release the layer swap while its retry is pending.
    const key = geometryKey(request);
    return (
      this.resident.has(key) ||
      this.failed.has(key) ||
      this.invalid.has(request.path) ||
      this.limited.has(key)
    );
  }

  private canLoad(key: string, { path }: LineRequest): boolean {
    return (
      !this.resident.has(key) &&
      !this.jobs.has(key) &&
      !this.limited.has(key) &&
      !this.invalid.has(path)
    );
  }

  private nextVisible(exclude?: string): LineRequest | undefined {
    let retry: LineRequest | undefined;
    for (const [key, request] of this.visible) {
      if (key === exclude || !this.canLoad(key, request)) continue;
      const failure = this.failed.get(key);
      if (!failure) return request;
      if (failure.timer === undefined && failure.attempts <= RETRY_DELAYS_MS.length) {
        retry ??= request;
      }
    }
    return retry;
  }

  private next(exclude?: string): LineRequest | undefined {
    const visible = this.nextVisible(exclude);
    if (visible) return visible;
    for (const [key, request] of this.prefetch) {
      if (
        key !== exclude &&
        this.canLoad(key, request) &&
        !this.failed.has(key) &&
        this.capacity - this.used - this.reserved >= this.target(request)
      )
        return request;
    }
    return undefined;
  }

  private target({ bytes }: LineRequest): number {
    return Math.min(this.capacity, 5 * bytes + 16 * 1024);
  }

  private evict(path: string, entry: Resident<T>): void {
    this.resident.delete(path);
    this.used -= entry.bytes;
    this.dispose(entry.value);
    this.changed();
  }

  async loadNext(): Promise<LineRequest | undefined> {
    const request = this.startable();
    if (!request) return;
    const { path, bytes } = request;
    const key = geometryKey(request);
    const visible = this.visible.has(key);
    const target = visible && this.exclusive.has(key) ? this.capacity : this.target(request);
    if (visible && this.capacity - this.used - this.reserved < target) {
      for (const [key, entry] of this.resident) {
        if (this.visible.has(key)) continue;
        this.evict(key, entry);
        if (this.capacity - this.used - this.reserved >= target) break;
      }
    }
    const available = this.capacity - this.used - this.reserved;
    const next = !this.jobs.size && !this.loadsAlone(key) ? this.next(key) : undefined;
    const other = next && !this.loadsAlone(geometryKey(next)) ? this.target(next) : 0;
    const reservation = available >= target + other ? available - other : available;
    const shared = reservation < this.capacity - this.used;
    const controller = new AbortController();
    this.jobs.set(key, { controller, bytes: reservation });
    try {
      if (bytes >= reservation) throw new LineBudgetError(path);
      const entry = await this.load(request, reservation, controller.signal);
      if (controller.signal.aborted || entry.bytes > reservation) {
        this.dispose(entry.value);
        if (!controller.signal.aborted) throw new LineBudgetError(path);
        return;
      }
      this.exclusive.delete(key);
      this.resident.set(key, entry);
      this.failed.delete(key);
      this.reportVisibleError();
      this.used += entry.bytes;
    } catch (error) {
      if (controller.signal.aborted) return;
      const demanded = this.visible.has(key);
      if (error instanceof LineBudgetError) {
        // The estimate can leave room for offscreen geometry that this build actually needs.
        // Retry alone after reclaiming it before reducing visible detail.
        if (
          shared ||
          (demanded && [...this.resident.keys()].some((key) => !this.visible.has(key)))
        ) {
          this.exclusive.add(key);
          return;
        }
        this.exclusive.delete(key);
        this.limited.add(key);
        return demanded ? request : undefined;
      }
      if (error instanceof ReleaseError && error.code === 'invalid') {
        // The immutable file is invalid for every geometry window and future visit.
        this.invalid.set(path, error);
        this.failed.delete(key);
        this.reportVisibleError();
        return;
      }
      const failure: FailedChunk = { attempts: (this.failed.get(key)?.attempts ?? 0) + 1 };
      this.failed.set(key, failure);
      const delay = RETRY_DELAYS_MS[failure.attempts - 1];
      if (delay !== undefined) {
        failure.timer = setTimeout(() => {
          failure.timer = undefined;
          if (this.visible.has(key)) this.changed();
        }, delay);
      } else {
        failure.error = error;
        this.reportVisibleError();
      }
    } finally {
      this.jobs.delete(key);
      if (!this.destroyed) this.changed();
    }
    return undefined;
  }

  /** Release detail when returning to a whole-layer view. */
  retain(paths: ReadonlySet<string>): void {
    for (const [path, entry] of this.resident) {
      if (!paths.has(path)) this.evict(path, entry);
    }
  }

  destroy(): void {
    this.destroyed = true;
    for (const { controller } of this.jobs.values()) controller.abort();
    for (const { timer } of this.failed.values()) clearTimeout(timer);
    this.failed.clear();
    this.invalid.clear();
    this.visible.clear();
    this.reportVisibleError();
    for (const { value } of this.resident.values()) this.dispose(value);
    this.resident.clear();
    this.used = 0;
  }
}
