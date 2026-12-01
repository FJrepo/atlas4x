export interface ReliefDecodeRequest {
  id: number;
  normal: ArrayBuffer;
  ao: ArrayBuffer;
  size: number;
}

export type ReliefDecodeResponse =
  { id: number; bitmap: ImageBitmap } | { id: number; error: string };

/**
 * Packs decoded RGBA pixels of a normal tile and an AO tile into one opaque RGBA image: R and G keep the
 * normal's east and north bytes, B the AO visibility. The shader rebuilds the up component as
 * `sqrt(1 − x² − y²)`, which equals the contract's normalised decode within the 8-bit quantisation.
 */
export function packReliefPixels(
  normal: Uint8ClampedArray,
  ao: Uint8ClampedArray,
): Uint8ClampedArray<ArrayBuffer> {
  if (normal.length !== ao.length || normal.length % 4)
    throw new Error('relief layers differ in size');
  const packed = new Uint8ClampedArray(normal.length);
  for (let i = 0; i < normal.length; i += 4) {
    packed[i] = normal[i];
    packed[i + 1] = normal[i + 1];
    packed[i + 2] = ao[i];
    packed[i + 3] = 255;
  }
  return packed;
}

/** Decodes packed pixels the way the shader does (for tests): unit normal and AO in [0, 1]. */
export function unpackRelief(
  red: number,
  green: number,
  blue: number,
): { normal: [number, number, number]; ao: number } {
  const x = (red - 128) / 127;
  const y = (green - 128) / 127;
  const z = Math.sqrt(Math.max(0, 1 - x * x - y * y));
  const length = Math.hypot(x, y, z) || 1;
  return { normal: [x / length, y / length, z / length], ao: blue / 255 };
}
