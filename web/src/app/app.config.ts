import {
  ApplicationConfig,
  ErrorHandler,
  InjectionToken,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';

import { showReload } from '../reload';
import type { openRelease } from './core/release/release-loader';

export const RELEASE_OPENING = new InjectionToken<ReturnType<typeof openRelease>>(
  'Atlas release opening',
);

export class AtlasErrorHandler extends ErrorHandler {
  override handleError(error: unknown): void {
    super.handleError(error);
    // Angular reports NG0750 when an @defer dependency fails to import.
    if (
      error instanceof Error &&
      /NG0750|dynamically imported module|module script|loading chunk/i.test(error.message)
    )
      showReload(document);
  }
}

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    { provide: ErrorHandler, useClass: AtlasErrorHandler },
  ],
};
