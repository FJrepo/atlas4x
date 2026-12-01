import { ReleaseError } from './release-error';

export function isTransientStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

export function isTransientFetch(error: unknown): boolean {
  return error instanceof TypeError || (error instanceof ReleaseError && error.retryable);
}

/** One retry for a failed read. The caller owns caching, cancellation and any fallback. */
export async function retryFetch<T>(read: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  try {
    return await read();
  } catch (error) {
    signal?.throwIfAborted();
    if (!isTransientFetch(error)) throw error;
    return read();
  }
}
