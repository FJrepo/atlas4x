import { ReleaseError } from '../../core/release/release-error';
import { isTransientFetch } from '../../core/release/retry-fetch';
import { tileKeyOf, type ReliefMode, type ReliefTile } from './relief-index';

/** Fetches, decodes and uploads one tile; `release` frees what `load` returned. */
export interface ReliefLoader<T> {
  load(tile: ReliefTile, mode: ReliefMode, signal: AbortSignal): Promise<T>;
  release(texture: T): void;
}

interface Resident<T> {
  tile: ReliefTile;
  texture: T;
  mode: ReliefMode;
  used: number;
}

interface Job {
  tile: ReliefTile;
  mode: ReliefMode;
  controller: AbortController;
}

interface Failure {
  attempts: number;
  definitive: boolean;
  retryAt: number;
}

export interface ReliefCacheStatus {
  resident: number;
  loading: number;
  failed: number;
  /** GPU bytes of resident tiles plus reservations for tiles being loaded. */
  textureBytes: number;
  /** Tiles drawn with the static shade because their normal/AO pair did not load. */
  shadeFallbacks: number;
  /** Completed tile loads per mode since the layer was created. */
  loaded: { dynamic: number; shade: number };
}

const MAX_ATTEMPTS = 2;
const RETRY_DELAY_MS = 1500;

/**
 * Resident relief textures under a byte budget. `want` replaces the wanted set: jobs for tiles that are
 * no longer wanted are aborted, missing tiles load (in the given order, a few at a time) and textures
 * are evicted to make room, least recently wanted first. Stand-ins have priority over other unused
 * tiles but yield their space when the view needs it.
 * Transient reads are retried once while the tile is wanted. A failed normal/AO pair falls back to static shade.
 */
export class ReliefTileCache<T> {
  private readonly resident = new Map<string, Resident<T>>();
  private readonly jobs = new Map<string, Job>();
  private readonly failures = new Map<string, Map<ReliefMode, Failure>>();
  private wanted: ReliefTile[] = [];
  private wantedKeys = new Set<string>();
  private kept: ReadonlySet<string> = new Set<string>();
  private mode: ReliefMode = 'dynamic';
  private clock = 0;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private destroyed = false;
  private readonly loaded = { dynamic: 0, shade: 0 };

