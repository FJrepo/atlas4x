import type { I18n, Language } from '../core/i18n/i18n';
import de from './de.json';
import en from './en.json';

export type StrategyMessage = keyof typeof en;
const dictionaries: Record<Language, Record<StrategyMessage, string>> = { de, en };

export function strategyText(i18n: I18n): (key: StrategyMessage) => string {
  return (key) => dictionaries[i18n.language()][key];
}
