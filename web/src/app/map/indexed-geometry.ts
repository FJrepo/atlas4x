import { Buffer, BufferUsage, Geometry } from 'pixi.js';

/** Solid meshes reuse the position attribute as UVs for the single white texel. */
export function indexedGeometry(
  positions: Buffer | Float32Array,
  indices: Uint32Array,
  uvs?: Float32Array,
  topology: 'triangle-list' | 'line-list' = 'triangle-list',
): Geometry {
  const position = positions instanceof Buffer ? positions : vertexBuffer(positions);
  const attribute = (buffer: Buffer) => ({ buffer, format: 'float32x2' as const, stride: 8 });
  return new Geometry({
    topology,
    attributes: {
      aPosition: attribute(position),
      aUV: attribute(uvs ? vertexBuffer(uvs) : position),
    },
    indexBuffer: new Buffer({
      data: indices,
      usage: BufferUsage.INDEX | BufferUsage.COPY_DST,
    }),
  });
}

function vertexBuffer(data: Float32Array): Buffer {
  return new Buffer({ data, usage: BufferUsage.VERTEX | BufferUsage.STATIC });
}
