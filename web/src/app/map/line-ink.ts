import { Buffer, BufferImageSource, BufferUsage, GlProgram, Shader, UniformGroup } from 'pixi.js';
import { ROW_SPACING, WIDTH } from '../core/grid/grid';
import type { TileIndex } from '../core/release/release';
import type { Geometry } from 'pixi.js';

const VERTEX = /* glsl */ `
in vec2 aPosition;
in vec3 aStroke;
out vec2 vHex;
out float vStroke;
uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform mat3 uTransformMatrix;
uniform vec4 uMaskRect;
uniform vec3 uInk;

void main() {
  vec2 pos = aPosition + aStroke.xy * (uInk.x - 1.0);
  float r = -pos.y * ${(WIDTH / ROW_SPACING).toFixed(9)};
  vHex = vec2(pos.x - 0.5 * r, r) - uMaskRect.xy;
  vStroke = aStroke.z;
  gl_Position = vec4((uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix * vec3(pos, 1.0)).xy, 0.0, 1.0);
}
`;

const FRAGMENT = /* glsl */ `
in vec2 vHex;
in float vStroke;
out vec4 finalColor;
uniform sampler2D uMask;
uniform vec4 uMaskRect;
uniform vec4 uColor;
uniform vec4 uWorldColorAlpha;
uniform vec3 uInk;
uniform vec4 uCasing;

void main() {
  vec4 color = uColor;
  if (uInk.y < 1.0) {
    float distance = abs(vStroke);
    float feather = 0.45 * (1.0 - uInk.y);
    float core = 1.0 - smoothstep(uInk.y - feather, uInk.y + feather, distance);
    color = mix(uCasing * uColor.a, color, core);
  }
  vec3 axial = vec3(vHex, -vHex.x - vHex.y);
  vec3 rounded = floor(axial + 0.5);
  vec3 delta = abs(rounded - axial);
  if (delta.x > delta.y && delta.x > delta.z) rounded.x = -rounded.y - rounded.z;
  else if (delta.y > delta.z) rounded.y = -rounded.x - rounded.z;
  vec2 cell = rounded.xy;
  if (any(lessThan(cell, vec2(0.0))) || any(greaterThanEqual(cell, uMaskRect.zw))) discard;
  vec2 mask = texture(uMask, (cell + 0.5) / uMaskRect.zw).rg;
  if (mask.r == 0.0) discard;
  finalColor = color * mix(uInk.z, 1.0, mask.g) * uWorldColorAlpha;
}
`;

let program: GlProgram | undefined;

export function lineMask({ q, r }: Pick<TileIndex, 'q' | 'r'>, fog: readonly boolean[]) {
  let minQ = q[0] ?? 0;
  let maxQ = minQ;
  let minR = r[0] ?? 0;
  let maxR = minR;
  for (let i = 1; i < q.length; i++) {
    minQ = Math.min(minQ, q[i]);
    maxQ = Math.max(maxQ, q[i]);
    minR = Math.min(minR, r[i]);
    maxR = Math.max(maxR, r[i]);
  }
  const width = maxQ - minQ + 1;
  const height = maxR - minR + 1;
  const pixels = new Uint8Array(width * height * 4);
  for (let i = 0; i < q.length; i++) {
    const offset = ((r[i] - minR) * width + q[i] - minQ) * 4;
    pixels[offset] = pixels[offset + 3] = 255;
    if (!fog[i]) pixels[offset + 1] = 255;
  }
  const source = new BufferImageSource({
    resource: pixels,
    width,
    height,
    format: 'rgba8unorm',
    scaleMode: 'nearest',
    alphaMode: 'no-premultiply-alpha',
  });
  return { source, rect: new Float32Array([minQ, minR, width, height]), bytes: pixels.byteLength };
}

export function lineInk(
  geometry: Geometry,
  mask: ReturnType<typeof lineMask>,
  stroke: Float32Array<ArrayBuffer>,
) {
  geometry.addAttribute('aStroke', {
    buffer: new Buffer({ data: stroke, usage: BufferUsage.VERTEX | BufferUsage.STATIC }),
    format: 'float32x3',
    stride: 12,
  });
  const ink = new Float32Array([1, 1, 1]);
  const casing = new Float32Array(4);
  const uniforms = new UniformGroup({
    uMaskRect: { value: mask.rect, type: 'vec4<f32>' },
    uInk: { value: ink, type: 'vec3<f32>' },
    uCasing: { value: casing, type: 'vec4<f32>' },
  });
  const shader = new Shader({
    glProgram: (program ??= GlProgram.from({
      name: 'atlas-line-ink',
      vertex: VERTEX,
      fragment: FRAGMENT,
      preferredFragmentPrecision: 'highp',
    })),
    resources: { uMask: mask.source, inkUniforms: uniforms },
  });
  return { shader, ink, casing };
}
