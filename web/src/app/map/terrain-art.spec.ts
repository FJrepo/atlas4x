import {
  ART_CELLS,
  ART_FULL_ZOOM,
  ART_MIN_ZOOM,
  ART_TEXTURE_BUDGET,
  ATLAS_CELLS,
  ATLAS_COLUMNS,
  ATLAS_ROWS,
  artDetail,
  baseCell,
  cellGroup,
  cellKey,
  cellRect,
  DETAIL_FULL_ZOOM,
  DETAIL_MIN_ZOOM,
  fitBudget,
  pickTier,
  proceduralCell,
  settlementLevel,
  TIER_MAGNIFY,
  TIER_SHRINK,
  tileArt,
  treeLevel,
  variantOf,
  type ArtGroup,
} from './terrain-art';

describe('terrain art detail by zoom', () => {
  it('shows no icons on small hexes', () => {
    expect(artDetail(10)).toEqual({ base: 0, detail: 0 });
    expect(artDetail(ART_MIN_ZOOM)).toEqual({ base: 0, detail: 0 });
    expect(artDetail(Number.NaN)).toEqual({ base: 0, detail: 0 });
  });

  it('fades the base art in, then trees and settlements', () => {
    expect(artDetail((ART_MIN_ZOOM + ART_FULL_ZOOM) / 2).base).toBeCloseTo(0.5);
    expect(artDetail(ART_FULL_ZOOM)).toEqual({ base: 1, detail: 0 });
    expect(artDetail(DETAIL_MIN_ZOOM).detail).toBe(0);
    expect(artDetail((DETAIL_MIN_ZOOM + DETAIL_FULL_ZOOM) / 2).detail).toBeCloseTo(0.5);
    expect(artDetail(240)).toEqual({ base: 1, detail: 1 });
    expect(DETAIL_MIN_ZOOM).toBeGreaterThan(ART_FULL_ZOOM);
  });

  it('scales trees by forest share and blocks by built-up share', () => {
    expect([0, 0.19, 0.2, 0.45, 0.7, 1, null, 'x'].map(treeLevel)).toEqual([
      0, 0, 1, 2, 3, 3, 0, 0,
    ]);
    expect([0, 0.029, 0.03, 0.07, 0.15, 0.35].map(settlementLevel)).toEqual([0, 0, 1, 2, 3, 3]);
  });
});

describe('terrain art cells', () => {
  it('maps classes and variants to distinct base cells', () => {
    const cells = new Set<number>();
    for (const terrain of [
      'water',
      'glacier',
      'mountains',
      'hills',
      'valley',
      'plains',
      'grassland',
    ]) {
      for (let variant = 0; variant < 3; variant++) cells.add(baseCell(terrain, variant)!);
    }
    expect(cells.size).toBe(21);
    expect(baseCell('unknown', 0)).toBeNull();
    expect(ATLAS_CELLS).toBeLessThanOrEqual(ATLAS_COLUMNS * ATLAS_ROWS);
  });

  it('draws conifers in the mountains, broadleaf trees on the plains, none on ice or water', () => {
    const mountain = tileArt('mountains', 0, 0.8, 0);
    const plains = tileArt('plains', 0, 0.8, 0);
    expect(mountain.trees).not.toBeNull();
    expect(plains.trees).not.toBeNull();
    expect(mountain.trees).not.toBe(plains.trees);
    expect(tileArt('glacier', 0, 0.9, 0.5)).toEqual({
      base: baseCell('glacier', 0),
      trees: null,
      settlement: null,
    });
    expect(tileArt('water', 1, 0.9, 0.5).trees).toBeNull();
  });

  it('thins the trees in dense settlements', () => {
    const city = tileArt('plains', 0, 0.9, 0.2);
    const village = tileArt('plains', 0, 0.9, 0.04);
    expect(city.settlement).not.toBeNull();
    expect(city.trees).toBe(tileArt('plains', 0, 0.25, 0).trees);
    expect(village.trees).toBe(tileArt('plains', 0, 0.9, 0).trees);
  });

  it('keeps cells inside the atlas with padding and gives stable variants', () => {
    const [left, top] = cellRect(0);
    expect(left).toBeGreaterThan(0);
    expect(top).toBeGreaterThan(0);
    expect(variantOf(552, 613)).toBe(variantOf(552, 613));
    const tiles = Array.from({ length: 30 }, (_, i) => [550 + i, 600 + (i % 4)] as const);
    expect(new Set(tiles.map(([q, r]) => variantOf(q, r))).size).toBe(3);
  });
});

