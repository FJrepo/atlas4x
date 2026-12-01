import {
  forcedSelection,
  atlasSize,
  landmarkBox,
  landmarkHeight,
  landmarkOffsets,
  MAX_SPRITE_HEIGHT,
  MIN_SPRITE_HEIGHT,
  placeLandmarks,
  placeNames,
  tierVisible,
  type LandmarkCandidate,
} from './landmark-layout';

const AREA = { left: 0, top: 0, right: 1000, bottom: 800 };

function sprite(x: number, y: number, extra: Partial<LandmarkCandidate> = {}): LandmarkCandidate {
  // A 60 × 50 sprite whose ground centre is at (30, 40) in the sprite.
  return { x, y, width: 60, height: 50, anchorX: 30, anchorY: 40, ...extra };
}

describe('landmark visibility and size', () => {
  it('shows tier 1 always and lower tiers from their zoom thresholds', () => {
    expect(tierVisible(1, 2)).toBe(true);
    expect(tierVisible(2, 10)).toBe(false);
    expect(tierVisible(2, 18)).toBe(true);
    expect(tierVisible(3, 39)).toBe(false);
    expect(tierVisible(3, 40)).toBe(true);
    expect(tierVisible(3, 90, 100)).toBe(false);
    expect(tierVisible(3, 100, 100)).toBe(true);
  });

  it('grows with the hexes within bounds, smaller for lower tiers, larger for wide footprints', () => {
    const zooms = [1, 3.2, 10.6, 20, 48, 80, 150, 400];
    const heights = zooms.map((zoom) => landmarkHeight(zoom, 1));
    heights
      .slice(1)
      .forEach((height, index) => expect(height).toBeGreaterThanOrEqual(heights[index]));
    expect(Math.min(...heights)).toBe(MIN_SPRITE_HEIGHT);
    expect(Math.max(...heights)).toBe(MAX_SPRITE_HEIGHT);
    expect(landmarkHeight(10.6, 1)).toBeGreaterThanOrEqual(40);
    expect(landmarkHeight(48, 2)).toBeLessThan(landmarkHeight(48, 1));
    expect(landmarkHeight(48, 3)).toBeLessThan(landmarkHeight(48, 2));
    expect(landmarkHeight(48, 1, 3)).toBeGreaterThan(landmarkHeight(48, 1));
  });

  it('switches to the 160 px atlas above 72 device pixels', () => {
    expect(atlasSize(40, 1)).toBe(64);
    expect(atlasSize(40, 2)).toBe(160);
    expect(atlasSize(72, 1)).toBe(64);
    expect(atlasSize(73, 1)).toBe(160);
  });

  it('keeps close-zoom wonders within 92 CSS pixels, including the largest footprints', () => {
    expect(landmarkHeight(120, 1)).toBe(80);
    expect(landmarkHeight(240, 1, 3)).toBe(92);
    expect(landmarkHeight(3.2, 1)).toBe(24);
  });
});

