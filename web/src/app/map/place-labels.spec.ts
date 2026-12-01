import { hasBannerChips } from './label-banner';
import { municipalityLabelMinZoom } from './place-labels';
import { describe, expect, it } from 'vitest';
import {
  intersectsLabelBox,
  labelBox,
  labelOffsets,
  overviewLabelClearance,
  placeLabels,
  placeTargetContains,
  placementBoxes,
  type LabelCandidate,
  type ScreenArea,
} from './place-labels';

const area = { left: 0, top: 0, right: 400, bottom: 200 };
const label = (name: string, x: number, y: number, width = 40, priority = false) => ({
  name,
  x,
  y,
  width,
  height: 16,
  radius: 3,
  priority,
});
const names = (placements: { label: { name: string } }[]) =>
  placements.map(({ label }) => label.name);
const overlaps = (a: ScreenArea, b: ScreenArea) =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

it('detects selection leaders that cross or touch a place label', () => {
  const box = { left: 5, top: 2, right: 10, bottom: 6 };
  expect(intersectsLabelBox(0, 4, 15, 4, box)).toBe(true);
  expect(intersectsLabelBox(8, 12, 8, 6, box)).toBe(true);
  expect(intersectsLabelBox(12, 10, 0, 0, box)).toBe(true);
  expect(intersectsLabelBox(0, 8, 15, 8, box)).toBe(false);
  expect(intersectsLabelBox(0, 1, 6, 12, box)).toBe(false);
  expect(intersectsLabelBox(0, 4, 4, 4, box)).toBe(false);
});

it('uses the banner and its visible dot as one place target', () => {
  const target = {
    id: 'graz',
    name: 'Graz',
    tile: 42,
    text: { left: 60, top: 30, right: 130, bottom: 50 },
    chips: [{ left: 70, top: 53, right: 96, bottom: 65 }],
    dot: { x: 53, y: 40, radius: 4 },
  };
  expect(placeTargetContains(target, 108, 40)).toBe(true);
  expect(placeTargetContains(target, 72, 40)).toBe(true);
  expect(placeTargetContains(target, 53, 43)).toBe(true);
  expect(placeTargetContains(target, 53, 45)).toBe(false);
  expect(placeTargetContains(target, 108, 51)).toBe(false);
  expect(placeTargetContains(target, 80, 59)).toBe(true);
  expect(placeTargetContains(target, 108, 59)).toBe(false);
});

