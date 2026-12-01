/// <reference lib="webworker" />
import {
  packReliefPixels,
  type ReliefDecodeRequest,
  type ReliefDecodeResponse,
} from './relief-pack';

/**
 * Decodes a tile's normal and AO WebPs and packs them into one RGB texture (R, G = normal east and north
 * bytes, B = AO), so the GPU holds one RGBA8 texture per tile instead of two. Runs off the main thread.
 */
const decodeOptions: ImageBitmapOptions = {
  colorSpaceConversion: 'none',
  premultiplyAlpha: 'none',
};

async function pixels(bytes: ArrayBuffer, size: number): Promise<Uint8ClampedArray> {
  const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/webp' }), decodeOptions);
  try {
    if (bitmap.width !== size || bitmap.height !== size)
      throw new Error('unexpected relief tile size');
    const canvas = new OffscreenCanvas(size, size);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('no 2D context');
    context.drawImage(bitmap, 0, 0);
    return context.getImageData(0, 0, size, size).data;
  } finally {
    bitmap.close();
  }
}

addEventListener('message', async ({ data }: MessageEvent<ReliefDecodeRequest>) => {
  const { id, normal, ao, size } = data;
  try {
    const [normalPixels, aoPixels] = await Promise.all([pixels(normal, size), pixels(ao, size)]);
    const packed = packReliefPixels(normalPixels, aoPixels);
    const bitmap = await createImageBitmap(new ImageData(packed, size, size), decodeOptions);
    postMessage({ id, bitmap } satisfies ReliefDecodeResponse, [bitmap]);
  } catch (error) {
    postMessage({ id, error: String(error) } satisfies ReliefDecodeResponse);
  }
});
