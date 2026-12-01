import { GlProgram, Mesh, type ImageSource, type Shader, type TextureSource } from 'pixi.js';
import { PixiRelief } from './pixi-relief';

const index = {
  scheme: 'relief-rect-v1',
  format: 'webp-lossless-grey',
  crs: 'EPSG:3035',
  coverage: [0, 0, 40000, 20000],
  tileSize: 4,
  neutral: 128,
  levels: [
    {
      level: 0,
      pixelSize: 5000,
      path: 'relief/0/{tx}_{ty}.webp',
      bounds: [0, 0, 1, 0],
      tiles: ['0_0', '1_0'],
    },
  ],
};

const createLayer = (upload: (source: ImageSource) => void) =>
  PixiRelief.create(
    {
      index: async () => index,
      has: () => true,
      size: () => 1,
      read: async () => new ArrayBuffer(1),
    },
    {
      count: 0,
      q: new Int32Array(),
      r: new Int32Array(),
      country: [],
      role: [],
      byKey: new Map(),
    },
    [],
    () => {},
    upload,
  );

beforeEach(() => {
  // Exercise Pixi's real shader bindings without a WebGL context.
  vi.spyOn(GlProgram, 'from').mockReturnValue(Object.create(GlProgram.prototype));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('detaches the shared mask listener every time a mesh is retired', async () => {
  vi.stubGlobal('createImageBitmap', async () => ({ width: 4, height: 4, close: vi.fn() }));
  const layer = await createLayer(() => {});
  try {
    const move = (tile: number) =>
      layer.update(36, { left: tile * 4, right: (tile + 1) * 4, top: -4, bottom: 0 });
    move(0);
    await vi.waitFor(() => expect(layer.status.pieces).toBe(1));
    const shader = (layer.children[0] as Mesh).shader as Shader;
    const mask: TextureSource = shader.resources['uMask'];
    const liveListeners = mask.listenerCount('change');
    expect(liveListeners).toBeGreaterThan(0);
    move(1);
    await vi.waitFor(() => expect(layer.status.pieces).toBe(1));
    for (let turn = 0; turn < 100; turn++) move(turn % 2);
    expect(shader.resources).toBeNull();
    expect(mask.listenerCount('change')).toBe(liveListeners);
    const lastShader = (layer.children[0] as Mesh).shader as Shader;
    layer.destroy();
    expect(lastShader.resources).toBeNull();
  } finally {
    layer.destroy();
  }
});

it('releases a failed upload, processes the next tile and lets the cache retry', async () => {
  const decode = vi.fn(async () => ({ width: 4, height: 4, close: vi.fn() }));
  vi.stubGlobal('createImageBitmap', decode);
  const upload = vi.fn<(source: ImageSource) => void>().mockImplementationOnce(() => {
    throw new Error('GPU upload failed');
  });
  const layer = await createLayer(upload);
  try {
    layer.update(36, { left: 0, right: 8, top: -4, bottom: 0 });
    await vi.waitFor(() => expect(layer.status.loaded.shade).toBe(1));
    const failedSource = upload.mock.calls[0][0];
    const failedBitmap = await decode.mock.results[0].value;
    expect(failedSource.destroyed).toBe(true);
    expect(failedBitmap.close).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(layer.idle).toBe(true), { timeout: 3000 });
    expect(layer.status).toMatchObject({ resident: 2, failed: 0, loaded: { shade: 2 } });
    expect(upload).toHaveBeenCalledTimes(3);
  } finally {
    layer.destroy();
  }
});
