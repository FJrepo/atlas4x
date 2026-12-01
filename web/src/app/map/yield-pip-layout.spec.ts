import {
  BADGE_MIN_HEX_PX,
  BoxIndex,
  LABEL_BAND,
  PIP_MIN_HEX_PX,
  badgeSize,
  boxInHex,
  clusterLayouts,
  clusterOffsets,
  clusterRows,
  insideHex,
  pipAlpha,
  pipSize,
  placeCluster,
  splitOffsets,
} from './yield-pip-layout';

describe('yield pip layout', () => {
  it('sizes pips and badges with the hex, within readable bounds', () => {
    expect(pipSize(PIP_MIN_HEX_PX)).toBe(9);
    expect(pipSize(56)).toBe(14);
    expect(pipSize(400)).toBe(20);
    expect(badgeSize(BADGE_MIN_HEX_PX)).toBe(14);
    expect(badgeSize(400)).toBe(22);
    expect(pipAlpha(PIP_MIN_HEX_PX - 1)).toBe(0);
    expect(pipAlpha(1000)).toBe(1);
  });

  it('arranges up to six tokens in at most two centred rows', () => {
    expect([1, 2, 3, 4, 5, 6].map((count) => clusterRows(count))).toEqual([
      [1],
      [2],
      [2, 1],
      [2, 2],
      [3, 2],
      [3, 3],
    ]);
    for (let count = 1; count <= 6; count++) {
      const offsets = clusterOffsets(count, 14);
      expect(offsets).toHaveLength(count);
      // Symmetric about the cluster centre on both axes.
      const xs = offsets.map(([x]) => x);
      const ys = [...new Set(offsets.map(([, y]) => y))];
      expect(Math.min(...xs) + Math.max(...xs)).toBeCloseTo(0);
      expect(Math.min(...ys) + Math.max(...ys)).toBeCloseTo(0);
    }
  });

  it('keeps the label band free in a split cluster', () => {
    const offsets = splitOffsets(3, 14);
    expect(offsets).toHaveLength(3);
    for (const [, y] of offsets) expect(Math.abs(y) - 7).toBeGreaterThanOrEqual(LABEL_BAND);
    expect(offsets.filter(([, y]) => y > 0)).toHaveLength(2);
  });

  it('only offers arrangements that stay inside the hex', () => {
    expect(insideHex(0, 0, 60)).toBe(true);
    expect(insideHex(29, 0, 60)).toBe(true);
    expect(insideHex(0, 34, 60)).toBe(true);
    expect(insideHex(29, 30, 60)).toBe(false);
    for (const zoom of [PIP_MIN_HEX_PX, 56, 90, 200]) {
      for (let count = 1; count <= 5; count++) {
        const layouts = clusterLayouts(count, pipSize(zoom), zoom);
        expect(layouts.length, `${count} pips at ${zoom} px`).toBeGreaterThan(0);
        for (const { box } of layouts) expect(boxInHex(box, zoom)).toBe(true);
      }
    }
    expect(clusterLayouts(6, badgeSize(BADGE_MIN_HEX_PX), BADGE_MIN_HEX_PX).length).toBeGreaterThan(
      0,
    );
  });

  it('places a cluster clear of obstacles or not at all', () => {
    const zoom = 90;
    const size = pipSize(zoom);
    const layouts = clusterLayouts(3, size, zoom);
    const area = { left: 0, top: 0, right: 1000, bottom: 1000 };
    const free = placeCluster(500, 500, layouts, area, () => false);
    expect(free?.layout).toBe(layouts[0]);
    // A label dot and text through the hex middle push the pips around them.
    const label = new BoxIndex([{ left: 490, right: 600, top: 490, bottom: 510 }]);
    const around = placeCluster(500, 500, layouts, area, (box) => label.hits(box));
    expect(around).not.toBeNull();
    expect(around!.rows.some((row) => label.hits(row))).toBe(false);
    // Nothing fits when the whole hex is covered, or when the hex is outside the area.
    const cover = new BoxIndex([{ left: 400, right: 600, top: 400, bottom: 600 }]);
    expect(placeCluster(500, 500, layouts, area, (box) => cover.hits(box))).toBeNull();
    expect(placeCluster(-100, 500, layouts, area, () => false)).toBeNull();
  });

  it('indexes boxes across bucket edges', () => {
    const boxes = [
      { left: 60, right: 70, top: 60, bottom: 70, id: 'a' },
      { left: 300, right: 310, top: 0, bottom: 10, id: 'b' },
    ];
    const index = new BoxIndex(boxes);
    expect(index.hits({ left: 65, right: 66, top: 65, bottom: 66 })).toBe(true);
    expect(index.hits({ left: 100, right: 200, top: 100, bottom: 200 })).toBe(false);
    expect(
      index
        .overlapping({ left: 0, right: 400, top: 0, bottom: 80 })
        .map(({ id }) => id)
        .sort(),
    ).toEqual(['a', 'b']);
  });
});
