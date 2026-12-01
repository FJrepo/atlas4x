import { expect, it } from 'vitest';
import { hexAt, WIDTH } from '../core/grid/grid';
import { clipLineGeometry, LineCoverage } from './line-clip';
import { lineGeometry } from './line-geometry';

it('clips a stroke that leaves and re-enters the release, including both outside ends', () => {
  const coverage = new LineCoverage(Int32Array.of(0, 2), Int32Array.of(0, 0));
  const line = lineGeometry(
    [
      {
        class: 1,
        coords: [
          [-WIDTH, 0],
          [3 * WIDTH, 0],
        ],
      },
    ],
    0.1,
  );
  const { positions, indices, batches } = clipLineGeometry(line, coverage);
  const hit = new Set<number>();
  let area = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = indices.subarray(i, i + 3);
    const xs = [a, b, c].map((k) => positions[2 * k]);
    const ys = [a, b, c].map((k) => positions[2 * k + 1]);
    const { q, r } = hexAt(
      ((xs[0] + xs[1] + xs[2]) * WIDTH) / 3,
      (-(ys[0] + ys[1] + ys[2]) * WIDTH) / 3,
    );
    expect(r).toBe(0);
    expect(q).toBeOneOf([0, 2]);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(q - 0.5);
    expect(Math.max(...xs)).toBeLessThanOrEqual(q + 0.5);
    hit.add(q);
    area += Math.abs((xs[1] - xs[0]) * (ys[2] - ys[0]) - (xs[2] - xs[0]) * (ys[1] - ys[0])) / 2;
  }
  expect(hit).toEqual(new Set([0, 2]));
  expect(area).toBeCloseTo(0.2);
  expect(batches).toMatchObject([{ start: 0, end: indices.length }]);
});

it('clips the outside half of a thick edge-parallel stroke and removes strokes in corner gaps', () => {
  const coverage = new LineCoverage(Int32Array.of(0), Int32Array.of(0));
  const boundary = lineGeometry(
    [
      {
        class: 1,
        coords: [
          [WIDTH * 0.49, -WIDTH * 0.1],
          [WIDTH * 0.49, WIDTH * 0.1],
        ],
      },
    ],
    0.08,
  );
  const { indices, positions } = clipLineGeometry(boundary, coverage);
  expect(indices.length).toBeGreaterThan(0);
  expect(Math.max(...Array.from(indices, (id) => positions[2 * id]))).toBe(0.5);

  const gap = lineGeometry(
    [
      {
        class: 1,
        coords: [
          [WIDTH * 0.48, WIDTH * 0.5],
          [WIDTH * 0.49, WIDTH * 0.5],
        ],
      },
    ],
    0.01,
  );
  expect(clipLineGeometry(gap, coverage).indices).toHaveLength(0);
});
