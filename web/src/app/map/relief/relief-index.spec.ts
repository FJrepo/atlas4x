import {
  chooseTiles,
  contractLevel,
  displayPieces,
  layerPath,
  readReliefIndex,
  ReliefIndexError,
  shadePath,
  tileKeyOf,
  tileRect,
  tilesInRect,
  tileTextureBytes,
  tileTransferBytes,
  viewRect,
  type ReliefIndex,
  type ReliefPiece,
  type ReliefTile,
} from './relief-index';

/** The Austrian product's index (at-2026.9 r2), with tile lists generated from the coverage. */
function austriaIndex(withLayers = true): Record<string, unknown> {
  const coverage = [4270000, 2580000, 4870000, 2907000];
  const levels = [0, 1, 2].map((level) => {
    const pixelSize = 100 * 2 ** level;
    const span = 512 * pixelSize;
    const bounds = [
      Math.floor(coverage[0] / span),
      Math.floor(coverage[1] / span),
      Math.ceil(coverage[2] / span) - 1,
      Math.ceil(coverage[3] / span) - 1,
    ];
    const tiles: string[] = [];
    for (let tx = bounds[0]; tx <= bounds[2]; tx++) {
      for (let ty = bounds[1]; ty <= bounds[3]; ty++) tiles.push(`${tx}_${ty}`);
    }
    return { level, pixelSize, path: `relief/${level}/{tx}_{ty}.webp`, bounds, tiles };
  });
  return {
    scheme: 'relief-rect-v1',
    crs: 'EPSG:3035',
    coverage,
    tileSize: 512,
    format: 'webp-lossless-grey',
    neutral: 128,
    levels,
    ...(withLayers && {
      layers: {
        normal: {
          format: 'webp-lossless-rgb',
          encoding: 'east-north-up-snorm8',
          neutral: [128, 128, 255],
          path: 'relief/normal/{level}/{tx}_{ty}.webp',
        },
        ao: {
          format: 'webp-lossless-grey',
          encoding: 'visibility-unorm8',
          neutral: 255,
          path: 'relief/ao/{level}/{tx}_{ty}.webp',
        },
      },
    }),
  };
}

const index = readReliefIndex(austriaIndex());

describe('relief index', () => {
  it('reads the published Austrian index with its lighting layers', () => {
    expect(index.levels.map(({ tiles }) => tiles.size)).toEqual([91, 28, 12]);
    expect(index.levels.map(({ bounds }) => bounds)).toEqual([
      [83, 50, 95, 56],
      [41, 25, 47, 28],
      [20, 12, 23, 14],
    ]);
    expect(index.layers).toEqual({
      normal: 'relief/normal/{level}/{tx}_{ty}.webp',
      ao: 'relief/ao/{level}/{tx}_{ty}.webp',
    });
    const tile = { level: 1, tx: 42, ty: 26 };
    expect(shadePath(index, tile)).toBe('relief/1/42_26.webp');
    expect(layerPath(index.layers!.normal, tile)).toBe('relief/normal/1/42_26.webp');
    expect(tileKeyOf(tile)).toBe('1/42_26');
    expect(tileRect(index, tile)).toEqual([4300800, 2662400, 4403200, 2764800]);
  });

  it('falls back to the shade when the lighting layers are absent, unknown or unlisted', () => {
    expect(readReliefIndex(austriaIndex(false)).layers).toBeUndefined();
    const odd = austriaIndex();
    (odd['layers'] as { normal: { encoding: string } }).normal.encoding = 'tangent-space';
    expect(readReliefIndex(odd).layers).toBeUndefined();
    const listed = new Set(['relief/0/83_50.webp']);
    expect(
      readReliefIndex(austriaIndex(), { has: (path) => listed.has(path) }).layers,
    ).toBeUndefined();
  });

  it('rejects indexes the reader contract does not cover', () => {
    for (const change of [
      { scheme: 'relief-rect-v2' },
      { crs: 'EPSG:3857' },
      { format: 'png' },
      { tileSize: 0 },
      { coverage: [1, 2, 0, 3] },
      { levels: [] },
    ]) {
      expect(() => readReliefIndex({ ...austriaIndex(), ...change })).toThrow(ReliefIndexError);
    }
    const shuffled = austriaIndex();
    (shuffled['levels'] as unknown[]).reverse();
    expect(() => readReliefIndex(shuffled)).toThrow(/in order/);
    const outside = austriaIndex();
    (outside['levels'] as { path: string }[])[0].path = '../escape/{tx}_{ty}.webp';
    expect(() => readReliefIndex(outside)).toThrow(/path/);
    expect(() => readReliefIndex(austriaIndex(), { has: () => false })).toThrow(/manifest/);
  });
});

