import { loadDictionary } from './app/core/i18n/dictionaries';

// Pure formatters and component specs exercise both languages synchronously.
await Promise.all([loadDictionary('en'), loadDictionary('de')]);
