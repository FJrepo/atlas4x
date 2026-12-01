import manifestJson from '../../assets/terrain-art/terrain-art.json';
import placement from '../../assets/terrain-art/terrain-placement.json';
import {
  ART_CELLS,
  ART_GROUPS,
  ART_TEXTURE_BUDGET,
  cellGroup,
  cellKey,
  fitBudget,
  pickTier,
  type ArtGroup,
} from './terrain-art';
import {
  atlasBytes,
  bakedQuad,
  groupTiers,
  pageBytes,
  isArtManifest,
  proceduralQuad,
  type ArtManifest,
} from './terrain-art-atlas';

const manifest = manifestJson as unknown as ArtManifest;
const HALF_HEIGHT = 1 / Math.sqrt(3);

describe('baked terrain art manifest', () => {
  it('covers every cell at every tier of its group', () => {
    expect(isArtManifest(manifest)).toBe(true);
    for (const group of ['ground', 'relief', 'trees'] as const) {
      expect(groupTiers(manifest, group)).toEqual([128, 256]);
    }
    expect(groupTiers(manifest, 'settlements')).toEqual([128, 256, 512]);
    expect(manifest.groups.settlements['512'].mipmaps).toBe(false);
    expect(manifest.groups.ground['128'].mipmaps).toBe(true);
    expect(Object.keys(manifest.cells)).toHaveLength(ART_CELLS + 16);
  });

  it('registers every art ID to the untrimmed hex at every tier', () => {
    expect(Object.keys(placement.cells).sort()).toEqual(Object.keys(manifest.cells).sort());
    for (const [id, record] of Object.entries(placement.cells)) {
      expect(record.groundPivot).toHaveLength(2);
      expect(record.groundFootprint.length).toBeGreaterThanOrEqual(3);
      expect(record.silhouette.length).toBeGreaterThanOrEqual(3);
      expect(record.intentionalWater).toBe(id.startsWith('water-'));
      for (const [x, y] of record.groundFootprint) {
        expect(
          Math.max(Math.abs(x), 0.5 * Math.abs(x) + (Math.sqrt(3) * Math.abs(y)) / 2),
        ).toBeLessThanOrEqual(0.47501);
      }
      if (!id.startsWith('settlement-') && manifest.cells[id].group === 'settlements') {
        for (const tier of [128, 256, 512]) {
          const quad = bakedQuad(manifest, id, tier);
          expect(quad?.x0).toBeLessThan(record.groundPivot[0]);
          expect(quad?.x1).toBeGreaterThan(record.groundPivot[0]);
          expect(quad?.y0).toBeLessThan(record.groundPivot[1]);
          // A roof can sit entirely north of its ground pin in an oblique render.
        }
      }
    }
  });

  it('keeps every atlas under the repository file limit', () => {
    for (const group of ART_GROUPS) {
      for (const atlas of Object.values(manifest.groups[group])) {
        for (const page of atlas.pages) expect(page.bytes).toBeLessThan(1024 * 1024);
      }
    }
  });

  it('places each cell inside its hex box and its atlas', () => {
    for (let cell = 0; cell < ART_CELLS; cell++) {
      for (const tier of groupTiers(manifest, cellGroup(cell))) {
        const quad = bakedQuad(manifest, cell, tier)!;
        expect(quad.x0).toBeGreaterThanOrEqual(-0.5 - 1e-9);
        expect(quad.x1).toBeLessThanOrEqual(0.5 + 1e-9);
        expect(quad.y0).toBeGreaterThanOrEqual(-HALF_HEIGHT - 1e-9);
        expect(quad.y1).toBeLessThanOrEqual(HALF_HEIGHT + 1 / tier);
        expect(quad.x1).toBeGreaterThan(quad.x0);
        expect(quad.y1).toBeGreaterThan(quad.y0);
        for (const uv of [quad.u0, quad.v0, quad.u1, quad.v1]) {
          expect(uv).toBeGreaterThanOrEqual(0);
          expect(uv).toBeLessThanOrEqual(1);
        }
      }
    }
    // A base cell fills the hex; a settlement sits inside it.
    const plains = bakedQuad(manifest, 15, 256)!;
    expect(cellKey(15)).toBe('plains-0');
    expect(plains.x1 - plains.x0).toBeGreaterThan(0.95);
    expect(bakedQuad(manifest, 0, 999)).toBeNull();
  });

  it('keeps the largest zoom on a 2x screen within the texture budget, settlements sharpest', () => {
    const wanted = new Map<ArtGroup, number>(
      ART_GROUPS.map((group) => [group, pickTier(groupTiers(manifest, group), 480)]),
    );
    const chosen = fitBudget(
      wanted,
      (group) => groupTiers(manifest, group),
      (group, tier) => atlasBytes(manifest, group, tier),
    );
    const total = [...chosen].reduce(
      (sum, [group, tier]) => sum + atlasBytes(manifest, group, tier),
      0,
    );
    expect(total).toBeLessThanOrEqual(ART_TEXTURE_BUDGET);
    expect(chosen).toEqual(
      new Map([
        ['ground', 128],
        ['relief', 128],
        ['trees', 256],
        ['settlements', 512],
      ]),
    );
    // All 256 px pages except the final swap page must coexist with the full 512 px tier.
    const replacements = manifest.groups.settlements['256'].pages.map((p) =>
      pageBytes(p.width, p.height, true),
    );
    const staged = replacements.reduce((sum, n) => sum + n, 0) - Math.max(...replacements);
    expect(total + staged).toBeLessThanOrEqual(ART_TEXTURE_BUDGET);
    // A 1x screen at the largest zoom (240 px hexes) fits all groups at 256 px.
    const max1x = ART_GROUPS.reduce((sum, group) => sum + atlasBytes(manifest, group, 256), 0);
    expect(max1x).toBeLessThanOrEqual(ART_TEXTURE_BUDGET);
  });

  it('rejects manifests it cannot draw', () => {
    expect(isArtManifest(null)).toBe(false);
    expect(isArtManifest({ ...manifest, formatVersion: 2 })).toBe(false);
    const cells = { ...manifest.cells };
    delete cells['settlement-3-2'];
    expect(isArtManifest({ ...manifest, cells })).toBe(false);
  });
});

describe('procedural terrain art quads', () => {
  it('cover the whole hex box with the stand-in cell', () => {
    const quad = proceduralQuad(40);
    expect([quad.x0, quad.x1]).toEqual([-0.5, 0.5]);
    expect(quad.y0).toBeCloseTo(-HALF_HEIGHT);
    expect(quad.y1).toBeCloseTo(HALF_HEIGHT);
    expect(quad.u1).toBeGreaterThan(quad.u0);
    expect(quad.v1).toBeLessThanOrEqual(1);
  });
});