describe('terrain art cell keys and groups', () => {
  it('names every cell once, in the generator order', () => {
    const keys = Array.from({ length: ART_CELLS }, (_, cell) => cellKey(cell));
    expect(new Set(keys).size).toBe(ART_CELLS);
    expect(keys.slice(0, 3)).toEqual(['water-0', 'water-1', 'water-2']);
    expect(keys).toContain('conifer-3-1');
    expect(keys).toContain('broadleaf-1-0');
    expect(keys[ART_CELLS - 1]).toBe('settlement-3-2');
    expect(cellGroup(baseCell('mountains', 1)!)).toBe('relief');
    expect(cellGroup(baseCell('plains', 1)!)).toBe('ground');
    expect(cellGroup(tileArt('plains', 0, 0.9, 0).trees!)).toBe('trees');
    expect(cellGroup(tileArt('plains', 0, 0, 0.5).settlement!)).toBe('settlements');
  });

  it('varies trees and settlements per tile and maps variants onto the procedural cells', () => {
    const towns = new Set([0, 1, 2].map((v) => tileArt('plains', v, 0, 0.1).settlement));
    expect(towns.size).toBe(3);
    const woods = new Set([0, 1].map((v) => tileArt('hills', v, 0.8, 0).trees));
    expect(woods.size).toBe(2);
    expect(new Set([...towns].map((cell) => proceduralCell(cell!))).size).toBe(1);
    for (let cell = 0; cell < ART_CELLS; cell++) {
      expect(proceduralCell(cell)).toBeLessThan(ATLAS_CELLS);
    }
    expect(cellKey(tileArt('valley', 2, 0.5, 0.2).settlement!)).toBe('settlement-3-2');
    expect(cellKey(tileArt('valley', 2, 0.5, 0).trees!)).toBe('conifer-2-0');
  });
});

describe('terrain art tiers', () => {
  const tiers = [128, 256, 512];

  it('picks the smallest tier that stays sharp, the largest beyond it', () => {
    expect(pickTier(tiers, 18)).toBe(128);
    expect(pickTier(tiers, 128 * TIER_MAGNIFY)).toBe(128);
    expect(pickTier(tiers, 180)).toBe(256);
    expect(pickTier(tiers, 240)).toBe(256);
    expect(pickTier(tiers, 480)).toBe(512);
    expect(pickTier(tiers, 2000)).toBe(512);
    expect(pickTier([128, 256], 480)).toBe(256);
  });

  it('keeps the current tier around a threshold when zooming out', () => {
    expect(pickTier(tiers, 140, 256)).toBe(256);
    expect(pickTier(tiers, 128 / TIER_SHRINK - 1, 256)).toBe(128);
    expect(pickTier(tiers, 100, 256)).toBe(128);
    expect(pickTier(tiers, 350, 256)).toBe(512);
  });

  it('lowers ground, relief and trees before settlements to fit the budget', () => {
    const bytes = (_group: ArtGroup, tier: number) => tier * tier * 20;
    const wanted = new Map<ArtGroup, number>([
      ['ground', 256],
      ['relief', 512],
      ['trees', 512],
      ['settlements', 512],
    ]);
    const tiersOf = (group: ArtGroup) => (group === 'ground' ? [128, 256] : tiers);
    expect(fitBudget(wanted, tiersOf, bytes, Infinity)).toEqual(wanted);
    const tight = fitBudget(wanted, tiersOf, bytes, 512 * 512 * 20 + 3 * 256 * 256 * 20);
    expect(tight.get('settlements')).toBe(512);
    expect(tight.get('trees')).toBe(256);
    expect(tight.get('relief')).toBe(256);
    expect(fitBudget(wanted, tiersOf, bytes, 0).get('settlements')).toBe(128);
    expect(ART_TEXTURE_BUDGET).toBe(24 * 1024 * 1024);
  });
});
