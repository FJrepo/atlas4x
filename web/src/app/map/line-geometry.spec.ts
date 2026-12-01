import { lineFeaturesInWindow, lineGeometry } from './line-geometry';

it('builds segment quads and a bevel at the bend while skipping repeated points', () => {
  const { positions, indices, batches } = lineGeometry(
    [
      {
        class: 1,
        coords: [
          [0, 0],
          [5_000, 0],
          [5_000, 0],
          [5_000, -5_000],
        ],
      },
    ],
    0.5,
  );
  expect(positions).toBeInstanceOf(Float32Array);
  expect(indices).toBeInstanceOf(Uint32Array);
  expect(positions).toHaveLength(18);
  expect(Array.from(indices.slice(-3))).toEqual([3, 5, 8]);
  expect(batches).toEqual([
    { start: 0, end: 15, left: -0.25, top: -0.25, right: 1.25, bottom: 1.25 },
  ]);
});

it('uses matching butt corners at an interpolated cut on a diagonal', () => {
  const start = [-4000, -1000] as const;
  const cut = [-1250, 375] as const;
  const end = [4000, 3000] as const;
  const before = lineGeometry([{ class: 1, coords: [start, cut] }], 0.072);
  const after = lineGeometry([{ class: 1, coords: [cut, end] }], 0.072);
  expect(before.positions.slice(4)).toEqual(after.positions.slice(0, 4));
  expect(before.indices.length + after.indices.length).toBe(12);
});

it.each([5000, -5000])('reproduces the uncut bevel once at a source vertex (%s)', (northing) => {
  const start = [-4000, 0] as const;
  const seam = [-1250, 0] as const;
  const end = [0, northing] as const;
  const before = lineGeometry([{ class: 1, coords: [start, seam] }], 0.5);
  const outgoing = lineGeometry([{ class: 1, coords: [seam, end], previous: start }], 0.5);
  const uncut = lineGeometry([{ class: 1, coords: [start, seam, end] }], 0.5);
  const vertices = ({ positions, indices }: ReturnType<typeof lineGeometry>) =>
    Array.from(indices, (i) => [positions[2 * i], positions[2 * i + 1]]);
  expect(before.indices).toHaveLength(6);
  expect(outgoing.indices).toHaveLength(9);
  expect([...vertices(before), ...vertices(outgoing)]).toEqual(vertices(uncut));
});

it('preserves whole in-window segments and their incoming direction when tessellation is limited', () => {
  const feature = {
    class: 1,
    coords: [
      [-10_000, 0],
      [-8_000, 0],
      [-2_000, 0],
      [0, 1000],
      [5000, 1000],
    ],
  } as Parameters<typeof lineFeaturesInWindow>[0][number];
  const [clipped] = [...lineFeaturesInWindow([feature], [-1_000, -500, 500, 2000], 0.072)];
  expect(clipped.coords).toEqual(feature.coords.slice(2));
  expect(clipped.previous).toBe(feature.coords[1]);
});

it('exports signed stroke offsets that resize a bevel around its original centre line', () => {
  const mesh = lineGeometry(
    [
      {
        class: 1,
        previous: [-5000, 0],
        coords: [
          [0, 0],
          [0, -5000],
        ],
      },
    ],
    0.25,
    Infinity,
    true,
  );
  const points = Array.from({ length: mesh.positions.length / 2 }, (_, vertex) => {
    const [dx, dy] = mesh.stroke!.subarray(vertex * 3, vertex * 3 + 3);
    return [mesh.positions[vertex * 2] - dx + 0, mesh.positions[vertex * 2 + 1] - dy + 0];
  });
  expect(points).toEqual([
    [0, 0],
    [0, 0],
    [0, 1],
    [0, 1],
    [0, 0],
    [0, 0],
  ]);
});
