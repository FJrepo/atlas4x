export class ReleaseError extends Error {
  constructor(
    readonly code: 'version' | 'grid' | 'invalid' | 'fetch' | 'not-found',
    readonly detail: string,
    readonly retryable = code === 'fetch',
  ) {
    super(detail);
  }
}

export function requireValid(condition: unknown, path: string): asserts condition {
  if (!condition) throw new ReleaseError('invalid', path);
}
