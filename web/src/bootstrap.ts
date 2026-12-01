import { bootstrapApplication } from '@angular/platform-browser';
import { App } from './app/app';
import { appConfig, RELEASE_OPENING } from './app/app.config';
import type { openRelease } from './app/core/release/release-loader';

export function startAtlas(opening: ReturnType<typeof openRelease>) {
  return bootstrapApplication(App, {
    providers: [...appConfig.providers, { provide: RELEASE_OPENING, useValue: opening }],
  });
}
