import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { DISC_RADIUS, RIM_WIDTH, YIELD_ICONS } from './yield-icons';
import type { YieldName } from './yields';

/** One yield token as inline SVG (decorative: the surrounding text names the yield). */
@Component({
  selector: 'app-yield-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let icon = definition();
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <circle
        cx="12"
        cy="12"
        [attr.r]="radius"
        [attr.fill]="icon.disc"
        [attr.stroke]="icon.rim"
        [attr.stroke-width]="rim"
      />
      @for (path of icon.paths; track $index) {
        <path
          [attr.d]="path.d"
          [attr.fill]="icon.glyph"
          [attr.fill-rule]="path.evenOdd ? 'evenodd' : null"
        />
      }
    </svg>
  `,
  styles: `
    :host {
      display: inline-block;
      inline-size: var(--yield-icon-size, 1.15rem);
      block-size: var(--yield-icon-size, 1.15rem);
      flex: none;
      line-height: 0;
      vertical-align: middle;
    }
    :host(.empty) {
      opacity: 0.22;
      filter: grayscale(1);
    }
    svg {
      inline-size: 100%;
      block-size: 100%;
    }
  `,
})
export class YieldIcon {
  readonly name = input.required<YieldName>();
  protected readonly definition = computed(() => YIELD_ICONS[this.name()]);
  protected readonly radius = DISC_RADIUS;
  protected readonly rim = RIM_WIDTH;
}
