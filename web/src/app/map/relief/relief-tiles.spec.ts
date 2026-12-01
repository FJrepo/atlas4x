import { ReleaseError } from '../../core/release/release-error';
import { tileKeyOf, type ReliefMode, type ReliefTile } from './relief-index';
import { ReliefTileCache } from './relief-tiles';

interface Call {
  key: string;
  mode: ReliefMode;
  signal: AbortSignal;
  resolve: () => void;
  reject: (error: Error) => void;
}

/** A loader whose loads finish when the test says so. Textures are `key:mode` strings. */
function fakeLoader() {
  const calls: Call[] = [];
  const released: string[] = [];
  const loader = {
    load(tile: ReliefTile, mode: ReliefMode, signal: AbortSignal) {
      return new Promise<string>((resolve, reject) => {
        const key = tileKeyOf(tile);
        calls.push({ key, mode, signal, resolve: () => resolve(`${key}:${mode}`), reject });
        signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    },
    release(texture: string) {
      released.push(texture);
    },
  };
  return { loader, calls, released };
}

const tile = (tx: number, ty = 0, level = 0): ReliefTile => ({ level, tx, ty });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('relief tile cache', () => {
  it('loads wanted tiles a few at a time, nearest first, and reports changes', async () => {
    const { loader, calls } = fakeLoader();
    const changed = vi.fn();
    const cache = new ReliefTileCache(loader, 100, 1000, changed, 2);
    cache.want([tile(1), tile(2), tile(3)], 'dynamic');
    expect(calls.map(({ key }) => key)).toEqual(['0/1_0', '0/2_0']);
    expect(cache.status).toMatchObject({ loading: 2, resident: 0, textureBytes: 200 });
    calls[0].resolve();
    await settle();
    expect(cache.ready(tile(1))).toBe(true);
    expect(cache.get(tile(1))).toEqual({ texture: '0/1_0:dynamic', mode: 'dynamic' });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(calls.map(({ key }) => key)).toEqual(['0/1_0', '0/2_0', '0/3_0']);
    calls[1].resolve();
    calls[2].resolve();
    await settle();
    expect(cache.idle).toBe(true);
    expect(cache.status).toMatchObject({
      resident: 3,
      loading: 0,
      loaded: { dynamic: 3, shade: 0 },
    });
  });

  it('cancels loads for tiles that left the view', async () => {
    const { loader, calls, released } = fakeLoader();
    const cache = new ReliefTileCache(loader, 100, 1000, () => undefined);
    cache.want([tile(1), tile(2)], 'dynamic');
    cache.want([tile(2), tile(3)], 'dynamic');
    expect(calls[0].signal.aborted).toBe(true);
    expect(calls[1].signal.aborted).toBe(false);
    expect(calls.map(({ key }) => key)).toEqual(['0/1_0', '0/2_0', '0/3_0']);
    await settle();
    expect(cache.ready(tile(1))).toBe(false);
    expect(released).toEqual([]);
  });

  it('evicts unused tiles first and then stand-ins to reserve space during a transition', async () => {
    const { loader, calls, released } = fakeLoader();
    const cache = new ReliefTileCache(loader, 100, 300, () => undefined);
    cache.want([tile(1), tile(2), tile(3)], 'dynamic');
    calls.forEach((call) => call.resolve());
    await settle();
    cache.want([tile(2), tile(4)], 'dynamic', new Set(['0/3_0']));
    // 1 was wanted least recently and is not kept: it makes room for 4.
    expect(released).toEqual(['0/1_0:dynamic']);
    calls[3].resolve();
    await settle();
    expect(cache.status.resident).toBe(3);
    expect(cache.ready(tile(3))).toBe(true);
    // The full cache must give up two stand-ins before admitting two new loads.
    cache.want(
      [tile(4), tile(5, 0, 1), tile(6, 0, 1)],
      'dynamic',
      new Set(['0/2_0', '0/3_0', '0/4_0']),
    );
    expect(calls.slice(4).map(({ key }) => key)).toEqual(['1/5_0', '1/6_0']);
    expect(released).toEqual(['0/1_0:dynamic', '0/2_0:dynamic', '0/3_0:dynamic']);
    expect(cache.status).toMatchObject({ resident: 1, loading: 2, textureBytes: 300 });
    calls[4].resolve();
    calls[5].resolve();
    await settle();
    expect(cache.status).toMatchObject({ resident: 3, loading: 0, textureBytes: 300 });
    expect(cache.idle).toBe(true);
    cache.destroy();
  });

  it('falls back to the shade when a normal/AO pair fails, and gives up after a retry', async () => {
    vi.useFakeTimers();
    try {
      const { loader, calls } = fakeLoader();
      let now = 0;
      const cache = new ReliefTileCache(
        loader,
        100,
        1000,
        () => undefined,
        4,
        () => now,
      );
      cache.want([tile(1)], 'dynamic');
      calls[0].reject(new ReleaseError('fetch', 'HTTP 404', false));
      await vi.advanceTimersByTimeAsync(0);
      expect(calls[0].signal.aborted).toBe(true);
      expect(calls.map(({ key, mode }) => `${key}:${mode}`)).toEqual([
        '0/1_0:dynamic',
        '0/1_0:shade',
      ]);
      calls[1].reject(new TypeError('network'));
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toHaveLength(2);
      now = 2000;
      await vi.advanceTimersByTimeAsync(2000);
      expect(calls).toHaveLength(3);
      calls[2].reject(new TypeError('network'));
      await vi.advanceTimersByTimeAsync(5000);
      expect(calls).toHaveLength(3);
      expect(cache.status.failed).toBe(1);
      expect(cache.idle).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reloads resident tiles in the new mode and keeps the old texture until then', async () => {
    const { loader, calls, released } = fakeLoader();
    const cache = new ReliefTileCache(loader, 100, 1000, () => undefined);
    cache.want([tile(1)], 'shade');
    calls[0].resolve();
    await settle();
    cache.want([tile(1)], 'dynamic');
    expect(cache.get(tile(1))?.mode).toBe('shade');
    expect(cache.status.shadeFallbacks).toBe(1);
    expect(calls[1]).toMatchObject({ key: '0/1_0', mode: 'dynamic' });
    calls[1].resolve();
    await settle();
    expect(cache.get(tile(1))).toEqual({ texture: '0/1_0:dynamic', mode: 'dynamic' });
    expect(released).toEqual(['0/1_0:shade']);
  });

  it('reserves each mode replacement even when every resident is still wanted', async () => {
    const { loader, calls, released } = fakeLoader();
    const cache = new ReliefTileCache(loader, 100, 200, () => undefined);
    const wanted = [tile(1), tile(2)];
    cache.want(wanted, 'shade');
    calls.forEach((call) => call.resolve());
    await settle();
    cache.want(wanted, 'dynamic');
    expect(released).toEqual(['0/1_0:shade']);
    expect(cache.get(tile(2))?.mode).toBe('shade');
    expect(cache.status).toMatchObject({ resident: 1, loading: 1, textureBytes: 200 });
    calls[2].resolve();
    await settle();
    expect(released).toEqual(['0/1_0:shade', '0/2_0:shade']);
    expect(cache.get(tile(1))?.mode).toBe('dynamic');
    expect(cache.status).toMatchObject({ resident: 1, loading: 1, textureBytes: 200 });
    calls[3].resolve();
    await settle();
    expect(cache.status).toMatchObject({ resident: 2, loading: 0, textureBytes: 200 });
    expect(cache.idle).toBe(true);
  });
});
