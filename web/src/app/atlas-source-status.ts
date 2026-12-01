import { Component, inject, input } from '@angular/core';
import { I18n } from './core/i18n/i18n';
import { AtlasStartup, type SourceStatus } from './map/atlas-startup';

@Component({
  selector: 'app-source-status',
  template: `
    @if (status() === 'failed') {
      <p role="alert">{{ i18n.text('sourceLoadFailed') }}</p>
      <button type="button" (click)="startup.retrySources()?.()">{{ i18n.text('retry') }}</button>
    } @else {
      <p role="status">{{ i18n.text('sourceLoading') }}</p>
    }
  `,
})
export class AtlasSourceStatus {
  readonly status = input.required<SourceStatus>();
  protected readonly i18n = inject(I18n);
  protected readonly startup = inject(AtlasStartup);
}
