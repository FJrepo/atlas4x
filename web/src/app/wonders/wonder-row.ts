import { Component, computed, inject, input, output, signal } from '@angular/core';
import { I18n } from '../core/i18n/i18n';
import type { WonderFeature, WonderSite } from '../core/release/wonder-features';
import type { HexPicture } from './wonder-geography';
import { DisclosureChevron } from '../disclosure-chevron';
import { RowMapPin } from '../row-map-pin';
import { WonderPicture } from './wonder-picture';
import { wonderIndexPictureFrame } from './wonder-index-picture';
import { formatWonderStatistic } from './wonder-statistic';

@Component({
  selector: 'li[appWonderRow]',
  imports: [WonderPicture, DisclosureChevron, RowMapPin],
  host: { '[class.ranked]': 'parkMax()' },
  templateUrl: './wonder-row.html',
  styleUrl: './wonder-row.scss',
})
export class WonderRow {
  readonly wonder = input.required<WonderFeature>();
  readonly title = input.required<string>();
  readonly place = input.required<string>();
  readonly site = input<WonderSite>();
  readonly parkMax = input<number>();
  readonly shape = input<HexPicture>();
  readonly chosen = output<number>();
  readonly located = output<number>();

  protected readonly picture = computed(() =>
    wonderIndexPictureFrame(this.wonder(), '64', this.site()),
  );
  protected readonly i18n = inject(I18n);
  protected readonly expanded = signal(false);
  protected readonly statistic = computed(() => formatWonderStatistic(this.wonder(), this.i18n));
  protected readonly name = computed(() =>
    this.parkMax() ? this.title().replace(/^Nationalpark | National Park$/g, '') : this.title(),
  );
}
