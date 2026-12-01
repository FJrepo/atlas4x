import { Container } from 'pixi.js';
import type { ReliefSource, TileIndex } from '../core/release/release';
import type { WonderFeature } from '../core/release/wonder-features';
import type { HexLattice } from './hex-lattice';
import type { PixiNationalParks } from './landmarks/pixi-landmarks';
import type { LensStyle } from './lens-style';
import { PixiMapRenderer } from './pixi-map-renderer';
import type { PixiTerrainArt } from './pixi-terrain-art';
import type { PixiTileSurface } from './pixi-tile-surface';
import type { YieldPipMode } from './pixi-yield-pips';

const tiles: TileIndex = {
  count: 0,
  q: new Int32Array(),
  r: new Int32Array(),
  country: [],
  role: [],
  byKey: new Map(),
};

afterEach(() => vi.restoreAllMocks());

it('keeps Wonders off when disabled during the first renderer import', async () => {
  const renderer = new PixiMapRenderer(vi.fn(), vi.fn(), vi.fn());
  const internals = renderer as unknown as {
    loadLandmarkLayer(): Promise<void>;
    landmarks: {
      setWonders: (wonders: readonly WonderFeature[], visible: boolean) => void;
      landmarkMunicipalities: ReadonlySet<string>;
    };
  };
  const setWonders = vi.fn();
  let finishImport!: () => void;
  vi.spyOn(internals, 'loadLandmarkLayer').mockReturnValue(
    new Promise<void>((resolve) => {
      finishImport = () => {
        internals.landmarks = { setWonders, landmarkMunicipalities: new Set() };
        resolve();
      };
    }),
  );
  const wonders = [{ id: 'highest-peak' }] as WonderFeature[];
  const enable = renderer.setLandmarks(wonders);
  await renderer.setLandmarks([]);
  finishImport();
  await enable;
  expect(setWonders).not.toHaveBeenCalled();
  await renderer.setLandmarks(wonders);
  expect(setWonders).toHaveBeenLastCalledWith(wonders, true, false);
});

it.each(['disabled', 'retinted', 'destroyed'])(
  'ignores stale park requests when the layer is %s during loading',
  async (action) => {
    const renderer = new PixiMapRenderer(vi.fn(), vi.fn(), vi.fn());
    const internals = renderer as unknown as {
      loadLandmarkLayer(): Promise<void>;
      parks?: Pick<PixiNationalParks, 'setShare' | 'setTint'>;
      tileIndex: TileIndex;
    };
    internals.tileIndex = tiles;
    const parks = { setShare: vi.fn(), setTint: vi.fn() };
    let finishImport!: () => void;
    vi.spyOn(internals, 'loadLandmarkLayer').mockReturnValue(
      new Promise<void>((resolve) => {
        finishImport = () => {
          internals.parks = parks;
          resolve();
        };
      }),
    );
    const share = [0.5];
    const first = renderer.setNationalParks(share, true);
    let updated: Promise<void> | undefined;
    if (action === 'retinted') updated = renderer.setNationalParks(share, false);
    else if (action === 'disabled') await renderer.setNationalParks(null, true);
    else renderer.destroy();
    finishImport();
    await Promise.all([first, updated]);

    if (action === 'retinted') {
      expect(parks.setShare).toHaveBeenCalledExactlyOnceWith(share, tiles, []);
      expect(parks.setTint).toHaveBeenCalledExactlyOnceWith(false);
    } else {
      expect(parks.setShare).not.toHaveBeenCalled();
      expect(parks.setTint).not.toHaveBeenCalled();
    }
  },
);

function rendererWithoutGpu() {
  const renderer = new PixiMapRenderer(vi.fn(), vi.fn(), vi.fn());
  const internals = renderer as unknown as {
    stage: Container;
    viewport: Container;
    lineLayer: Container;
    labels: Container;
    tileIndex: TileIndex;
    camera: { getView(): { zoom: number } };
    overlays: { selection: Container };
  };
  const { stage } = internals;
  // Landmarks are inserted below the selection overlay (FIX-R); give the GPU-free renderer one.
  internals.overlays = { selection: new Container() };
  internals.viewport = stage.addChild(
    new Container(),
    internals.labels,
    internals.overlays.selection,
  );
  internals.viewport.addChild(internals.lineLayer);
  internals.tileIndex = tiles;
  internals.camera = { getView: () => ({ zoom: 10 }) };
  return { renderer, stage, viewport: internals.viewport };
}

