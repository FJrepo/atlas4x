import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { DIRECTIONS, canonicalEdge, neighbour, tileKey } from '../core/grid/grid';
import type { MetricData, Release } from '../core/release/release';
import { publicMode } from '../public-mode';
import type { ClosureImpact } from './closure-impact';
import type { Closure } from './movement-graph';
import { closureKey } from './strategy-lenses';
import type { Edition, StrategyJob, StrategyRequest, StrategyResponse } from './worker-messages';

type ResponseFor<Job extends StrategyJob> = Extract<StrategyResponse, { type: Job['type'] }>;
type ChokeResult = ResponseFor<{ type: 'chokepoints'; includeFog: boolean }>;
type ReachResult = ResponseFor<{ type: 'reach'; origin: number }>;
type StrategyLensData = MetricData & {
  includeFog?: boolean;
  origin?: number;
  valleyNote?: ReachResult['valleyNote'];
  choke?: ChokeResult;
};

class StrategyWorker {
  private readonly worker = new Worker(new URL('./strategy.worker', import.meta.url), {
    type: 'module',
  });
  private sequence = 0;
  private readonly pending = new Map<
    number,
    {
      resolve: (result: StrategyResponse) => void;
      reject: (error: Error) => void;
    }
  >();
  closed = false;

  constructor(release: Release) {
    const { manifest, tiles } = release;
    const edition: Edition = {
      // The worker receives the policy from the application's replaced configuration.
      strictHashes: publicMode,
      releaseId: manifest.releaseId,
      files: manifest.files,
      countries: manifest.countries,
      q: tiles.q,
      r: tiles.r,
      country: tiles.country,
      placesPath: manifest.extensions?.mapView?.places,
    };
    this.worker.addEventListener('message', ({ data }: MessageEvent<StrategyResponse>) => {
      const request = this.pending.get(data.id);
      this.pending.delete(data.id);
      if (data.type === 'error') request?.reject(new Error('Strategy computation failed'));
      else request?.resolve(data);
    });
    this.worker.addEventListener('error', () => this.destroy());
    this.worker.postMessage({ type: 'edition', edition } satisfies StrategyRequest);
  }

  async request<Job extends StrategyJob>(job: Job): Promise<ResponseFor<Job>> {
    if (this.closed) throw new Error('Strategy worker unavailable');
    const id = ++this.sequence;
    const result = await new Promise<StrategyResponse>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.worker.postMessage({ ...job, id } satisfies StrategyRequest);
      } catch (error) {
        this.pending.delete(id);
        reject(error);
      }
    });
    return result as ResponseFor<Job>;
  }

  destroy(): void {
    this.closed = true;
    this.worker.terminate();
    for (const { reject } of this.pending.values()) reject(new Error('Strategy worker stopped'));
    this.pending.clear();
  }
}

@Injectable()
export class StrategyClient {
  readonly view = signal<StrategyLensData | null>(null);
  readonly closure = signal<Closure | null>(null);
  readonly impact = signal<ClosureImpact | null>(null);
  readonly closing = signal(false);
  readonly closureError = signal(false);
  private readonly destroyRef = inject(DestroyRef);
  private worker?: StrategyWorker;
  private release?: Release;
  private readonly chokeCache = new Map<boolean, Promise<ChokeResult>>();

  constructor() {
    this.destroyRef.onDestroy(() => this.worker?.destroy());
  }

  private forRelease(release: Release): StrategyWorker {
    if (!this.worker || this.worker.closed || release !== this.release) {
      this.worker?.destroy();
      this.chokeCache.clear();
      this.worker = new StrategyWorker(release);
      this.release = release;
    }
    return this.worker;
  }

  async reach(release: Release, metric: string, origin: number): Promise<StrategyLensData> {
    const { bands, valleyNote } = await this.forRelease(release).request({ type: 'reach', origin });
    return { metric, values: Array.from(bands), origin, valleyNote };
  }

  async chokepoints(
    release: Release,
    metric: string,
    includeFog: boolean,
  ): Promise<StrategyLensData> {
    const worker = this.forRelease(release);
    let pending = this.chokeCache.get(includeFog);
    if (!pending) {
      pending = worker.request({ type: 'chokepoints', includeFog }).catch((error: unknown) => {
        if (this.chokeCache.get(includeFog) === pending) this.chokeCache.delete(includeFog);
        throw error;
      });
      this.chokeCache.set(includeFog, pending);
    }
    const choke = await pending;
    return { metric, values: Array.from(choke.scores.tiles), includeFog, choke };
  }

  options(release: Release, tile: number) {
    const choke = this.view()?.choke;
    if (!choke) return [];
    const { q, r, byKey } = release.tiles;
    const options = DIRECTIONS.flatMap((direction) => {
      const canonical = canonicalEdge(q[tile], r[tile], direction);
      const anchor = byKey.get(tileKey(canonical.q, canonical.r));
      const next = neighbour(q[tile], r[tile], direction);
      const other = byKey.get(tileKey(next.q, next.r));
      if (anchor === undefined || other === undefined) return [];
      const id = anchor * 3 + DIRECTIONS.indexOf(canonical.dir);
      const kind = choke.corridors[id];
      if (!kind) return [];
      const closure = { tile: anchor, dir: canonical.dir };
      return [
        { closure, key: closureKey(release, closure), other, kind, share: choke.scores.edges[id] },
      ];
    });
    return options.sort((a, b) => b.share - a.share);
  }

  async setClosure(release: Release, closure: Closure | null): Promise<void> {
    this.closure.set(closure);
    this.impact.set(null);
    this.closing.set(!!closure);
    this.closureError.set(false);
    if (!closure) return;
    try {
      const { impact } = await this.forRelease(release).request({ type: 'closure', closure });
      if (this.destroyRef.destroyed || this.closure() !== closure) return;
      this.impact.set(impact);
      if (!impact) this.closure.set(null);
    } catch {
      if (!this.destroyRef.destroyed && this.closure() === closure) {
        this.closure.set(null);
        this.closureError.set(true);
      }
    } finally {
      if (!this.destroyRef.destroyed && (this.closure() === closure || !this.closure())) {
        this.closing.set(false);
      }
    }
  }
}
