import type { ReliefDecodeRequest, ReliefDecodeResponse } from './relief-pack';

const imageOptions: ImageBitmapOptions = { colorSpaceConversion: 'none', premultiplyAlpha: 'none' };

/** Decodes a grey shade tile on the browser's image decoder (no pixel access needed: the shader reads B). */
export async function decodeShade(bytes: ArrayBuffer, size: number): Promise<ImageBitmap> {
  const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/webp' }), imageOptions);
  if (bitmap.width !== size || bitmap.height !== size) {
    bitmap.close();
    throw new Error('unexpected relief tile size');
  }
  return bitmap;
}

/** Packs normal + AO pairs in a worker (see relief-decode.worker.ts). One worker per relief layer. */
export class ReliefDecoder {
  private worker?: Worker;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (bitmap: ImageBitmap) => void; reject: (error: Error) => void }
  >();

  private start(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL('./relief-decode.worker', import.meta.url), {
      type: 'module',
    });
    worker.addEventListener('message', ({ data }: MessageEvent<ReliefDecodeResponse>) => {
      const entry = this.pending.get(data.id);
      if (!entry) {
        if ('bitmap' in data) data.bitmap.close();
        return;
      }
      this.pending.delete(data.id);
      if ('bitmap' in data) entry.resolve(data.bitmap);
      else entry.reject(new Error(data.error));
    });
    worker.addEventListener('error', () => {
      for (const entry of this.pending.values()) entry.reject(new Error('relief decoder failed'));
      this.pending.clear();
      this.worker?.terminate();
      this.worker = undefined;
    });
    return (this.worker = worker);
  }

  pack(
    normal: ArrayBuffer,
    ao: ArrayBuffer,
    size: number,
    signal: AbortSignal,
  ): Promise<ImageBitmap> {
    signal.throwIfAborted();
    const worker = this.start();
    const id = this.nextId++;
    return new Promise<ImageBitmap>((resolve, reject) => {
      const abort = () => {
        // A late answer is closed by the message handler.
        this.pending.delete(id);
        reject(signal.reason);
      };
      signal.addEventListener('abort', abort, { once: true });
      this.pending.set(id, {
        resolve: (bitmap) => {
          signal.removeEventListener('abort', abort);
          resolve(bitmap);
        },
        reject: (error) => {
          signal.removeEventListener('abort', abort);
          reject(error);
        },
      });
      worker.postMessage({ id, normal, ao, size } satisfies ReliefDecodeRequest, [normal, ao]);
    });
  }

  destroy(): void {
    this.worker?.terminate();
    this.worker = undefined;
    for (const entry of this.pending.values()) entry.reject(new Error('relief decoder closed'));
    this.pending.clear();
  }
}
