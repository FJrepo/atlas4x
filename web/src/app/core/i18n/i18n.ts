import { DOCUMENT } from '@angular/common';
import { inject, Injectable, InjectionToken, signal } from '@angular/core';
import { showReload } from '../../../reload';
import type { Label, MunicipalityStatus } from '../release/release';
import {
  initialLanguage,
  LANGUAGE_STORAGE_KEY,
  hasDictionary,
  loadDictionary,
  messageText,
  type Language,
  type Message,
} from './dictionaries';
export { LANGUAGE_STORAGE_KEY, messageText, type Language, type Message } from './dictionaries';

export const DICTIONARIES = new InjectionToken<{
  has: typeof hasDictionary;
  load: typeof loadDictionary;
}>('Language dictionaries', { factory: () => ({ has: hasDictionary, load: loadDictionary }) });

/**
 * Display text for a metric unit from the release (`metrics.json` → `unit`), which is a language-neutral code.
 * `class` (categorical metrics) has no display unit; unknown units are shown as published.
 */
const UNITS: Record<string, Record<Language, string>> = {
  class: { en: '', de: '' },
  persons: { en: 'people', de: 'Personen' },
  'persons/km²': { en: 'people/km²', de: 'Personen/km²' },
  share: { en: 'share', de: 'Anteil' },
  monuments: { en: 'monuments', de: 'Denkmäler' },
  site: { en: 'site', de: 'Stätte' },
  sites: { en: 'sites', de: 'Stätten' },
  nights: { en: 'overnight stays', de: 'Nächtigungen' },
  'nights/resident': { en: 'overnight stays / resident', de: 'Nächtigungen je Einwohner' },
  years: { en: 'years', de: 'Jahre' },
  jobs: { en: 'workers', de: 'Beschäftigte' },
  'MIO EUR': { en: 'million EUR', de: 'Mio. €' },
  pips: { en: 'yield pips', de: 'Ertragspunkte' },
};

export function unitLabel(
  unit: string | null | undefined,
  language: Language,
  count?: number,
): string {
  if (!unit) return '';
  if (unit === 'monuments' && count !== undefined && Math.abs(count) === 1) {
    return language === 'de' ? 'Denkmal' : 'monument';
  }
  return UNITS[unit]?.[language] ?? unit;
}

const METHODS: Record<string, Label> = {
  measured: { en: 'measured', de: 'gemessen' },
  modelled: { en: 'modelled', de: 'modelliert' },
  rule: { en: 'rule-based', de: 'regelbasiert' },
};

export function methodLabel(method: string, language: Language): string {
  return METHODS[method]?.[language] ?? method;
}

const regionNames = new Map<Language, Intl.DisplayNames>();

export function countryLabel(iso: string, language: Language): string {
  let names = regionNames.get(language);
  if (!names) {
    names = new Intl.DisplayNames(language, { type: 'region' });
    regionNames.set(language, names);
  }
  return names.of(iso) ?? iso;
}

@Injectable({ providedIn: 'root' })
export class I18n {
  private readonly document = inject(DOCUMENT);
  private readonly dictionaries = inject(DICTIONARIES);
  private readonly window = this.document.defaultView;
  private readonly current = signal(initialLanguage(this.window));
  readonly language = this.current.asReadonly();

  constructor() {
    this.document.documentElement.lang = this.language();
  }

  prefetchOther(): void {
    const load = () =>
      void this.dictionaries.load(this.language() === 'en' ? 'de' : 'en').catch(() => undefined);
    if (this.window?.requestIdleCallback) this.window.requestIdleCallback(load, { timeout: 250 });
    else setTimeout(load, 0);
  }

  setLanguage(language: Language): void {
    this.applyLanguage(language);
  }

  private persistLanguage(language: Language): void {
    const window = this.window;
    if (!window) return;
    try {
      window.localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
    } catch {
      // The choice still applies to the current page.
    }
    this.syncLinkLanguage();
  }

  /** Keep explicit language parameters current when switching language or revisiting a map view. */
  syncLinkLanguage(): void {
    const window = this.window;
    if (!window) return;
    const language = this.language();
    const url = new URL(window.location.href);
    if (url.searchParams.has('lang') && url.searchParams.get('lang') !== language) {
      url.searchParams.set('lang', language);
      window.history.replaceState(window.history.state, '', url);
    }
  }

  private request = 0;
  private applyLanguage(language: Language): void {
    const request = ++this.request;
    const apply = () => {
      if (this.request !== request) return;
      this.current.set(language);
      this.document.documentElement.lang = language;
      this.persistLanguage(language);
    };
    if (!this.dictionaries.has(language)) {
      void this.dictionaries.load(language).then(apply, () => {
        if (this.request === request) showReload(this.document);
      });
      return;
    }
    apply();
  }

  text(key: Message): string {
    return messageText(key, this.language());
  }
  unit(unit: string | null | undefined, count?: number): string {
    return unitLabel(unit, this.language(), count);
  }
  method(method: string): string {
    return methodLabel(method, this.language());
  }
  label(label: Label): string {
    return label[this.language()];
  }
  number(value: number, options: Intl.NumberFormatOptions = { maximumFractionDigits: 6 }): string {
    return value.toLocaleString(this.language(), options);
  }

  country(iso: string): string {
    return countryLabel(iso, this.language());
  }

  municipalityStatus(status: MunicipalityStatus): string {
    return this.text(`municipalityStatus-${status}`);
  }
}
