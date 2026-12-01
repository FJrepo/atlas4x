export const CITY_TABS = [
  'overview',
  'people',
  'work',
  'environment',
  'heritage',
  'advisors',
  'sources',
] as const;

export type CityTab = (typeof CITY_TABS)[number];

export function isCityTab(tab: string | null): tab is CityTab {
  return CITY_TABS.some((item) => item === tab);
}