  constructor(
    private readonly loader: ReliefLoader<T>,
    private readonly tileBytes: number,
    private readonly budgetBytes: number,
    private readonly onChange: () => void,
    private readonly concurrency = 4,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /** The texture and the mode it was loaded in, when the tile is resident. */
  get(tile: ReliefTile): { texture: T; mode: ReliefMode } | undefined {
    const entry = this.resident.get(tileKeyOf(tile));
    return entry && { texture: entry.texture, mode: entry.mode };
  }

  readonly ready = (tile: ReliefTile): boolean => this.resident.has(tileKeyOf(tile));

  get idle(): boolean {
    return this.jobs.size === 0 && this.wanted.every((tile) => this.settled(tile));
  }

  get status(): ReliefCacheStatus {
    let shadeFallbacks = 0;
    for (const [key, entry] of this.resident) {
      if (entry.mode === 'shade' && this.mode === 'dynamic' && this.wantedKeys.has(key))
        shadeFallbacks++;
    }
    return {
      resident: this.resident.size,
      loading: this.jobs.size,
      failed: this.wanted.filter(
        (tile) => this.failure(tileKeyOf(tile), this.modeFor(tile))?.attempts === MAX_ATTEMPTS,
      ).length,
      textureBytes: (this.resident.size + this.jobs.size) * this.tileBytes,
      shadeFallbacks,
      loaded: { ...this.loaded },
    };
  }

  /**
   * Sets the tiles to show (most important first) and the preferred mode. `keep` protects resident
   * tiles that are drawn as stand-ins while the wanted ones load.
   */
  want(
    tiles: readonly ReliefTile[],
    mode: ReliefMode,
    keep: ReadonlySet<string> = new Set(),
  ): void {
    if (this.destroyed) return;
    this.wanted = [...tiles];
    this.wantedKeys = new Set(tiles.map(tileKeyOf));
    this.kept = keep;
    this.mode = mode;
    for (const [key, failures] of this.failures) {
      if (this.wantedKeys.has(key)) continue;
      for (const [mode, failure] of failures) if (!failure.definitive) failures.delete(mode);
      if (!failures.size) this.failures.delete(key);
    }
    const stamp = ++this.clock;
    for (const key of this.wantedKeys) {
      const entry = this.resident.get(key);
      if (entry) entry.used = stamp;
    }
    for (const key of keep) {
      const entry = this.resident.get(key);
      if (entry) entry.used = stamp;
    }
    for (const [key, job] of this.jobs) {
      if (!this.wantedKeys.has(key) || job.mode !== this.modeFor(job.tile)) {
        job.controller.abort();
        this.jobs.delete(key);
      }
    }
    this.pump();
  }

  /** The mode a tile should be loaded in: the preferred one unless its normal/AO pair failed. */
  private modeFor(tile: ReliefTile): ReliefMode {
    if (this.mode === 'shade') return 'shade';
    const failure = this.failure(tileKeyOf(tile), 'dynamic');
    return failure?.attempts === MAX_ATTEMPTS ? 'shade' : 'dynamic';
  }

  private failure(key: string, mode: ReliefMode): Failure | undefined {
    return this.failures.get(key)?.get(mode);
  }

  private settled(tile: ReliefTile): boolean {
    const key = tileKeyOf(tile);
    const mode = this.modeFor(tile);
    if (this.resident.get(key)?.mode === mode) return true;
    return (this.failure(key, mode)?.attempts ?? 0) >= MAX_ATTEMPTS;
  }

  private pump(): void {
    const now = this.now();
    let nextRetry = Infinity;
    for (const tile of this.wanted) {
      if (this.jobs.size >= this.concurrency) break;
      const key = tileKeyOf(tile);
      if (this.jobs.has(key)) continue;
      const mode = this.modeFor(tile);
      if (this.resident.get(key)?.mode === mode) continue;
      const failure = this.failure(key, mode);
      if (failure && failure.attempts >= MAX_ATTEMPTS) continue;
      if (failure && failure.retryAt > now) {
        nextRetry = Math.min(nextRetry, failure.retryAt);
        continue;
      }
      if (!this.makeRoom(key)) break;
      this.start(tile, mode);
    }
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    if (Number.isFinite(nextRetry)) {
      this.retryTimer = setTimeout(() => this.pump(), Math.max(0, nextRetry - now));
    }
  }

  /** Reserves room for the incoming texture, including when it replaces an older mode. */
  private makeRoom(incoming: string): boolean {
    if ((this.resident.size + this.jobs.size + 1) * this.tileBytes <= this.budgetBytes) return true;
    const candidate = [...this.resident.entries()]
      .filter(([key]) => !this.wantedKeys.has(key))
      .sort(
        ([a, left], [b, right]) =>
          Number(this.kept.has(a)) - Number(this.kept.has(b)) || left.used - right.used,
      )[0];
    // If all residents are wanted, replace a stale mode one at a time when the cache is full.
    const key = candidate?.[0] ?? (this.jobs.size === 0 ? incoming : undefined);
    const entry = key === undefined ? undefined : this.resident.get(key);
    if (key === undefined || !entry) return false;
    this.resident.delete(key);
    this.loader.release(entry.texture);
    return true;
  }

  private start(tile: ReliefTile, mode: ReliefMode): void {
    const key = tileKeyOf(tile);
    const controller = new AbortController();
    const job: Job = { tile, mode, controller };
    this.jobs.set(key, job);
    this.loader.load(tile, mode, controller.signal).then(
      (texture) => {
        if (this.destroyed || this.jobs.get(key) !== job || controller.signal.aborted) {
          this.loader.release(texture);
          return;
        }
        this.jobs.delete(key);
        const previous = this.resident.get(key);
        if (previous) this.loader.release(previous.texture);
        this.resident.set(key, { tile, texture, mode, used: this.clock });
        const failures = this.failures.get(key);
        failures?.delete(mode);
        if (!failures?.size) this.failures.delete(key);
        this.loaded[mode]++;
        this.pump();
        this.onChange();
      },
      (error: unknown) => {
        if (this.destroyed || this.jobs.get(key) !== job) return;
        this.jobs.delete(key);
        if (controller.signal.aborted) {
          this.pump();
          return;
        }
        // A dynamic tile has two parallel reads. Stop its outstanding sibling before retrying.
        controller.abort();
        const definitive =
          !isTransientFetch(error) &&
          (error instanceof ReleaseError || error instanceof DOMException);
        const failures = this.failures.get(key) ?? new Map<ReliefMode, Failure>();
        const attempts = definitive ? MAX_ATTEMPTS : (failures.get(mode)?.attempts ?? 0) + 1;
        failures.set(mode, { attempts, definitive, retryAt: this.now() + RETRY_DELAY_MS });
        this.failures.set(key, failures);
        this.pump();
        this.onChange();
      },
    );
  }

  destroy(): void {
    this.destroyed = true;
    clearTimeout(this.retryTimer);
    for (const job of this.jobs.values()) job.controller.abort();
    this.jobs.clear();
    for (const entry of this.resident.values()) this.loader.release(entry.texture);
    this.resident.clear();
  }
}
