import { showReload } from './reload';
import { startAtlas } from './bootstrap';
import { openRelease } from './app/core/release/release-loader';

import { initialLanguage, loadDictionary } from './app/core/i18n/dictionaries';

const language = loadDictionary(initialLanguage(window));

const opening = openRelease(new URL(location.href).searchParams.get('release'));
void language
  .then(() => startAtlas(opening))
  .catch((error) => {
    console.error(error);
    showReload(document);
  });
