import { expect, it } from 'vitest';
import { RADIUS, WIDTH } from '../core/grid/grid';
import { coverageBounds, mapFit, revealOffset } from './map-fit';

it('includes whole full-coverage hexes and excludes fog-only tiles from fit bounds', () => {
  const tiles = { q: Int32Array.of(0, 6, 1), r: Int32Array.of(0, 6, 2) };
  expect(coverageBounds(tiles, [false, true, false])).toEqual([-2500, -RADIUS, 12500, 4 * RADIUS]);
  expect(coverageBounds(tiles, [true, true, true])).toBeUndefined();
});

it('shrinks a centred fit only as far as an intersecting control', () => {
  const area = { left: 0, top: 0, right: 1280, bottom: 800 };
  const controls = { left: 1230, top: 0, right: 1280, bottom: 150 };
  const legend = { left: 0, top: 550, right: 270, bottom: 800 };
  const wide = mapFit(area, [controls, legend], 200, 50);
  expect(wide).toEqual({ area, zoom: 6 });
  const tall = mapFit(area, [controls, legend], 100, 150);
  expect(tall).toEqual(mapFit(area, [], 100, 150));
});

it('keeps the width-limited phone fit when controls are clear of the map', () => {
  const area = { left: 0, top: 0, right: 400, bottom: 900 };
  const legend = { left: 0, top: 690, right: 400, bottom: 900 };
  const tools = { left: 240, top: 0, right: 400, bottom: 42 };
  const fit = mapFit(area, [tools, legend], 200, 50);
  expect(fit.area).toEqual(area);
  expect(fit.zoom).toBeCloseTo(1.85);
});

it('fits past an overlay in the empty corner of the coverage', () => {
  const area = { left: 0, top: 0, right: 400, bottom: 400 };
  const corner = { left: 0, top: 300, right: 100, bottom: 400 };
  const height = 2 + (2 * RADIUS) / WIDTH;
  expect(
    mapFit(area, [corner], 3, height, [
      [-1, -1],
      [1, 1],
    ]),
  ).toEqual(mapFit(area, [], 3, height));
  expect(mapFit(area, [corner], 3, height).zoom).toBeLessThan(mapFit(area, [], 3, height).zoom);
});

it('fits past a legend corner until it reaches the sloping hex edge', () => {
  const area = { left: 0, top: 0, right: 100, bottom: 100 };
  const legend = { left: 80, top: 10, right: 95, bottom: 20 };
  const height = (2 * RADIUS) / WIDTH;
  const centres = [[0, 0]] as const;
  expect(mapFit(area, [legend], 1, height, centres)).toEqual(mapFit(area, [], 1, height));
  const overlapping = { ...legend, left: 77 };
  const fit = mapFit(area, [overlapping], 1, height, centres);
  expect(fit.area).toEqual(area);
  expect(fit.zoom).toBeCloseTo(27 + 30 * Math.sqrt(3));
});

it('finds the nearest clear side of a floating inspector and keeps clear tiles steady', () => {
  const area = { left: 0, top: 60, right: 1000, bottom: 750 };
  const inspector = { left: 600, top: 60, right: 1000, bottom: 480 };
  expect(revealOffset([800, 520], 20, area, [inspector])).toEqual([0, 0]);
  expect(revealOffset([630, 300], 20, area, [inspector])).toEqual([-45, 0]);
  const [dx, dy] = revealOffset([800, 470], 20, area, [inspector]);
  expect(dx).toBe(0);
  expect(dy).toBeCloseTo(15 + (20 * RADIUS) / WIDTH);
});

it('allows the hex below a short drawer while keeping the sprite in the label area', () => {
  const area = { left: 0, top: 0, right: 200, bottom: 200 };
  const inspector = { left: 100, top: 0, right: 200, bottom: 90 };
  const landmark = {
    area: { ...area, right: 100 },
    footprint: { left: -80, top: -35, right: -60, bottom: -15 },
  };
  expect(revealOffset([150, 120], 10, area, [inspector], landmark)).toEqual([0, 0]);
  expect(revealOffset([180, 120], 10, area, [inspector], landmark)).toEqual([-20, 0]);
});

it('keeps both the hex and its displaced sprite steady beside a control between them', () => {
  const area = { left: 0, top: 0, right: 200, bottom: 200 };
  const legend = { left: 62, top: 90, right: 90, bottom: 108 };
  const landmark = { area, footprint: { left: -50, top: -40, right: -30, bottom: -20 } };
  expect(revealOffset([110, 100], 10, area, [legend], landmark)).toEqual([0, 0]);
});