it('fades settlement and industry art on Population and keeps landmarks fully opaque', async () => {
  const { renderer, stage, viewport } = rendererWithoutGpu();
  const internals = renderer as unknown as {
    art: PixiTerrainArt;
    camera: { getView(): { zoom: number } };
    lattice: HexLattice;
    surface: PixiTileSurface;
    landmarks: { spriteLayer: Container };
  };
  const style: LensStyle = {
    swatches: [],
    fogColor: '#000000',
    fog: (color) => color,
    colorFor: () => '#ffffff',
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => Object.create(null));
  vi.spyOn(internals.lattice, 'setPalette').mockReturnValue('');
  vi.spyOn(internals.surface, 'showPopulationTerrain').mockImplementation(
    (blend, values) => blend > 0 && !!values,
  );
  const { settlements } = internals.art;
  const data = { metric: 'test', values: [] };
  viewport.addChildAt(internals.art, 0);
  try {
    internals.camera.getView = () => ({ zoom: 200 });
    renderer.setLens(data, style);
    renderer.setTerrainArtVisible(true);
    expect(settlements.alpha).toBe(1);

    renderer.setLens(data, style, true);
    renderer.setTerrainArtVisible(false);
    expect(settlements.alpha).toBeCloseTo(0.28);
    await renderer.setNationalParks([], false); // Loads the landmark module after the lens change.
    expect(internals.landmarks.spriteLayer.alpha).toBe(1);

    internals.camera.getView = () => ({ zoom: 125 });
    renderer.setLens(data, style, true);
    expect(settlements.alpha).toBeCloseTo(0.14);

    renderer.setLens(data, style);
    renderer.setTerrainArtVisible(false);
    expect(internals.landmarks.spriteLayer.alpha).toBe(1);

    renderer.setLens(data, style);
    renderer.setTerrainArtVisible(true);
    expect(settlements.alpha).toBe(1);
    expect(internals.landmarks.spriteLayer.alpha).toBe(1);
  } finally {
    stage.destroy({ children: true });
    internals.surface.destroyTextures();
  }
});

it.each(['yield pips', 'parks'])('can retry initializing the lazy %s module', async (layer) => {
  const { renderer, stage } = rendererWithoutGpu();
  const attach = vi.spyOn(stage, 'addChildAt').mockImplementationOnce(() => {
    throw new Error('initialization failed');
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => Object.create(null));
  const pips: YieldPipMode = { kind: 'total', columns: [] };
  const activate = () =>
    layer === 'parks' ? renderer.setNationalParks([], true) : renderer.setYieldPips(pips);
  try {
    const requests = [activate(), activate()];
    await expect(Promise.allSettled(requests)).resolves.toEqual(
      requests.map(() => ({ status: 'rejected', reason: expect.any(Error) })),
    );
    expect(attach).toHaveBeenCalledTimes(1);
    await expect(activate()).resolves.toBeUndefined();
    expect(attach).toHaveBeenCalledTimes(2);
  } finally {
    stage.destroy({ children: true });
  }
});

it('can retry relief with the same source after its index read fails', async () => {
  const { renderer, stage, viewport } = rendererWithoutGpu();
  renderer.setReliefVisible(false);
  const index = vi
    .fn()
    .mockRejectedValueOnce(new Error('index temporarily unavailable'))
    .mockResolvedValue({
      scheme: 'relief-rect-v1',
      format: 'webp-lossless-grey',
      crs: 'EPSG:3035',
      coverage: [0, 0, 20_000, 20_000],
      tileSize: 4,
      neutral: 128,
      levels: [
        {
          level: 0,
          pixelSize: 5000,
          path: 'relief/0/{tx}_{ty}.webp',
          bounds: [0, 0, 0, 0],
          tiles: ['0_0'],
        },
      ],
    });
  const source: ReliefSource = {
    index,
    has: () => true,
    size: () => 1,
    read: async () => new ArrayBuffer(1),
  };
  try {
    const before = viewport.children.length;
    await expect(renderer.setRelief(source)).rejects.toThrow('index temporarily unavailable');
    await expect(renderer.setRelief(source)).resolves.toBe(false);
    expect(viewport.children).toHaveLength(before + 1);
    expect(index).toHaveBeenCalledTimes(2);
  } finally {
    await renderer.setRelief(null);
    stage.destroy({ children: true });
  }
});
