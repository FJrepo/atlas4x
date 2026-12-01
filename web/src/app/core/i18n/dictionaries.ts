import type en from '../../../assets/i18n/en.json';
import type { Label } from '../release/release';

export type Language = keyof Label;
export type Message = keyof typeof en;
export const LANGUAGE_STORAGE_KEY = 'atlas4x.language';
const dictionaries: Partial<Record<Language, Record<Message, string>>> = {};

export function hasDictionary(language: Language): boolean {
  return !!dictionaries[language];
}

export async function loadDictionary(language: Language): Promise<void> {
  if (hasDictionary(language)) return;
  const module =
    language === 'de'
      ? await import('../../../assets/i18n/de.json')
      : await import('../../../assets/i18n/en.json');
  dictionaries[language] = module.default;
}

export function messageText(key: Message, language: Language): string {
  return dictionaries[language]![key];
}

export function isLanguage(value: string | null): value is Language {
  return value === 'de' || value === 'en';
}

export function initialLanguage(window: Window | null): Language {
  if (window) {
    const fromUrl = new URL(window.location.href).searchParams.get('lang');
    if (isLanguage(fromUrl)) return fromUrl;
    try {
      const stored = window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
      if (isLanguage(stored)) return stored;
    } catch {
      // Storage can be unavailable in private windows.
    }
  }
  return window?.navigator.language.toLowerCase().startsWith('de') ? 'de' : 'en';
}
