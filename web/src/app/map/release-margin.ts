import { Geometry, GlProgram, Mesh, Shader, Texture, UniformGroup } from 'pixi.js';
import { center, neighbours, tileKey, vertices, type Axial } from '../core/grid/grid';
import type { TileIndex } from '../core/release/release';
import type { MapTheme } from './map-theme';
import { rgb } from './palette';
import { mapPoint } from './camera-transform';

interface MarginCell extends Axial {
  // Signed distance in hex widths from the last tile edge. Negative is inside the release.
  distance: number;
}

const FADE_WIDTH = 7;
// The last ring carries the interpolation up to the point where opacity reaches zero.
const MARGIN_RINGS = FADE_WIDTH + 1;
const adjacentOffsets = neighbours(0, 0);
const vertexOffsets = vertices(0, 0);
const CORNER_X = [0, 1, 1, 0, -1, -1];
const CORNER_Y = [2, 1, -1, -2, -1, 1];

export function marginGeometry(
  { q, r, byKey }: Pick<TileIndex, 'q' | 'r' | 'byKey'>,
  fog: readonly boolean[],
): Geometry {
  const cells = new Map<string, MarginCell>();
  const inside = new Map<string, MarginCell>();
  const outside = new Map<string, MarginCell>();
  for (let i = 0; i < q.length; i++) {
    for (const offset of adjacentOffsets) {
      const x = q[i] + offset.q;
      const y = r[i] + offset.r;
      const adjacent = tileKey(x, y);
      if (byKey.has(adjacent)) continue;
      outside.set(adjacent, { q: x, r: y, distance: 0.5 });
      if (fog[i]) inside.set(tileKey(q[i], r[i]), { q: q[i], r: r[i], distance: -0.5 });
    }
  }

  // Flood out from every exposed side, including holes and detached components.
  const addRings = (ring: Map<string, MarginCell>, sign: number) => {
    for (let depth = 1; depth <= MARGIN_RINGS && ring.size; depth++) {
      const next = new Map<string, MarginCell>();
      for (const [key, cell] of ring) cells.set(key, cell);
      if (depth === MARGIN_RINGS) break;
      for (const cell of ring.values()) {
        for (const offset of adjacentOffsets) {
          const q = cell.q + offset.q;
          const r = cell.r + offset.r;
          const key = tileKey(q, r);
          if (cells.has(key) || next.has(key)) continue;
          const tile = byKey.get(key);
          if (sign > 0 ? tile === undefined : tile !== undefined && fog[tile]) {
            next.set(key, { q, r, distance: sign * (depth + 0.5) });
          }
        }
      }
      ring = next;
    }
  };
  addRings(outside, 1);
  addRings(inside, -1);

  const positions: number[] = [];
  const distances: number[] = [];
  const indices: number[] = [];
  const corners = new Map<string, number>();
  const neighbourDistances = new Float64Array(6);
  const covered = new Uint8Array(6);
  const rim = new Uint32Array(6);
  for (const cell of cells.values()) {
    const base = distances.length;
    for (let k = 0; k < adjacentOffsets.length; k++) {
      const offset = adjacentOffsets[k];
      const key = tileKey(cell.q + offset.q, cell.r + offset.r);
      const tile = byKey.get(key);
      covered[k] = Number(tile !== undefined && !fog[tile]);
      neighbourDistances[k] =
        cells.get(key)?.distance ?? (tile === undefined ? 1 : -1) * (MARGIN_RINGS + 0.5);
    }
    const [cx, cy] = center(cell.q, cell.r);
    positions.push(...mapPoint(cx, cy));
    distances.push(cell.distance);
    for (let k = 0; k < rim.length; k++) {
      // Canonical integer coordinates in units of half a hex width and half a radius.
      const key = tileKey(2 * cell.q + cell.r + CORNER_X[k], 3 * cell.r + CORNER_Y[k]);
      const existing = corners.get(key);
      if (existing !== undefined) {
        rim[k] = existing;
        continue;
      }

      // Neighbours are E, NE, NW, W, SW, SE. The north vertex touches NE and NW.
      const a = (7 - k) % 6,
        b = (8 - k) % 6;
      const d = cell.distance;
      const releaseEdge = d * neighbourDistances[a] < 0 || d * neighbourDistances[b] < 0;
      const shared = releaseEdge ? 0 : (d + neighbourDistances[a] + neighbourDistances[b]) / 3;
      rim[k] = distances.length;
      corners.set(key, rim[k]);
      const [dx, dy] = vertexOffsets[k];
      positions.push(...mapPoint(cx + dx, cy + dy));
      // Ease back into the original ground wherever the fog belt meets covered tiles.
      distances.push(!releaseEdge && (covered[a] || covered[b]) ? -FADE_WIDTH : shared);
    }
    for (let k = 0; k < rim.length; k++) indices.push(base, rim[k], rim[(k + 1) % rim.length]);
  }
  return new Geometry({
    attributes: {
      aPosition: { buffer: new Float32Array(positions), format: 'float32x2' },
      aDistance: { buffer: new Float32Array(distances), format: 'float32' },
    },
    indexBuffer: distances.length <= 65536 ? new Uint16Array(indices) : new Uint32Array(indices),
  });
}