describe('relief level choice', () => {
  it('picks the coarsest level magnified at most 2× (level 1 at 48 px per hex)', () => {
    expect(contractLevel(index, 48)).toBe(1);
    expect(contractLevel(index, 12)).toBe(2);
    expect(contractLevel(index, 100)).toBe(0);
    expect(contractLevel(index, 400)).toBe(0);
    // 50 px per hex is exactly 100 m per pixel: 200 m pixels are magnified 2×.
    expect(contractLevel(index, 50)).toBe(1);
    expect(contractLevel(index, 51)).toBe(0);
  });

  it('keeps the previous level within 10 % of the boundary', () => {
    expect(contractLevel(index, 53, 1)).toBe(1);
    expect(contractLevel(index, 56, 1)).toBe(0);
    expect(contractLevel(index, 48, 0)).toBe(0);
    expect(contractLevel(index, 44, 0)).toBe(1);
  });

  it('selects only listed tiles that intersect the view', () => {
    // A 1600 × 1000 px view at 48 px per hex around Innsbruck.
    const zoom = 48;
    const [cx, cy] = [4426257 / 5000, -2685033 / 5000];
    const area = {
      left: cx - 800 / zoom,
      right: cx + 800 / zoom,
      top: cy - 500 / zoom,
      bottom: cy + 500 / zoom,
    };
    const rect = viewRect(area);
    expect(rect[0]).toBeCloseTo(4426257 - (800 * 5000) / 48, 3);
    expect(rect[3]).toBeCloseTo(2685033 + (500 * 5000) / 48, 3);
    const tiles = tilesInRect(index, 1, rect);
    expect(tiles.map(tileKeyOf)).toEqual([
      '1/42_25',
      '1/42_26',
      '1/43_25',
      '1/43_26',
      '1/44_25',
      '1/44_26',
    ]);
    // Far outside the coverage nothing is listed.
    expect(tilesInRect(index, 0, [0, 0, 100000, 100000])).toEqual([]);
  });

  it('coarsens the level when the visible tiles exceed the texture or transfer budget', () => {
    const rect = [4300000, 2600000, 4800000, 2900000] as const;
    const sizes = () => 400_000;
    const roomy = chooseTiles(
      index,
      48,
      rect,
      'dynamic',
      { textureBytes: 1e9, transferBytes: 1e9 },
      sizes,
    );
    expect(roomy).toMatchObject({ level: 1, coarsened: false });
    const tight = chooseTiles(
      index,
      48,
      rect,
      'dynamic',
      { textureBytes: roomy.tiles.length * tileTextureBytes(index) - 1, transferBytes: 1e9 },
      sizes,
    );
    expect(tight).toMatchObject({ level: 2, coarsened: true });
    const slow = chooseTiles(
      index,
      48,
      rect,
      'dynamic',
      { textureBytes: 1e9, transferBytes: 1_000_000 },
      sizes,
    );
    expect(slow.level).toBe(2);
    // The coarsest level is used even over budget.
    const none = chooseTiles(
      index,
      48,
      rect,
      'dynamic',
      { textureBytes: 0, transferBytes: 0 },
      sizes,
    );
    expect(none.level).toBe(2);
    expect(none.tiles.length).toBeGreaterThan(0);
  });

  it('counts the normal and AO pair for dynamic tiles and the shade otherwise', () => {
    const tile = { level: 2, tx: 21, ty: 13 };
    const sizes = new Map([
      ['relief/normal/2/21_13.webp', 180_000],
      ['relief/ao/2/21_13.webp', 50_000],
      ['relief/2/21_13.webp', 60_000],
    ]);
    expect(tileTransferBytes(index, tile, 'dynamic', (path) => sizes.get(path))).toBe(230_000);
    expect(tileTransferBytes(index, tile, 'shade', (path) => sizes.get(path))).toBe(60_000);
    expect(tileTextureBytes(index)).toBe(Math.ceil((512 * 512 * 4 * 4) / 3));
  });
});

describe('relief stand-ins while tiles load', () => {
  const overlaps = (a: ReliefPiece, b: ReliefPiece) =>
    a.rect[0] < b.rect[2] &&
    b.rect[0] < a.rect[2] &&
    a.rect[1] < b.rect[3] &&
    b.rect[1] < a.rect[3];
  const expectDisjoint = (pieces: ReliefPiece[]) => {
    for (let i = 0; i < pieces.length; i++) {
      for (let j = i + 1; j < pieces.length; j++)
        expect(overlaps(pieces[i], pieces[j])).toBe(false);
    }
  };
  const readyOf = (keys: string[]) => (tile: ReliefTile) => keys.includes(tileKeyOf(tile));
  const wanted: ReliefTile[] = [
    { level: 0, tx: 86, ty: 52 },
    { level: 0, tx: 87, ty: 52 },
    { level: 0, tx: 86, ty: 53 },
    { level: 0, tx: 87, ty: 53 },
  ];

  it('draws ready tiles and borrows a coarser ancestor, clipped, for the missing ones', () => {
    const pieces = displayPieces(index, wanted, readyOf(['0/86_52', '1/43_26']));
    expect(pieces.map(({ tile }) => tileKeyOf(tile))).toEqual([
      '0/86_52',
      '1/43_26',
      '1/43_26',
      '1/43_26',
    ]);
    expect(pieces[1].rect).toEqual(tileRect(index, wanted[1]));
    expectDisjoint(pieces);
  });

  it('uses finer ready tiles when zooming out and nothing coarser is ready', () => {
    const coarse: ReliefTile[] = [{ level: 2, tx: 21, ty: 13 }];
    const pieces = displayPieces(
      index,
      coarse,
      readyOf(['1/42_26', '1/43_27', '0/84_52', '0/86_53']),
    );
    // 0/84_52 lies inside the ready 1/42_26 and is not drawn twice.
    expect(pieces.map(({ tile }) => tileKeyOf(tile)).sort()).toEqual([
      '0/86_53',
      '1/42_26',
      '1/43_27',
    ]);
    expectDisjoint(pieces);
  });

  it('draws nothing for a tile without any ready relative', () => {
    expect(displayPieces(index, wanted, () => false)).toEqual([]);
  });

  it('never stacks pieces, whatever is ready', () => {
    const all: string[] = [];
    for (const level of index.levels)
      for (const key of level.tiles) all.push(`${level.level}/${key}`);
    let seed = 7;
    for (let trial = 0; trial < 40; trial++) {
      const ready = all.filter(() => ((seed = (seed * 16807) % 2147483647) & 3) === 0);
      for (const level of [0, 1, 2]) {
        const view = tilesInRect(index, level, [4400000, 2640000, 4560000, 2740000]);
        expectDisjoint(displayPieces(index, view, readyOf(ready)));
      }
    }
  });
});

export type { ReliefIndex };
