import { DOCUMENT } from '@angular/common';
import { inject, Injectable, signal } from '@angular/core';
import type { ThemeId } from '../map/map-theme';

export const THEME_STORAGE_KEY = 'atlas4x.theme';

/**
 * The night atlas is the default theme. The top-bar toggle saves the chosen theme for future visits.
 */
export function initialTheme(stored: string | null, prefersLight: boolean): ThemeId {
  if (stored === 'light' || stored === 'dark') return stored;
  void prefersLight;
  return 'dark';
}

function readStored(window: Window | null): string | null {
  try {
    return window?.localStorage.getItem(THEME_STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

/** Night atlas by default, light theme as a persisted toggle; sets `data-theme` on the root element. */
@Injectable({ providedIn: 'root' })
export class Theme {
  private readonly document = inject(DOCUMENT);
  private readonly window = this.document.defaultView;
  private readonly current = signal<ThemeId>(
    initialTheme(
      readStored(this.window),
      this.window?.matchMedia?.('(prefers-color-scheme: light)').matches ?? false,
    ),
  );
  readonly theme = this.current.asReadonly();

  constructor() {
    this.apply();
  }

  set(theme: ThemeId): void {
    this.current.set(theme);
    try {
      this.window?.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Private windows may block storage: the choice then lasts for this page only.
    }
    this.apply();
  }

  toggle(): void {
    this.set(this.current() === 'dark' ? 'light' : 'dark');
  }

  private apply(): void {
    const root = this.document.documentElement;
    root.dataset['theme'] = this.current();
    root.style.colorScheme = this.current();
  }
}
