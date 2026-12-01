import { GRID_ID, ROW_SPACING, WIDTH } from '../core/grid/grid';
import type { LineLayerId } from '../core/release/line-files';
import { readMapView } from '../core/release/map-view';
import { ReleaseError } from '../core/release/release-error';
import type { Manifest } from '../core/release/release';
import {
  lineLevel,
  LineBudgetError,
  LineChunkCache,
  selectChunkRequests,
  type LineRequest,
} from './line-chunk-cache';

const chunkPath = (key: string) => `view/lines/detail/rivers/${key}.json`;

it('selects signed offset rectangles with north-up bounds, stroke padding and indexed prefetch', () => {
  const places = 'view/places.json';
  const keys = ['-1_-1', '0_-1', '0_0'];
  const inventory = [places, ...keys.map(chunkPath)];
  const manifest = {
    grid: { id: GRID_ID, originX: 0, originY: 0, widthMeters: WIDTH },
    files: Object.fromEntries(inventory.map((path) => [path, 'sha256:inventory'])),
    sizes: Object.fromEntries(inventory.map((path) => [path, 128])),
    extensions: {
      mapView: {
        grid: GRID_ID,
        places,
        lines: {
          scheme: 'offset-rect-v1',
          chunkSize: 32,
          bounds: [-1, -1, 0, 0],
          levels: { regional: {}, detail: { rivers: keys } },
        },
      },
    },
  } as unknown as Manifest;
  const { chunks } = readMapView(manifest)!;
  expect(chunks.detail.get('rivers')?.[1]?.bounds).toEqual([
    -1250,
    -32.5 * ROW_SPACING,
    158750,
    -0.5 * ROW_SPACING,
  ]);
  const level = { id: 'detail', minPxPerHex: 64, layers: { rivers: 'lines/rivers.json' } };
  const spatial = { index: chunks, size: (path: string) => manifest.sizes![path] };
  const view = { left: -0.24, right: 1, top: 0.55, bottom: 1 };
  const active = new Map<LineLayerId, number>([['rivers', 0.072]]);
  const { visible, prefetch } = selectChunkRequests(spatial, level, active, view, 240);
  expect(visible.map(({ path }) => path)).toEqual([chunkPath('-1_-1'), chunkPath('0_-1')]);
  expect(prefetch.map(({ path }) => path)).toEqual([chunkPath('0_0')]);
  expect(selectChunkRequests(spatial, level, new Map(), view, 240).visible).toEqual([]);
  const overview = { id: 'overview', minPxPerHex: 0, layers: { rivers: places } };
  expect(selectChunkRequests(spatial, overview, active, view, 240).visible).toEqual([
    { path: places, bytes: 128, layer: 'rivers' },
  ]);
});

it('uses the established LOD entry thresholds and 10% zoom-out hysteresis', () => {
  const levels = [0, 24, 64].map((minPxPerHex) => ({ minPxPerHex, layers: {} }));
  expect(lineLevel(levels, 23.99)).toBe(0);
  expect(lineLevel(levels, 24)).toBe(1);
  expect(lineLevel(levels, 63.99, 1)).toBe(1);
  expect(lineLevel(levels, 64, 1)).toBe(2);
  expect(lineLevel(levels, 57.6, 2)).toBe(2);
  expect(lineLevel(levels, 57.59, 2)).toBe(1);
  expect(lineLevel(levels, 20, 2)).toBe(0);
});

const request = (path: string, bytes = 1024): LineRequest => ({ layer: 'rivers', path, bytes });
const capacity = 65_536;

it('reserves in-flight bytes, skips unaffordable prefetch and evicts offscreen data first', async () => {
  const disposed: string[] = [];
  const load = vi.fn(async ({ path }: LineRequest) => ({ value: path, bytes: 24_576 }));
  const cache = new LineChunkCache(
    capacity,
    load,
    (value) => disposed.push(value),
    vi.fn(),
    vi.fn(),
  );
  cache.setDemand([request('a'), request('b')], [request('c')]);
  const first = cache.loadNext();
  expect(cache.stats.reserved).toBeLessThan(capacity);
  await first;
  await cache.loadNext();
  expect(cache.stats).toMatchObject({ resident: 49_152, reserved: 0 });
  expect(cache.pending).toBe(false);
  expect(load).toHaveBeenCalledTimes(2);
  cache.setDemand([request('a'), request('c')], []);
  await cache.loadNext();
  expect(disposed).toEqual(['b']);
  expect(cache.get('a')).toBe('a');
  expect(cache.get('c')).toBe('c');
});

