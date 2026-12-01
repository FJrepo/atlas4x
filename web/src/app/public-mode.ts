import { DEFAULT_RELEASE } from './core/deep-link';

export const publicMode = false;
export const defaultReleaseAlias = DEFAULT_RELEASE;
export const fallbackReleaseId: string | null = 'mock-0.1';

export function editionPickerEnabled(window: Window, development: boolean): boolean {
  return development || new URLSearchParams(window.location.search).get('dev') === '1';
}