describe('placeLandmarks', () => {
  it('keeps a visible sprite ahead of a new one in the same tier when only one fits', () => {
    const newcomer = sprite(27, 43, { tier: 1 });
    const previous = sprite(27, 43, { tier: 1, retained: true });
    const area = { left: 0, top: 0, right: 54, bottom: 55 };
    expect(
      placeLandmarks([newcomer, previous], area, []).map(({ candidate }) => candidate),
    ).toEqual([previous]);
  });

  it('puts the anchor pixel on the site when the place is free', () => {
    const [placed] = placeLandmarks([sprite(500, 400)], AREA, []);
    expect(placed).toMatchObject({ x: 500, y: 400, leader: false, displaced: [] });
    // The sprite spans 470–530 × 360–410; the box is its opaque core.
    expect(placed.box).toEqual(landmarkBox(sprite(500, 400), 500, 400));
    expect(placed.box.left).toBeGreaterThan(470);
    expect(placed.box.right).toBeLessThan(530);
    expect(placed.box.top).toBeGreaterThan(360);
    expect(placed.box.bottom).toBeLessThan(410);
    expect(placed.box.left < 500 && placed.box.right > 500).toBe(true);
  });

  it('offsets a sprite around a label at its site, with a leader when it moves far', () => {
    const label = { left: 480, top: 370, right: 600, bottom: 420 };
    const [placed] = placeLandmarks([sprite(500, 400)], AREA, [label]);
    expect(placed).toBeDefined();
    expect(placed.box.bottom <= label.top || placed.box.right <= label.left).toBe(true);
    expect(placed.leader).toBe(true);
    const near = placeLandmarks([sprite(500, 400)], AREA, [
      { left: 525, top: 380, right: 600, bottom: 420 },
    ]);
    expect(near[0].leader).toBe(false);
  });

  it('yields when no offset is free and keeps earlier sprites in front of later ones', () => {
    const wall = { left: 0, top: 0, right: 1000, bottom: 800 };
    expect(placeLandmarks([sprite(500, 400)], AREA, [wall])).toEqual([]);
    const placed = placeLandmarks([sprite(500, 400), sprite(505, 402), sprite(800, 400)], AREA, []);
    // The second site lies under the first sprite, so it yields instead of pointing into it.
    expect(placed.map(({ candidate }) => candidate.x)).toEqual([500, 800]);
  });

  it('stays inside the area', () => {
    const [placed] = placeLandmarks([sprite(5, 400)], AREA, []);
    expect(placed.box.left).toBeGreaterThanOrEqual(AREA.left);
    expect(placed.x).toBeGreaterThan(5);
  });

  it('lets important landmarks displace minor village labels, but not towns', () => {
    const village = { id: 'village', boxes: [{ left: 470, top: 360, right: 530, bottom: 410 }] };
    const blocked = { left: 0, top: 0, right: 1000, bottom: 340 };
    const others = [
      { left: 0, top: 340, right: 440, bottom: 800 },
      { left: 560, top: 340, right: 1000, bottom: 800 },
      { left: 440, top: 430, right: 560, bottom: 800 },
    ];
    const minor = placeLandmarks([sprite(500, 400)], AREA, [blocked, ...others], 2, [village]);
    expect(minor).toEqual([]);
    const major = placeLandmarks(
      [sprite(500, 400, { displace: true })],
      AREA,
      [blocked, ...others],
      2,
      [village],
    );
    expect(major[0].displaced).toEqual(['village']);
  });

  it('keeps the selected landmark on its site even where it collides', () => {
    const wall = { left: 0, top: 0, right: 1000, bottom: 800 };
    const [placed] = placeLandmarks([sprite(300, 300), sprite(500, 400, { forced: true })], AREA, [
      wall,
    ]);
    expect(placed).toMatchObject({ x: 500, y: 400, leader: false });
  });

  it('reserves a selected sprite’s previous offset ahead of ordinary sprites even over a label', () => {
    const selected = sprite(500, 400, { selected: true, previous: [30, -30] });
    const other = sprite(530, 370);
    const forced = sprite(100, 100, { forced: true });
    const label = { left: 520, top: 345, right: 540, bottom: 365 };
    const placed = placeLandmarks([other, selected, forced], AREA, [label]);

    expect(placed.map(({ candidate }) => candidate)).toEqual([forced, selected]);
    expect(placed[1]).toMatchObject({ x: 530, y: 370, leader: true });
  });

  it('uses normal placement when the selected sprite’s previous offset crosses the area edge', () => {
    const other = sprite(890, 400);
    const selected = sprite(960, 400, { selected: true, previous: [35, -30] });
    const placed = placeLandmarks([other, selected], AREA, []);

    expect(placed.map(({ candidate }) => candidate)).toEqual([other, selected]);
    expect(placed[1]).toMatchObject({ x: 960, y: 400, leader: false });
  });

  it('tries the site first and then rings of growing radius', () => {
    const offsets = landmarkOffsets({ width: 60, height: 50 });
    expect(offsets[0]).toEqual([0, 0]);
    const distances = offsets.map(([x, y]) => Math.hypot(x, y));
    distances
      .slice(1)
      .forEach((distance, index) =>
        expect(distance).toBeGreaterThanOrEqual(distances[index] - 1e-9),
      );
    // Up comes first in each ring: the sprite stands above its site.
    expect(offsets[1][0]).toBeCloseTo(0);
    expect(offsets[1][1]).toBeLessThan(0);
  });
});

