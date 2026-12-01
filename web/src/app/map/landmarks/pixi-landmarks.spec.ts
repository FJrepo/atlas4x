import type { WonderFeature } from '../../core/release/wonder-features';
import { atlasUrl, PixiLandmarks } from './pixi-landmarks';

const wonders: WonderFeature[] = [
  {
    id: 'highest-peak',
    kind: 'peak',
    name: { en: 'Peak', de: 'Gipfel' },
    sources: [],
    sites: [
      { id: 'peak', name: { en: 'Peak', de: 'Gipfel' }, tile: 0, x: 0, y: 0, municipalities: [] },
    ],
  },
];
const area = { left: 0, top: 0, right: 200, bottom: 200 };

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => Object.create(null));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('backs off a failed atlas size, retries it once and can still use the other size', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const fetchAtlas = vi.fn(async (url: string) =>
    url === atlasUrl(64) ? new Response(null, { status: 503 }) : new Response('image'),
  );
  const close = vi.fn();
  vi.stubGlobal('fetch', fetchAtlas);
  vi.stubGlobal('createImageBitmap', async () => ({ width: 2048, height: 2048, close }));
  const layer = new PixiLandmarks(vi.fn());
  const placeSmall = () => layer.place(100, 100, 12, area, 1, []);
  const placeLarge = () => layer.place(100, 100, 64, area, 1, []);
  const requests = (size: 64 | 160) =>
    fetchAtlas.mock.calls.filter(([url]) => url === atlasUrl(size));
  try {
    layer.setWonders(wonders);
    await new Promise((resolve) => setTimeout(resolve));
    placeSmall();
    expect(requests(64)).toHaveLength(1);
    vi.setSystemTime(Date.now() + 5_000);
    placeSmall();
    await new Promise((resolve) => setTimeout(resolve));
    expect(requests(64)).toHaveLength(2);
    vi.setSystemTime(Date.now() + 60_000);
    placeSmall();
    expect(requests(64)).toHaveLength(2);

    placeLarge();
    await vi.waitFor(() => expect(layer.atlasesLoaded).toEqual([160]));
    expect(requests(160)).toHaveLength(1);
    placeSmall();
    expect(layer.visibleLandmarks).toHaveLength(1);
    expect(close).not.toHaveBeenCalled();
  } finally {
    layer.destroy();
  }
  expect(close).toHaveBeenCalledOnce();
});

it('closes a bitmap decoded after the landmark layer was destroyed', async () => {
  const close = vi.fn();
  let finishDecode!: () => void;
  const decode = vi.fn(
    () =>
      new Promise((resolve) => {
        finishDecode = () => resolve({ width: 2048, height: 2048, close });
      }),
  );
  vi.stubGlobal('fetch', async () => new Response('image'));
  vi.stubGlobal('createImageBitmap', decode);
  const layer = new PixiLandmarks(vi.fn());
  layer.setWonders(wonders);
  await vi.waitFor(() => expect(decode).toHaveBeenCalledOnce());
  layer.destroy();
  finishDecode();
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
});

it('picks the higher-priority sprite where a true-site fallback overlaps it', async () => {
  const oldTown = { en: 'Hundertwasserhaus', de: 'Hundertwasserhaus' };
  vi.stubGlobal('fetch', async () => new Response('image'));
  vi.stubGlobal('createImageBitmap', async () => ({ width: 2048, height: 2048, close: vi.fn() }));
  const layer = new PixiLandmarks(vi.fn());
  try {
    layer.setWonders([
      ...wonders,
      {
        id: 'curated-hundertwasserhaus',
        kind: 'curated',
        name: oldTown,
        sources: [],
        sites: [{ id: 'old-town', name: oldTown, tile: 1, x: 1000, y: -200, municipalities: [] }],
      },
    ]);
    await vi.waitFor(() => expect(layer.atlasesLoaded).toContain(64));
    // With detailed geometry pending, both sprites stay on their sites.
    layer.place(100, 120, 150, area, 1, [], [], false, 200, () => undefined);
    const [peak, town] = layer.visibleLandmarks;
    expect(peak.wonderId).toBe('highest-peak');
    expect(town.wonderId).toBe('curated-hundertwasserhaus');
    const left = Math.max(peak.box.left, town.box.left);
    const right = Math.min(peak.box.right, town.box.right);
    const top = Math.max(peak.box.top, town.box.top);
    const bottom = Math.min(peak.box.bottom, town.box.bottom);
    expect(left).toBeLessThan(right);
    expect(top).toBeLessThan(bottom);
    expect(layer.pick((left + right) / 2, (top + bottom) / 2)?.key).toBe(peak.key);
    expect(town.box.right).toBeGreaterThan(peak.box.right);
    expect(layer.pick(town.box.right - 1, (top + bottom) / 2)?.key).toBe(town.key);
  } finally {
    layer.destroy();
  }
});
