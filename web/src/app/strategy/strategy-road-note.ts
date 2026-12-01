import { Component, inject, input, signal } from '@angular/core';
import { I18n } from '../core/i18n/i18n';
import { strategyText } from './strategy-i18n';
import type { ValleyNote } from './kleinwalsertal';

@Component({
  selector: 'app-strategy-road-note',
  template: `
    @if (!dismissed()) {
      <div class="road-note" data-testid="strategy-road-note">
        <p role="status">{{ text(message()) }}</p>
        <button
          type="button"
          [attr.aria-label]="text('strategyDismissNote')"
          (click)="dismissed.set(true)"
        >
          ×
        </button>
      </div>
    }
  `,
  styleUrl: './strategy-road-note.scss',
})
export class StrategyRoadNote {
  readonly message = input.required<ValleyNote | 'strategyJungholz'>();
  protected readonly text = strategyText(inject(I18n));
  protected readonly dismissed = signal(false);
}
