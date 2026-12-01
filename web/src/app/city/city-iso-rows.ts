import { DOCUMENT, NgStyle, NgTemplateOutlet } from '@angular/common';
import {
  Component,
  computed,
  DestroyRef,
  inject,
  input,
  signal,
  type TemplateRef,
} from '@angular/core';
import { percent } from '../core/format';
import { I18n } from '../core/i18n/i18n';
import { CityIsoArt } from './city-iso-art';
import type { CityProfile } from './city-profile';
import type { StructureCategory, StructureRow } from './city-structure';

@Component({
  selector: 'app-city-iso-rows',
  imports: [NgStyle, NgTemplateOutlet],
  templateUrl: './city-iso-rows.html',
  styleUrl: './city-iso-rows.scss',
})
export class CityIsoRows {
  readonly rows = input.required<StructureRow[]>();
  readonly profile = input.required<CityProfile>();
  readonly sourceLink = input.required<TemplateRef<unknown>>();
  protected readonly art = inject(CityIsoArt);
  protected readonly i18n = inject(I18n);
  protected readonly expandedByDefault = signal(false);
  protected readonly entirelyUnreported = computed(
    () => this.rows().length > 0 && this.rows().every(({ status }) => status === 'not_reported'),
  );

  constructor() {
    const viewport = inject(DOCUMENT).defaultView?.matchMedia(
      '(max-width: 640px), (max-height: 32rem)',
    );
    if (viewport) {
      const update = () => this.expandedByDefault.set(!viewport.matches);
      update();
      viewport.addEventListener('change', update);
      inject(DestroyRef).onDestroy(() => viewport.removeEventListener('change', update));
    }
  }

  protected openRow(event: Event): void {
    if ((event.target as HTMLDetailsElement).open) this.art.load();
  }

  protected readonly hasFlag = (category: StructureCategory) => category.flag !== null;
  protected readonly hasReference = (category: StructureCategory) => category.austria !== null;

  protected slots(count: number): number[] {
    return Array.from({ length: count }, (_, index) => index);
  }

  protected share(value: number): string {
    const language = this.i18n.language();
    return value > 0 && value < 0.001
      ? '<' + percent(0.001, language, 1)
      : percent(value, language, 1);
  }

  protected direction(category: StructureCategory): string {
    return category.flag === 'high'
      ? this.i18n.text('cityIsoAbove')
      : this.i18n.text('cityIsoBelow');
  }
}
