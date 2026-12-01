import { TestBed } from '@angular/core/testing';
import { DICTIONARIES, I18n, LANGUAGE_STORAGE_KEY } from './i18n';
import { loadDictionary } from './dictionaries';

it('keeps the previous language and shows reload when the requested dictionary chunk fails', async () => {
  const previousUrl = location.href;
  const previousLanguage = document.documentElement.lang;
  const previousPreference = localStorage.getItem(LANGUAGE_STORAGE_KEY);
  history.replaceState(null, '', '?lang=en');
  localStorage.setItem(LANGUAGE_STORAGE_KEY, 'en');
  await loadDictionary('en');
  let rejectChunk!: (error: Error) => void;
  const loadChunk = vi.fn(() => new Promise<never>((_, reject) => (rejectChunk = reject)));
  TestBed.configureTestingModule({
    providers: [
      {
        provide: DICTIONARIES,
        useValue: { has: (language: string) => language === 'en', load: loadChunk },
      },
    ],
  });
  const i18n = TestBed.inject(I18n);

  try {
    i18n.setLanguage('de');
    expect(loadChunk).toHaveBeenCalledWith('de');
    expect(i18n.language()).toBe('en');
    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe('en');
    expect(location.search).toBe('?lang=en');

    rejectChunk(new TypeError('Dictionary chunk could not load'));
    await vi.waitFor(() => {
      const notice = document.querySelector('#atlas-reload[role="alert"]');
      expect(notice?.querySelector('button')?.textContent).toContain('Reload');
    });
    expect(i18n.language()).toBe('en');
    expect(document.documentElement.lang).toBe('en');
    expect(i18n.text('retry')).toBe('Try again');
    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe('en');
    expect(location.search).toBe('?lang=en');
  } finally {
    document.getElementById('atlas-reload')?.remove();
    document.documentElement.lang = previousLanguage;
    history.replaceState(null, '', previousUrl);
    if (previousPreference === null) localStorage.removeItem(LANGUAGE_STORAGE_KEY);
    else localStorage.setItem(LANGUAGE_STORAGE_KEY, previousPreference);
  }
});