const vertex = /* glsl */ `
in vec2 aPosition;
in float aDistance;
uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform mat3 uTransformMatrix;
out vec2 vWorld;
out float vDistance;
void main() {
  vWorld = aPosition;
  vDistance = aDistance;
  gl_Position = vec4((uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix * vec3(aPosition, 1.)).xy, 0., 1.);
}`;

const fragment = /* glsl */ `
in vec2 vWorld;
in float vDistance;
uniform vec3 uGround;
uniform vec4 uGrid;
uniform float uFeather;
out vec4 finalColor;

void main() {
  // Keep the first two outer rings close to full strength. On the fog side, the
  // same tint softens the clipped line ends as it approaches the exposed edge.
  float start = vDistance < 0. ? 0. : 1.;
  float alpha = 1. - smoothstep(start, ${FADE_WIDTH.toFixed(1)}, abs(vDistance));
  if (alpha <= 0.) discard;
  const vec2 period = vec2(1., 1.73205081);
  vec2 a = mod(vWorld + period * .5, period) - period * .5;
  vec2 b = mod(vWorld, period) - period * .5;
  vec2 p = abs(dot(a,a) < dot(b,b) ? a : b);
  float edge = .5 - max(p.x, dot(p, vec2(.5, .8660254)));
  float grid = (1. - smoothstep(0., uFeather, edge)) * uGrid.a;
  // World-locked broad and fine pigment break up the repeat without a terrain atlas.
  float pigment = .012 * sin(vWorld.x*3.1 + sin(vWorld.y*2.3)) * cos(vWorld.y*3.8)
                + .006 * sin(dot(vWorld, vec2(14.3, 11.7))) * cos(vWorld.x*12.1);
  vec3 color = mix(uGround + pigment, uGrid.rgb, grid);
  finalColor = vec4(color * alpha, alpha);
}`;

export function marginShader() {
  const uniforms = new UniformGroup({
    uFeather: { value: 0.02, type: 'f32' },
    uGround: { value: new Float32Array(3), type: 'vec3<f32>' },
    uGrid: { value: new Float32Array(4), type: 'vec4<f32>' },
  });
  const shader = new Shader({
    glProgram: GlProgram.from({
      name: 'release-margin',
      vertex,
      fragment,
      preferredFragmentPrecision: 'highp',
    }),
    resources: { marginUniforms: uniforms },
  });
  return { shader, uniforms };
}

export function releaseMargin(
  tiles: TileIndex,
  fog: readonly boolean[],
  { shader, uniforms }: ReturnType<typeof marginShader>,
) {
  const mesh = new Mesh({
    geometry: marginGeometry(tiles, fog),
    shader,
    texture: Texture.WHITE,
    eventMode: 'none',
  });
  return {
    mesh,
    setScale(pixelsPerHex: number) {
      uniforms.uniforms.uFeather = Math.max(0.017, Math.min(0.14, 1 / pixelsPerHex));
    },
    palette(fill: number[], theme: MapTheme) {
      uniforms.uniforms.uGround.set(fill.map((c) => c / 255));
      uniforms.uniforms.uGrid.set([
        ...rgb(theme.outline.color).map((c) => c / 255),
        theme.outline.alpha * 0.55,
      ]);
    },
    destroy() {
      const { geometry } = mesh;
      mesh.destroy();
      geometry.destroy(true);
    },
  };
}
