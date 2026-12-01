import { TestBed } from '@angular/core/testing';
import { initialTheme, Theme, THEME_STORAGE_KEY } from './theme';

describe('theme', () => {
  afterEach(() => {
    localStorage.clear();
    delete document.documentElement.dataset['theme'];
  });

  it('prefers a stored choice, otherwise the night atlas regardless of the system preference', () => {
    expect(initialTheme('light', false)).toBe('light');
    expect(initialTheme('dark', true)).toBe('dark');
    expect(initialTheme(null, true)).toBe('dark');
    expect(initialTheme(null, false)).toBe('dark');
    expect(initialTheme('sepia', false)).toBe('dark');
  });

  it('persists the toggle and sets data-theme on the root element', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    const theme = TestBed.inject(Theme);
    expect(theme.theme()).toBe('dark');
    expect(document.documentElement.dataset['theme']).toBe('dark');

    theme.toggle();
    expect(theme.theme()).toBe('light');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(document.documentElement.dataset['theme']).toBe('light');
    expect(document.documentElement.style.colorScheme).toBe('light');

    theme.set('dark');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
  });

  it('restores the stored theme on the next visit', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'light');
    expect(TestBed.inject(Theme).theme()).toBe('light');
  });
});