describe('place labels beside their dots', () => {
  it('clears the entire dot with a close-zoom backplate on any side', () => {
    const backed = { ...label('Gmünd', 0, 0), backplate: true };
    for (const [x, y] of labelOffsets(backed)) {
      expect(
        overlaps(labelBox(x, y, backed.width, backed.height, 0), labelBox(0, 0, 6, 6, 0)),
      ).toBe(false);
    }
  });

  it('gives compact overview names more room without moving their dots', () => {
    const screen = { left: 0, top: 0, right: 390, bottom: 200 };
    const first = label('Bregenz', 100, 80, 62, true);
    const next = label('Feldkirch', 104, 104, 70);
    const textClearance = overviewLabelClearance(3.2, 390);
    const standard = placeLabels([first, next], screen, 2, 10);
    const spaced = placeLabels(
      [first, next].map((place) => ({ ...place, textClearance })),
      screen,
      2,
      10,
    );
    expect(names(spaced)).toEqual(names(standard));
    expect(spaced[0].label).toMatchObject({ x: 100, y: 80 });
    expect(spaced[1].label).toMatchObject({ x: 104, y: 104 });
    const [a, b] = spaced.map((placement) => placementBoxes(placement, 0)[0]);
    expect(
      Math.max(a.left - b.right, b.left - a.right, a.top - b.bottom, b.top - a.bottom),
    ).toBeGreaterThanOrEqual(textClearance);
    expect(overviewLabelClearance(3.2, 1600)).toBe(0);
    expect(overviewLabelClearance(90, 390)).toBe(0);
  });

  it('puts the text right of the dot by default and never over its own dot', () => {
    const [placement] = placeLabels([label('A', 100, 100)], area, 2, 10);
    expect(placement.textX).toBeGreaterThan(100);
    expect(placement.textY).toBe(100);
    const text = labelBox(placement.textX, placement.textY, 40, 16, 0);
    for (const [dx, dy] of labelOffsets(label('A', 0, 0))) {
      const glyphs = labelBox(dx, dy, 40 - 8, 16 - 8, 0); // without the halo padding
      expect(overlaps(glyphs, labelBox(0, 0, 6, 6, 0))).toBe(false);
    }
    expect(text.left).toBeGreaterThan(100 + 3);
  });

  it('round-3 anchor bug: a long name no longer covers the next town', () => {
    // At 1280 × 800 Klagenfurt am Wörthersee was centred on its tile and covered Villach, 50 px west.
    const wide = { left: 0, top: 0, right: 1280, bottom: 800 };
    const klagenfurt = label('Klagenfurt am Wörthersee', 831, 492, 222, true);
    const villach = label('Villach', 781, 499, 54, true);
    const placed = placeLabels([klagenfurt, villach], wide, 2, 10);
    expect(names(placed)).toEqual(['Klagenfurt am Wörthersee', 'Villach']);
    expect(placed[0].textX).toBeGreaterThan(klagenfurt.x);
  });

  it('round-3 anchor bug: St. Pölten fits between Linz and Wien', () => {
    // Centred labels with a 10 px gap per box left no room between Linz and Wien at 1280 × 800.
    const wide = { left: 0, top: 0, right: 1280, bottom: 800 };
    const wien = label('Wien', 1050, 206, 49, true);
    const linz = label('Linz', 816, 213, 41, true);
    const stPoelten = label('St. Pölten', 969, 213, 73, true);
    const kufstein = label('Kufstein', 577, 346, 65);
    expect(names(placeLabels([wien, linz, stPoelten, kufstein], wide, 2, 26))).toEqual([
      'Wien',
      'Linz',
      'St. Pölten',
      'Kufstein',
    ]);
  });

  it('keeps the priority order: an earlier label wins and later ones take another side', () => {
    const first = label('First', 100, 100);
    const second = label('Second', 150, 100);
    const placed = placeLabels([first, second], area, 2, 10);
    expect(names(placed)).toEqual(['First', 'Second']);
    const [a, b] = placed.map((placement) => placementBoxes(placement, 2));
    for (const box of a) for (const other of b) expect(overlaps(box, other)).toBe(false);
  });

  it('leaves at least a character between text boxes on the same row', () => {
    const first = { ...label('Lienz', 100, 100), rowGap: 9 };
    const next = { ...label('Nikolsdorf', 145, 100), rowGap: 9 };
    const [a, b] = placeLabels([first, next], area, 2, 10);
    expect(b).toBeDefined();
    const [left] = placementBoxes(a, 0);
    const [right] = placementBoxes(b, 0);
    if (left.top < right.bottom && right.top < left.bottom) {
      expect(Math.max(left.left - right.right, right.left - left.right)).toBeGreaterThanOrEqual(9);
    }
    expect([a.textX, a.textY, b.textX, b.textY]).not.toEqual([124, 100, 169, 100]);
  });

  it('drops a label only when every side collides, and stops at the budget', () => {
    const blocker = { left: 60, top: 60, right: 200, bottom: 140 };
    expect(names(placeLabels([label('Hidden', 100, 100)], area, 2, 10, [blocker]))).toEqual([]);
    const many = [label('A', 50, 50), label('B', 300, 50), label('C', 50, 150)];
    expect(names(placeLabels(many, area, 2, 2))).toEqual(['A', 'B']);
  });

  it('avoids water and the dots of more important later towns when another side is free', () => {
    const water = (text: ScreenArea) => (text.left > 100 ? 1 : 0);
    const [lake] = placeLabels([label('Eisenstadt', 100, 100)], area, 2, 10, [], water);
    expect(lake.textX).toBeLessThan(100);
    const dornbirn = label('Dornbirn', 100, 114, 70, true);
    const bregenz = label('Bregenz', 100, 100, 63, true);
    const placed = placeLabels([dornbirn, bregenz], area, 2, 10);
    expect(names(placed)).toEqual(['Dornbirn', 'Bregenz']);
  });

  it('skips labels whose boxes leave the area', () => {
    const edge: LabelCandidate = label('Edge', 2, 2);
    expect(placeLabels([edge], { left: 0, top: 0, right: 30, bottom: 30 }, 2, 10)).toEqual([]);
  });
});

it('keeps regional priority and staggers village labels by population', () => {
  const zoom = (population: number, tier = 6, landmark = false) =>
    municipalityLabelMinZoom({ tier, overview: false, population, landmark });
  expect(municipalityLabelMinZoom({ tier: 2, overview: true, population: 132_000 })).toBe(0);
  expect(zoom(900, 3)).toBeLessThan(24);
  expect(zoom(8_000)).toBeLessThan(40);
  expect(zoom(3_000)).toBeGreaterThan(50);
  expect(zoom(900)).toBeGreaterThan(70);
  expect(zoom(900, 6, true)).toBeLessThan(zoom(900));
  expect(zoom(0)).toBeLessThan(100);
  expect([1, 2, 3, 4, 5, 6].filter(hasBannerChips)).toEqual([1, 2]);
});

it('tries a compact footprint at the same dot before placing lower-priority labels', () => {
  const wide = { x: 50, y: 50, width: 110, height: 22, radius: 3 };
  const compact = { ...wide, width: 32, height: 14 };
  const placements = placeLabels(
    [wide],
    { left: 0, top: 0, right: 100, bottom: 100 },
    2,
    1,
    [],
    () => 0,
    () => compact,
  );
  expect(placements.map((p) => p.label)).toEqual([compact]);
});
