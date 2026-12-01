import type { Language } from './i18n';

const REGION_ARTICLE: Readonly<Record<string, string>> = {
  Steiermark: 'in der Steiermark',
  Burgenland: 'im Burgenland',
};

export function inRegion(region: string, language: Language): string {
  return (language === 'de' && REGION_ARTICLE[region]) || 'in ' + region;
}
