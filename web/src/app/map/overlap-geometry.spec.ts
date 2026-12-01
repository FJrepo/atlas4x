import {
  barrierFree,
  BarrierIndex,
  bounds,
  polygonTouchesBox,
  transverseCrossing,
} from './overlap-geometry';

it('rejects crossing either barrier, including a bend or a point exactly on the barrier', () => {
  const index = new BarrierIndex();
  index.add(new Float64Array([0, -1, 0, 0, 0, 0, 0.3, 1]), 0.07, true);
  index.add(new Float64Array([-1, 0.4, 1, 0.4]), 0.027, false);
  const nearby = [...index.in(bounds([-0.6, -0.6], [0.6, 0.6]))];
  expect(nearby).toHaveLength(3);
  expect(barrierFree([-0.3, -0.2], [-0.1, 0.2], nearby)).toBe(true);
  expect(barrierFree([-0.3, 0], [0.3, 0], nearby)).toBe(false);
  expect(barrierFree([-0.3, 0], [-0.3, 0.6], nearby)).toBe(false);
  expect(barrierFree([0, 0], [0, -0.3], nearby)).toBe(false);
});

it('puts casing on transverse river crossings without treating a parallel run as a crossing', () => {
  const river = { a: [0, 0], b: [1, 0] } as const;
  expect(transverseCrossing(river, { a: [0.5, -1], b: [0.5, 1] }, 0.35)).toEqual({
    t: 0.5,
    sin: 1,
  });
  expect(transverseCrossing(river, { a: [0, -0.1], b: [1, 0.1] }, 0.35)).toBeNull();
  expect(transverseCrossing(river, { a: [0.5, 0.1], b: [0.5, 1] }, 0.35)).toBeNull();
});

it('uses the roof hull and the whole padded box, including corners and contained boxes', () => {
  const hull = [
    [0, -1],
    [1, 0],
    [0, 1],
    [-1, 0],
  ] as const;
  expect(polygonTouchesBox(hull, { left: 0.75, top: 0.75, right: 1.1, bottom: 1.1 })).toBe(false);
  expect(polygonTouchesBox(hull, { left: 0.4, top: 0.4, right: 0.8, bottom: 0.8 })).toBe(true);
  expect(polygonTouchesBox(hull, { left: 0.1, top: 0.1, right: 0.2, bottom: 0.2 })).toBe(true);
});
