import {
  Component,
  afterNextRender,
  computed,
  inject,
  output,
  viewChild,
  type ElementRef,
} from '@angular/core';
import { I18n } from '../core/i18n/i18n';
import { horizonHeadline, horizonPlace, riesenradCopy } from './riesenrad-copy';
import { RiesenradEggState } from './riesenrad-egg-state';
import type { VisibleTerrain } from './riesenrad-viewshed';

@Component({
  selector: 'app-riesenrad-egg',
  templateUrl: './riesenrad-egg.html',
  styleUrl: './riesenrad-egg.scss',
})
export class RiesenradEgg {
  readonly closed = output<void>();
  protected readonly i18n = inject(I18n);
  private readonly egg = inject(RiesenradEggState);
  protected readonly copy = computed(() => riesenradCopy[this.i18n.language()]);
  protected readonly result = computed(() => {
    const state = this.egg.state();
    return typeof state === 'object' ? state : null;
  });
  private readonly slip = viewChild.required<ElementRef<HTMLElement>>('slip');

  constructor() {
    afterNextRender(() => {
      this.egg.frameHorizon();
      this.slip().nativeElement.focus({ preventScroll: true });
    });
  }

  protected close(event: Event): void {
    event.stopPropagation();
    this.closed.emit();
  }

  protected km(metres: number): string {
    return this.i18n.number(Math.round(metres / 1_000));
  }

  protected headline(tile: VisibleTerrain): string {
    return horizonHeadline(tile, this.i18n.language(), this.km(tile.distance));
  }

  protected highPoint(tile: VisibleTerrain): string {
    const language = this.i18n.language();
    const name = tile.municipality?.[language];
    return (
      tile.landmark?.[language] ??
      (name ? `${language === 'de' ? 'Bei' : 'Near'} ${name}` : horizonPlace(tile, language))
    );
  }
}
