import { Texture, TextureSource } from 'pixi.js';
import manifest from '../../assets/terrain-art/terrain-art.json';
import { PixiTerrainArt } from './pixi-terrain-art';
import { ART_GROUPS, ART_TEXTURE_BUDGET } from './terrain-art';
import { pageBytes, type ArtManifest } from './terrain-art-atlas';

afterEach(() => vi.unstubAllGlobals());

it('gates and stages art uploads, retaining the current tier through replacement', async () => {
  const frames: (() => void)[] = [];
  const idle: (() => void)[] = [];
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => frames.push(callback));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.stubGlobal('requestIdleCallback', (callback: () => void) => idle.push(callback));
  vi.stubGlobal('cancelIdleCallback', vi.fn());
  const fetch = vi.fn(async () => ({ ok: true, json: async () => manifest }));
  vi.stubGlobal('fetch', fetch);

  const pending = new Map<string, () => void>();
  const textures = new Map<string, Texture>();
  const resident = new Set<TextureSource>();
  const load = (_url: string, label: string, mipmaps: boolean) =>
    new Promise<Texture>((resolve) => {
      const [, group, tier, index] = label.split('-');
      const { width, height } = (manifest as ArtManifest).groups[
        group as keyof ArtManifest['groups']
      ][tier].pages[Number(index)];
      const source = new TextureSource({ width, height, autoGenerateMipmaps: mipmaps, label });
      const texture = new Texture({ source });
      const destroy = texture.destroy.bind(texture);
      vi.spyOn(texture, 'destroy').mockImplementation((destroySource) => {
        resident.delete(source);
        destroy(destroySource);
      });
      textures.set(label, texture);
      pending.set(label, () => {
        pending.delete(label);
        resolve(texture);
      });
    });
  const upload = vi.fn((source: TextureSource) => {
    resident.add(source);
    const bytes = [...resident].reduce(
      (sum, page) => sum + pageBytes(page.width, page.height, page.autoGenerateMipmaps),
      0,
    );
    expect(bytes).toBeLessThanOrEqual(ART_TEXTURE_BUDGET);
  });
  const art = new PixiTerrainArt(undefined, upload, load);
  const step = () => {
    const before = upload.mock.calls.length;
    for (const callback of frames.splice(0)) callback();
    for (const callback of idle.splice(0)) callback();
    expect(upload.mock.calls.length - before).toBeLessThanOrEqual(1);
  };
  const finish = async (label: string, runIdle = true) => {
    const resolve = pending.get(label);
    expect(resolve, label).toBeDefined();
    resolve!();
    // Let both the retry wrapper and the page handler settle before simulating the next frame.
    await Promise.resolve();
    await Promise.resolve();
    if (runIdle) step();
    expect(art.status.textureBytes).toBeLessThanOrEqual(ART_TEXTURE_BUDGET);
  };
  const labels = (group: keyof ArtManifest['groups'], tier: number) =>
    (manifest as ArtManifest).groups[group][tier].pages.map(
      (_, page) => `terrain-${group}-${tier}-${page}`,
    );
  const small = ART_GROUPS.flatMap((group) => labels(group, 128));
  const trees = labels('trees', 256);
  const settlements = labels('settlements', 512);
  const flush = (pages: number) => {
    for (let i = 1; i < pages; i++) step();
  };

  try {
    art.setEnabled(true);
    art.update(9.36, 2);
    expect(fetch).not.toHaveBeenCalled();
    expect(pending.size).toBe(0);
    art.update(60, 2);
    await vi.waitFor(() => expect(pending.size).toBe(small.length));
    for (const label of small) await finish(label);
    flush(labels('settlements', 128).length);
    expect(Object.values(art.status.tiers)).toEqual([128, 128, 128, 128]);

    art.update(240, 2, false);
    expect(pending.size).toBe(0);
    art.update(240, 2, true);
    for (const label of trees) await finish(label);
    await finish(settlements[0]);
    await finish(settlements[1], false);
    art.update(60, 2);
    for (const label of settlements.slice(2)) await finish(label);
    for (const label of settlements)
      expect(textures.get(label)!.destroy).toHaveBeenCalledWith(true);
    expect(upload.mock.calls.filter(([source]) => settlements.includes(source.label))).toEqual([]);
    for (const label of labels('trees', 128)) await finish(label);
    expect(Object.values(art.status.tiers)).toEqual([128, 128, 128, 128]);

    art.update(240, 2);
    for (const label of [...trees, ...settlements]) await finish(label);
    expect(art.status.tiers.settlements).toBe(128);
    flush(settlements.length);
    expect(Object.values(art.status.tiers)).toEqual([128, 128, 256, 512]);
    art.update(60, 2);
    for (const label of [...labels('trees', 128), ...labels('settlements', 128)])
      await finish(label);
    flush(labels('settlements', 128).length);
    expect(Object.values(art.status.tiers)).toEqual([128, 128, 128, 128]);
    expect([...resident].map((source) => source.label).sort()).toEqual([...small].sort());
  } finally {
    art.destroy();
  }
});
