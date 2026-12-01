import manifestJson from '../../assets/iso-art/iso-art.json';
import {
  isIsoManifest,
  isoSprite,
  isoSpriteStyle,
  isoTiers,
  pickIsoTier,
  type IsoLayer,
  type IsoManifest,
} from './iso-art';

const manifest = manifestJson as unknown as IsoManifest;
const LAYERS: IsoLayer[] = ['colour', 'neutral', 'accent'];

describe('isotype figure manifest', () => {
  it('has every group with its figures and tiers for 1x and 2x screens', () => {
    expect(isIsoManifest(manifest)).toBe(true);
    expect(isoTiers(manifest)).toEqual([20, 24, 28, 40, 48, 56]);
    const sizes = Object.fromEntries(
      Object.entries(manifest.groups).map(([g, v]) => [g, v.figures.length]),
    );
    expect(sizes).toEqual({ occupation: 8, generation: 4, education: 5, commute: 5, origin: 4 });
    for (const [group, entry] of Object.entries(manifest.groups)) {
      for (const key of entry.figures) {
        expect(manifest.figures[key].group).toBe(group);
        expect(key.startsWith(`${group}-`)).toBe(true);
      }
    }
  });

  it('labels every figure in German and English and gives it an accent colour', () => {
    for (const figure of Object.values(manifest.figures)) {
      expect(figure.label.de.length).toBeGreaterThan(2);
      expect(figure.label.en.length).toBeGreaterThan(2);
      expect(figure.accent).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it('keeps every cell inside its layer band and every page under 1 MB', () => {
    for (const [tierKey, tier] of Object.entries(manifest.tiers)) {
      expect(tier.bytes).toBeLessThan(1000 * 1024);
      expect(tier.cellHeight).toBe(Number(tierKey));
      expect(tier.baseline).toBeGreaterThan(tier.cellHeight * 0.75);
      expect(tier.baseline).toBeLessThan(tier.cellHeight);
      const band = tier.layers.neutral - tier.layers.colour;
      expect(tier.layers.accent - tier.layers.neutral).toBe(band);
      expect(tier.layers.accent + band).toBe(tier.height);
      for (const figure of Object.values(manifest.figures)) {
        const [x, y, w, h] = figure.tiers[tierKey];
        expect(h).toBe(tier.cellHeight);
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x + w).toBeLessThanOrEqual(tier.width);
        expect(y + h).toBeLessThanOrEqual(band);
        expect(w).toBeLessThanOrEqual(3 * h); // people are narrow, the train is the widest
      }
    }
  });
});

describe('isotype sprites', () => {
  it('picks the smallest tier that covers the device pixels', () => {
    expect(pickIsoTier(manifest, 18)).toBe(20);
    expect(pickIsoTier(manifest, 24)).toBe(24);
    expect(pickIsoTier(manifest, 26)).toBe(28);
    expect(pickIsoTier(manifest, 24, 2)).toBe(48);
    expect(pickIsoTier(manifest, 28, 2)).toBe(56);
    expect(pickIsoTier(manifest, 40, 3)).toBe(56);
  });

  it('offsets each layer to its band and scales to the requested height', () => {
    const key = 'commute-other-state';
    const sprites = LAYERS.map((l) => isoSprite(manifest, key, l, 24, 2)!);
    expect(sprites.map((s) => s.tier)).toEqual([48, 48, 48]);
    const tier = manifest.tiers['48'];
    expect(sprites.map((s) => s.y - sprites[0].y)).toEqual([
      0,
      tier.layers.neutral,
      tier.layers.accent,
    ]);
    expect(sprites[0].scale).toBe(0.5);
    const style = isoSpriteStyle(sprites[0]);
    expect(style['height']).toBe('24px');
    expect(style['background-image']).toBe('url(assets/iso-art/iso-art-48.png)');
    expect(isoSprite(manifest, 'no-such-figure', 'colour', 24)).toBeNull();
  });
});
