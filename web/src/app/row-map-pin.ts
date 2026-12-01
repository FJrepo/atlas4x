import { Component, ElementRef, computed, inject, input, viewChild } from '@angular/core';
import { I18n } from './core/i18n/i18n';

@Component({
  selector: 'button[appRowMapPin]',
  template: `
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M10 18s5.5-5.2 5.5-9.5a5.5 5.5 0 0 0-11 0C4.5 12.8 10 18 10 18Z" />
      <circle cx="10" cy="8.5" r="2" />
    </svg>
    <span class="pin-label" aria-hidden="true" [attr.data-label]="i18n.text('cityMapShort')"></span>
    <span
      #tip
      class="pin-tooltip"
      role="tooltip"
      aria-hidden="true"
      popover="hint"
      [attr.data-label]="label()"
    ></span>
  `,
  styleUrl: './row-map-pin.scss',
  host: {
    type: 'button',
    '[attr.aria-label]': "label() + ' · ' + appRowMapPin()",
    '(pointerenter)': 'pointerEntered($event)',
    '(pointerleave)': 'hide()',
    '(focus)': 'showOnFocus()',
    '(blur)': 'hide()',
    '(click)': 'hide()',
    '(keydown.escape)': 'escape($event)',
  },
})
export class RowMapPin {
  readonly appRowMapPin = input.required<string>();
  protected readonly i18n = inject(I18n);
  private readonly button = inject<ElementRef<HTMLButtonElement>>(ElementRef).nativeElement;
  private readonly tooltip = viewChild.required<ElementRef<HTMLElement>>('tip');
  protected readonly label = computed(() => this.i18n.text('explorerShowOnMap'));

  protected pointerEntered(event: PointerEvent): void {
    if (event.pointerType !== 'touch') this.show();
  }

  protected showOnFocus(): void {
    if (this.button.matches(':focus-visible')) this.show();
  }

  protected hide(): void {
    this.tooltip().nativeElement.hidePopover();
  }

  protected escape(event: Event): void {
    if (!this.tooltip().nativeElement.matches(':popover-open')) return;
    event.preventDefault();
    event.stopPropagation();
    this.hide();
  }

  private show(): void {
    this.tooltip().nativeElement.showPopover({ source: this.button });
  }
}
