import { Component, computed, input } from '@angular/core';
import type { Point } from '../core/grid/grid';
import type { austriaLocator } from './wonder-geography';

@Component({
  selector: 'svg[appRecordLocator]',
  host: {
    'aria-hidden': 'true',
    '[attr.viewBox]': "'0 0 ' + map().width + ' ' + map().height",
  },
  template: `
    <svg:use [attr.href]="'#' + outline()" />
    <svg:circle class="ring" [attr.cx]="pin()[0]" [attr.cy]="pin()[1]" r="40" />
    <svg:circle [attr.cx]="pin()[0]" [attr.cy]="pin()[1]" r="19" />
  `,
  styles: `
    :host {
      opacity: 0.95;
    }
    use {
      fill: color-mix(in srgb, var(--secondary) 38%, transparent);
    }
    circle {
      fill: var(--gold);
      stroke: var(--surface);
      stroke-width: 6;
    }
    .ring {
      fill: none;
      stroke: var(--gold);
      stroke-width: 4;
      opacity: 0.55;
    }
  `,
})
export class RecordLocator {
  readonly map = input.required<NonNullable<ReturnType<typeof austriaLocator>>>();
  readonly point = input.required<Point>();
  readonly outline = input.required<string>();
  protected readonly pin = computed(() => this.map().project(this.point()));
}