it('runs two visible jobs inside the cap and retries a short reservation before using fallback', async () => {
  let finish!: () => void;
  const ready = new Promise<void>((resolve) => (finish = resolve));
  const load = vi.fn(async ({ path }: LineRequest, budget: number) => {
    await ready;
    if (path === 'b' && budget < 28_000) throw new LineBudgetError(path);
    return { value: path, bytes: 28_000 };
  });
  const cache = new LineChunkCache(capacity, load, vi.fn(), vi.fn(), vi.fn());
  cache.setDemand([request('a'), request('b'), request('c')], []);
  const first = cache.loadNext();
  const second = cache.loadNext();
  expect(load.mock.calls.map(([{ path }]) => path)).toEqual(['a', 'b']);
  expect(cache.stats).toMatchObject({ resident: 0, reserved: capacity });
  expect(cache.canStart).toBe(false);
  finish();
  await expect(Promise.all([first, second])).resolves.toEqual([undefined, undefined]);
  expect(cache.get('a')).toBe('a');
  expect(cache.get('b')).toBeUndefined();
  await cache.loadNext();
  expect(cache.get('b')).toBe('b');
  expect(cache.stats).toMatchObject({ resident: 56_000, reserved: 0 });
});

it('reclaims offscreen geometry and retries before reducing visible detail', async () => {
  const load = vi.fn(async ({ path }: LineRequest, budget: number) => {
    const bytes = path === 'offscreen' ? 40_000 : 30_000;
    if (budget < bytes) throw new LineBudgetError(path);
    return { value: path, bytes };
  });
  const dispose = vi.fn();
  const cache = new LineChunkCache(capacity, load, dispose, vi.fn(), vi.fn());
  cache.setDemand([request('offscreen')], []);
  await cache.loadNext();
  cache.setDemand([request('visible')], []);
  expect(await cache.loadNext()).toBeUndefined();
  expect(cache.pending).toBe(true);
  expect(await cache.loadNext()).toBeUndefined();
  expect(dispose).toHaveBeenCalledExactlyOnceWith('offscreen');
  expect(cache.get('visible')).toBe('visible');
  expect(cache.pending).toBe(false);
  cache.destroy();
});

it('cancels stale work and disposes a late result before embarking on a new chunk', async () => {
  let deliver!: (entry: { value: string; bytes: number }) => void;
  const late = new Promise<{ value: string; bytes: number }>((resolve) => {
    deliver = resolve;
  });
  const disposed = vi.fn();
  const load = vi.fn(({ path }: LineRequest, _budget: number, _signal: AbortSignal) =>
    path === 'a' ? late : Promise.resolve({ value: path, bytes: 2000 }),
  );
  const cache = new LineChunkCache(capacity, load, disposed, vi.fn(), vi.fn());
  cache.setDemand([request('a')], []);
  const first = cache.loadNext();
  cache.setDemand([request('b')], []);
  expect(load.mock.calls[0][2].aborted).toBe(true);
  await cache.loadNext();
  expect(load).toHaveBeenCalledTimes(1);
  deliver({ value: 'a', bytes: 2000 });
  await first;
  expect(disposed).toHaveBeenCalledWith('a');
  await cache.loadNext();
  expect(cache.get('a')).toBeUndefined();
  expect(cache.get('b')).toBe('b');
});

it('returns the over-budget request for fallback and lets ready siblings draw', async () => {
  const disposed = vi.fn();
  const report = vi.fn();
  const cache = new LineChunkCache(
    capacity,
    async () => ({ value: 'large', bytes: capacity + 1 }),
    disposed,
    vi.fn(),
    report,
  );
  cache.setDemand([request('large')], []);
  expect(await cache.loadNext()).toEqual(request('large'));
  expect(cache.stats).toMatchObject({ resident: 0, reserved: 0 });
  expect(cache.pending).toBe(false);
  expect(cache.settled(request('large'))).toBe(true);
  expect(report).not.toHaveBeenCalled();
  expect(disposed).toHaveBeenCalledWith('large');
});

