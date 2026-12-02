import type { I18n, Language } from '../core/i18n/i18n';
import de from './de.json';
import en from './en.json';

export type StrategyMessage = keyof typeof en;
const dictionaries: Record<Language, Record<StrategyMessage, string>> = { de, en };

export const reachLabel = { de: de.strategyReachShort, en: en.strategyReachShort };

export function turnLabel(text: ReturnType<typeof strategyText>, turn: number): string {
  return turn === 1 ? text('strategyOneTurn') : text('strategyTurn').replace('{turn}', '' + turn);
}

export function strategyText(i18n: I18n): (key: StrategyMessage) => string {
  return (key) => dictionaries[i18n.language()][key];
}
