export const publicMode = true;
export const defaultReleaseAlias = 'at-public';
export const fallbackReleaseId: string | null = null;

export function editionPickerEnabled(_window: Window, _development: boolean): boolean {
  return false;
}
