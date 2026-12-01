import type { Geometry, Mesh, Shader } from 'pixi.js';
import type { PixiTileSurface } from './pixi-tile-surface';
import type { PixiTerrainArt } from './pixi-terrain-art';
import type { PixiLines } from './pixi-lines';
import type { StateBorders } from './state-borders';

export const resolutionFor = (width: number, height: number) =>
  Math.min(devicePixelRatio || 1, 2, Math.max(1, Math.sqrt(5_000_000 / (width * height))));

export function webGLContext() {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('webgl2', { alpha: false, antialias: true, stencil: true });
  if (!context) return { antialias: true }; // Let Pixi negotiate WebGL 1.
  const info = context.getExtension('WEBGL_debug_renderer_info');
  const renderer = info ? String(context.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
  if (!/swiftshader|llvmpipe|softpipe|software rasterizer|microsoft basic render/i.test(renderer)) {
    return { canvas, context, antialias: true };
  }
  // Software MSAA dominates redraw cost. Let Pixi open a single-sample context.
  context.getExtension('WEBGL_lose_context')?.loseContext();
  return { antialias: false };
}

/** Backing arrays and GPU payloads can share storage. Count each once. */
export function measureMapBuffers(
  surface: PixiTileSurface,
  lines: PixiLines | undefined,
  art: PixiTerrainArt | undefined,
  stateBorders: StateBorders,
  margin: Mesh<Geometry, Shader> | undefined,
  labelBytes: number,
  tileBuffers: ArrayBufferLike[],
) {
  const lineMeshes = lines?.meshes ?? [];
  const maskBytes = lines?.maskBytes ?? 0;
  const meshes = [
    surface.mesh,
    surface.hatches,
    margin,
    surface.outlines,
    surface.fogOutlines,
    ...lineMeshes,
    ...(art?.meshList ?? []),
  ];
  const buffers = new Set([
    ...meshes.flatMap((mesh) => mesh?.geometry.buffers ?? []),
    ...stateBorders.bufferList.flatMap((geometry) => geometry.buffers),
  ]);
  const tileTextures = surface.textureBytes;
  const backingArrays = new Set([
    ...tileBuffers,
    ...[...buffers].map((buffer) => buffer.data.buffer),
    ...lineMeshes.flatMap(({ payload: { indices, barriers } }) =>
      barriers ? [indices.buffer, barriers.buffer] : [indices.buffer],
    ),
  ]);
  return {
    typedArrays: [...backingArrays].reduce(
      (sum, array) => sum + array.byteLength,
      tileTextures + surface.fogWeightBytes + maskBytes,
    ),
    gpuBuffers: [...buffers].reduce((sum, buffer) => sum + buffer.data.byteLength, 0),
    texturePixels: tileTextures + labelBytes + (art?.texturePixels ?? 0) + maskBytes,
  };
}
