import { messageText, type Language, type Message } from '../core/i18n/i18n';
import de from './tour-de.json';
import en from './tour-en.json';

export type TourMessage = keyof typeof en | Message;
const copy: Record<Language, Record<keyof typeof en, string>> = { de, en };

export function tourText(key: TourMessage, language: Language): string {
  return Object.hasOwn(en, key)
    ? copy[language][key as keyof typeof en]
    : messageText(key as Message, language);
}
