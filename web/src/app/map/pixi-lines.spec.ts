import type { Bbox } from '../core/grid/grid';
import type { LineFiles, LineLayerId } from '../core/release/line-files';
import { LINE_PAINT, PixiLines, riverWidthScale } from './pixi-lines';
import { ROUTE_LINE_PAINT, routeLineOpacity } from './route-style';

it('keeps close-up rail subordinate to major roads while retaining its regional visibility', () => {
  expect(ROUTE_LINE_PAINT.rail.width).toBeLessThan(ROUTE_LINE_PAINT['roads-major'].width);
  expect(routeLineOpacity('rail', 65)).toBe(routeLineOpacity('roads-major', 65));
  expect(routeLineOpacity('rail', 240)).toBeLessThan(routeLineOpacity('roads-major', 240));
});

it('retains regional river widths and caps the broadest river at 5.4px', () => {
  const width = (zoom: number) => LINE_PAINT.rivers.width * zoom * riverWidthScale(zoom);
  expect(riverWidthScale(32)).toBe(1);
  expect(width(170)).toBeGreaterThan(width(90));
  expect(width(240)).toBeCloseTo(5.4);
  expect(width(500)).toBeCloseTo(5.4);
});

it('retries legacy line geometry with a fresh worker and fresh bytes after a crash', async () => {
  vi.useFakeTimers();
  const terminate = vi.fn();
  let workers = 0;
  vi.stubGlobal(
    'Worker',
    class {
      readonly id = ++workers;
      onerror?: () => void;
      onmessage?: (event: { data: { meshes: [] } }) => void;
      postMessage(message: { path?: string }): void {
        if (!message.path) return;
        queueMicrotask(() => {
          if (this.id === 1) this.onerror?.();
          else this.onmessage?.({ data: { meshes: [] } });
        });
      }
      terminate = terminate;
    },
  );
  const report = vi.fn();
  const lines = new PixiLines(vi.fn(), report);
  const layers = { 'borders-municipality': 'lines/borders-municipality.json' };
  const bytes = vi.fn(async () => new ArrayBuffer(16));
  try {
    lines.setFiles({
      canonical: layers,
      available: new Set(['borders-municipality']),
      levels: async () => [{ minPxPerHex: 0, layers }],
      bytes,
    });
    lines.move(65, 10, { left: -20, right: 20, top: -20, bottom: 20 });
    lines.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(lines.idle).toBe(true);
    expect(workers).toBe(2);
    expect(terminate).toHaveBeenCalledOnce();
    expect(bytes.mock.calls).toEqual([
      ['borders-municipality', layers['borders-municipality']],
      ['borders-municipality', layers['borders-municipality']],
    ]);
    expect(report).not.toHaveBeenCalled();
  } finally {
    lines.destroy();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it('keeps budget fallback through brief window changes and retries detail after zoom settles', async () => {
  vi.useFakeTimers();
  const path = (level: string) => `view/lines/${level}/borders-municipality/0_0.json`;
  const bounds: Bbox = [-200_000, -200_000, 200_000, 200_000];
  const index = (
    level: string,
    bytes: number,
  ): NonNullable<LineFiles['spatial']>['index']['detail'] =>
    new Map([['borders-municipality', [{ path: path(level), bounds, bytes }]]]);
  const tessellate = vi.fn(({ path: file, window }: { path?: string; window?: Bbox }) => {
    const overBudget = file === path('detail') && (!window || window[2] - window[0] > 240_000);
    return overBudget ? { overBudget } : { meshes: [] };
  });
  vi.stubGlobal(
    'Worker',
    class {
      onmessage?: (event: { data: ReturnType<typeof tessellate> }) => void;
      postMessage(message: { path?: string; window?: Bbox }): void {
        if (message.path) queueMicrotask(() => this.onmessage?.({ data: tessellate(message) }));
      }
      terminate(): void {}
    },
  );
  const lines = new PixiLines(vi.fn(), vi.fn());
  const layer = { 'borders-municipality': 'lines/borders-municipality.json' };
  const move = (zoom: number) =>
    lines.move(zoom, 10, {
      left: -1920 / zoom,
      right: 1920 / zoom,
      top: -1080 / zoom,
      bottom: 1080 / zoom,
    });
  try {
    lines.setFiles({
      canonical: layer,
      available: new Set(['borders-municipality']),
      levels: async () => [
        { id: 'regional', minPxPerHex: 24, layers: layer },
        { id: 'detail', minPxPerHex: 64, layers: layer },
      ],
      spatial: {
        index: { regional: index('regional', 1024), detail: index('detail', 6 * 1024 * 1024) },
        size: () => 1024,
      },
      bytes: async () => new ArrayBuffer(0),
    });
    move(65);
    lines.start();
    await vi.advanceTimersByTimeAsync(500);
    expect(lines.chunkStatus).toMatchObject({ visible: [path('regional')], missing: [] });
    expect(lines.idle).toBe(true);
    expect(tessellate).toHaveBeenCalledTimes(2);

    for (let i = 0; i < 3; i++) {
      move(128);
      await vi.advanceTimersByTimeAsync(100);
      move(65);
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(lines.chunkStatus?.visible).toEqual([path('regional')]);
    expect(tessellate).toHaveBeenCalledTimes(2);

    move(128);
    expect(lines.idle).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(lines.chunkStatus).toMatchObject({ visible: [path('detail')], missing: [] });
    expect(tessellate).toHaveBeenCalledTimes(3);
    expect(lines.idle).toBe(true);
  } finally {
    lines.destroy();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it('swaps the visible river chunks together when one half is delayed', async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    'Worker',
    class {
      onmessage?: (event: { data: { meshes: [] } }) => void;
      postMessage(message: { path?: string }): void {
        if (message.path) queueMicrotask(() => this.onmessage?.({ data: { meshes: [] } }));
      }
      terminate(): void {}
    },
  );
  const lines = new PixiLines(vi.fn(), vi.fn());
  const layer = { rivers: 'lines/rivers.json' };
  const first = { path: 'first', bounds: [-5000, -5000, 0, 5000] as Bbox, bytes: 1024 };
  const second = { path: 'second', bounds: [0, -5000, 5000, 5000] as Bbox, bytes: 1024 };
  let releaseSecond!: (bytes: ArrayBuffer) => void;
  const delayed = new Promise<ArrayBuffer>((resolve) => {
    releaseSecond = resolve;
  });
  try {
    lines.setFiles({
      canonical: layer,
      available: new Set(['rivers']),
      levels: async () => [{ id: 'detail', minPxPerHex: 64, layers: layer }],
      spatial: {
        index: { regional: new Map(), detail: new Map([['rivers', [first, second]]]) },
        size: () => 1024,
      },
      bytes: async (_layer, path) => (path === second.path ? delayed : new ArrayBuffer(0)),
    });
    lines.move(175, 10, { left: -1, right: 1, top: -1, bottom: 1 });
    lines.start();
    await vi.advanceTimersByTimeAsync(500);
    expect(lines.chunkStatus).toMatchObject({
      visible: ['first', 'second'],
      missing: ['first', 'second'],
    });

    releaseSecond(new ArrayBuffer(0));
    await vi.advanceTimersByTimeAsync(500);
    expect(lines.chunkStatus).toMatchObject({ visible: ['first', 'second'], missing: [] });
  } finally {
    lines.destroy();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it('omits municipal borders, rail and primary roads in order and restores them for a new view', async () => {
  vi.useFakeTimers();
  const layers = {
    'borders-municipality': 'municipal',
    rivers: 'rivers',
    'roads-major': 'roads',
    rail: 'rail',
    'borders-country': 'country',
  };
  const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
  const tessellate = vi.fn(({ path, highwaysOnly }: { path?: string; highwaysOnly?: boolean }) =>
    path === 'municipal-dense' || (path === 'roads-dense' && !highwaysOnly)
      ? { overBudget: true }
      : { meshes: [] },
  );
  vi.stubGlobal(
    'Worker',
    class {
      onmessage?: (event: { data: ReturnType<typeof tessellate> }) => void;
      postMessage(message: { path?: string; highwaysOnly?: boolean }): void {
        if (message.path) queueMicrotask(() => this.onmessage?.({ data: tessellate(message) }));
      }
      terminate(): void {}
    },
  );
  const report = vi.fn();
  const lines = new PixiLines(vi.fn(), report);
  const layerIds = Object.keys(layers) as LineLayerId[];
  const regional = new Map(
    layerIds.map((layer) => [
      layer,
      [
        { path: `${layers[layer]}-dense`, bounds: [-5000, -5000, 5000, 5000] as Bbox, bytes: 1024 },
        {
          path: `${layers[layer]}-light`,
          bounds: [45_000, -5000, 55_000, 5000] as Bbox,
          bytes: 1024,
        },
      ],
    ]),
  );
  try {
    lines.setFiles({
      canonical: layers,
      available: new Set(layerIds),
      levels: async () => [{ id: 'regional', minPxPerHex: 24, layers }],
      spatial: { index: { regional, detail: new Map() }, size: () => 1024 },
      bytes: async () => new ArrayBuffer(0),
    });
    lines.move(50, 10, { left: -0.5, right: 0.5, top: -0.5, bottom: 0.5 });
    lines.start();
    await vi.advanceTimersByTimeAsync(500);

    expect(debug.mock.calls.map(([message]) => message)).toEqual([
      'Atlas4X line working set: omit borders-municipality (municipal-dense)',
      'Atlas4X line working set: omit rail (roads-dense)',
      'Atlas4X line working set: omit primary roads (roads-dense)',
    ]);
    expect(tessellate).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'roads-dense', highwaysOnly: true }),
    );
    expect(lines.chunkStatus).toMatchObject({
      visible: ['rivers-dense', 'roads-dense', 'country-dense'],
      missing: [],
    });
    expect(lines.idle).toBe(true);
    expect(report).not.toHaveBeenCalled();

    lines.move(50, 10, { left: 9.5, right: 10.5, top: -0.5, bottom: 0.5 });
    await vi.advanceTimersByTimeAsync(500);
    expect(lines.chunkStatus).toMatchObject({
      visible: ['municipal-light', 'rivers-light', 'roads-light', 'rail-light', 'country-light'],
      missing: [],
    });
    expect(tessellate).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'roads-light', highwaysOnly: undefined }),
    );
  } finally {
    lines.destroy();
    debug.mockRestore();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