describe('chunk retries', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('settles the failed chunk for swaps, loads its sibling and wakes for a retry', async () => {
    const load = vi.fn(async ({ path }: LineRequest) => ({ value: path, bytes: 1024 }));
    load.mockRejectedValueOnce(new Error('HTTP 503'));
    const changed = vi.fn();
    const report = vi.fn();
    const cache = new LineChunkCache(capacity, load, vi.fn(), changed, report);
    cache.setDemand([request('a'), request('b')], []);

    await cache.loadNext();
    expect(cache.settled(request('a'))).toBe(true);
    expect(cache.get('a')).toBeUndefined();
    await cache.loadNext();
    expect(cache.get('b')).toBe('b');
    expect(cache.pending).toBe(false);
    expect(cache.retrying).toBe(true);

    changed.mockClear();
    await vi.advanceTimersByTimeAsync(249);
    await cache.loadNext();
    expect(load).toHaveBeenCalledTimes(2);
    expect(changed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(changed).toHaveBeenCalledOnce();
    expect(cache.pending).toBe(true);
    await cache.loadNext();
    expect(cache.get('a')).toBe('a');
    expect(cache.pending).toBe(false);
    expect(cache.retrying).toBe(false);
    expect(report).not.toHaveBeenCalled();
    cache.destroy();
  });

  it('gives a fetch retry the available geometry budget without sharing it with another job', async () => {
    let finishSibling!: () => void;
    const siblingReady = new Promise<void>((resolve) => (finishSibling = resolve));
    let finishRetry!: () => void;
    const retryReady = new Promise<void>((resolve) => (finishRetry = resolve));
    const load = vi.fn(async ({ path }: LineRequest, budget: number) => {
      if (path === 'a') {
        await retryReady;
        if (budget < 30_000) throw new LineBudgetError(path);
      }
      if (path === 'b') await siblingReady;
      return { value: path, bytes: 1024 };
    });
    load.mockRejectedValueOnce(new Error('HTTP 503'));
    const cache = new LineChunkCache(capacity, load, vi.fn(), vi.fn(), vi.fn());
    cache.setDemand([request('a'), request('b')], [request('c', 7000)]);

    await cache.loadNext();
    const sibling = cache.loadNext();
    await vi.advanceTimersByTimeAsync(250);
    expect(cache.canStart).toBe(false);
    finishSibling();
    await sibling;

    const retry = cache.loadNext();
    expect(cache.stats.reserved).toBe(capacity - 1024);
    expect(cache.canStart).toBe(false);
    finishRetry();
    await retry;
    expect(cache.get('a')).toBe('a');
    expect(load.mock.calls.map(([{ path }]) => path)).toEqual(['a', 'b', 'a']);
    await cache.loadNext();
    expect(cache.get('c')).toBe('c');
    cache.destroy();
  });

  it('settles an invalid file without retrying across visits or geometry windows', async () => {
    const invalid = request(chunkPath('0_0'));
    const error = new ReleaseError('invalid', invalid.path);
    const load = vi.fn(async ({ path }: LineRequest) => ({ value: path, bytes: 1024 }));
    load.mockRejectedValueOnce(error);
    const report = vi.fn();
    const cache = new LineChunkCache(capacity, load, vi.fn(), vi.fn(), report);
    cache.setDemand([invalid, request('b')], []);

    await cache.loadNext();
    expect(cache.settled(invalid)).toBe(true);
    expect(cache.retrying).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    await cache.loadNext();
    expect(cache.get('b')).toBe('b');

    const windowed = { ...invalid, window: [0, 0, 10, 10] as const };
    cache.setDemand([], []);
    cache.setDemand([], [windowed]);
    await cache.loadNext();
    cache.setDemand([windowed], []);
    await cache.loadNext();
    expect(cache.settled(windowed)).toBe(true);
    expect(cache.pending).toBe(false);
    expect(load).toHaveBeenCalledTimes(2);
    expect(report.mock.calls).toEqual([[error], [error, true], [error]]);
    cache.destroy();
  });

  it('keeps the next visible error when a failed file leaves the view', async () => {
    const first = new ReleaseError('invalid', 'first');
    const second = new ReleaseError('invalid', 'second');
    const report = vi.fn();
    const cache = new LineChunkCache(
      capacity,
      async ({ path }) => {
        throw path === 'first' ? first : second;
      },
      vi.fn(),
      vi.fn(),
      report,
    );
    cache.setDemand([request('first'), request('second')], []);
    await cache.loadNext();
    await cache.loadNext();
    expect(report.mock.calls).toEqual([[first]]);
    cache.setDemand([request('second')], []);
    expect(report.mock.calls).toEqual([[first], [first, true], [second]]);
    cache.setDemand([], []);
    expect(report.mock.calls.at(-1)).toEqual([second, true]);
    cache.destroy();
  });

  it('caps retries and resets the failure after the chunk leaves demand', async () => {
    const error = new Error('HTTP 503');
    const load = vi.fn(async (): Promise<{ value: string; bytes: number }> => {
      throw error;
    });
    const report = vi.fn();
    const cache = new LineChunkCache(capacity, load, vi.fn(), vi.fn(), report);
    cache.setDemand([request('a')], []);
    await cache.loadNext();
    for (const [index, delay] of [250, 500, 1000].entries()) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      await cache.loadNext();
      expect(load).toHaveBeenCalledTimes(index + 1);
      await vi.advanceTimersByTimeAsync(1);
      await cache.loadNext();
      expect(load).toHaveBeenCalledTimes(index + 2);
    }
    await vi.advanceTimersByTimeAsync(10_000);
    expect(cache.pending).toBe(false);
    expect(cache.retrying).toBe(false);
    expect(report).toHaveBeenCalledExactlyOnceWith(error);

    cache.setDemand([], [request('a')]);
    expect(report.mock.calls).toEqual([[error], [error, true]]);
    load.mockResolvedValueOnce({ value: 'a', bytes: 1024 });
    cache.setDemand([request('a')], []);
    await cache.loadNext();
    expect(load).toHaveBeenCalledTimes(5);
    expect(cache.get('a')).toBe('a');
    expect(report.mock.calls).toEqual([[error], [error, true]]);
    cache.setDemand([request('b')], []);
    await cache.loadNext();
    expect(cache.retrying).toBe(true);
    cache.setDemand([], []);
    expect(cache.retrying).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    cache.destroy();
  });
});