describe('placeNames', () => {
  it('centres a park name on its point, moves it above or below, or drops it', () => {
    const name = { x: 500, y: 400, width: 120, height: 20 };
    expect(placeNames([name], AREA, [])[0]).toMatchObject({ x: 500, y: 400 });
    const label = { left: 450, top: 395, right: 550, bottom: 410 };
    expect(placeNames([name], AREA, [label])[0].y).toBe(380);
    const wall = { left: 0, top: 0, right: 1000, bottom: 800 };
    expect(placeNames([name], AREA, [wall])).toEqual([]);
  });
});

describe('forcedSelection', () => {
  it('leaves the previous offset available for a selected landmark already on the map', () => {
    const sticky = new Set<string>();
    expect(forcedSelection('melk', true, true, sticky)).toBe(false);
    expect(sticky.size).toBe(0);
  });

  it('forces a selected landmark that was not shown, and keeps forcing it while selected', () => {
    const sticky = new Set<string>();
    expect(forcedSelection('lurgrotte', true, false, sticky)).toBe(true);
    // Next layout: it is shown now, but stays forced so it cannot yield and flicker.
    expect(forcedSelection('lurgrotte', true, true, sticky)).toBe(true);
  });

  it('never forces an unselected landmark', () => {
    const sticky = new Set<string>(['melk']);
    expect(forcedSelection('melk', false, false, sticky)).toBe(false);
  });
});

describe('placeLandmarks keeps previous spots', () => {
  const area = { left: 0, top: 0, right: 1000, bottom: 1000 };
  const sprite = (
    x: number,
    y: number,
    previous?: readonly [number, number],
  ): LandmarkCandidate => ({
    x,
    y,
    width: 40,
    height: 40,
    anchorX: 20,
    anchorY: 36,
    previous,
  });

  it('keeps a free previous offset instead of returning to the site', () => {
    const [placed] = placeLandmarks([sprite(500, 500, [30, -20])], area, []);
    expect([placed.x - 500, placed.y - 500]).toEqual([30, -20]);
  });

  it('looks for a new spot when the previous one is taken', () => {
    const blocker = { left: 500, top: 440, right: 600, bottom: 500 };
    const [placed] = placeLandmarks([sprite(500, 500, [30, -20])], area, [blocker]);
    expect([placed.x - 500, placed.y - 500]).not.toEqual([30, -20]);
  });
});

describe('landmarkOffsets with a previous direction', () => {
  it('tries the site first, then the ring directions closest to the previous side', () => {
    const [site, first] = landmarkOffsets({ width: 40, height: 40, direction: [-1, 0] });
    expect(site).toEqual([0, 0]);
    expect(first[0]).toBeLessThan(0);
    expect(Math.abs(first[1])).toBeLessThanOrEqual(Math.abs(first[0]));
  });

  it('keeps the default order without a direction', () => {
    expect(landmarkOffsets({ width: 40, height: 40 })).toEqual(
      landmarkOffsets({ width: 40, height: 40 }),
    );
  });
});

it('respects the site constraint even when retaining a selected sprite across zoom', () => {
  const [placed] = placeLandmarks(
    [
      sprite(500, 400, {
        maxDisplacement: 28,
        accepts: (x, y) => x < 500 && Math.hypot(x - 500, y - 400) <= 28.001,
        previous: [20, 0],
        selected: true,
        fallbackAtSite: 'keep',
      }),
    ],
    AREA,
    [],
  );
  expect(placed.x).toBeLessThan(500);
  expect(Math.hypot(placed.x - 500, placed.y - 400)).toBeLessThanOrEqual(28);
  expect(placed.leader).toBe(true);
  expect(placed.candidate.height).toBe(50);
});

it('keeps the true site when every short displacement is blocked', () => {
  const [placed] = placeLandmarks(
    [
      sprite(500, 400, {
        maxDisplacement: 28,
        accepts: () => false,
        previous: [16, 0],
        fallbackAtSite: 'keep',
      }),
    ],
    AREA,
    [],
  );
  expect(placed).toMatchObject({ x: 500, y: 400, leader: false });
});
