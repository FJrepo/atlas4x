import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, input, type TemplateRef } from '@angular/core';
import { I18n } from '../core/i18n/i18n';
import type { CityProfile } from '../city/city-profile';
import { rankIn } from '../city/municipalities';
import { YieldIcon } from './yield-icon';
import { municipalityYields, yieldMetricId } from './yields';
import { municipalYieldAllocationNote } from './municipal-yield-allocation';

/**
 * City View's yield totals: the published municipality sums of the six pip columns (Explorer files),
 * with the same tokens as the map and the national rank. A `null` total keeps the contract's meaning:
 * no eligible scored tiles, or unavailable source data.
 */
@Component({
  selector: 'app-city-yields',
  imports: [NgTemplateOutlet, YieldIcon],
  templateUrl: './city-yields.html',
  styleUrl: './city-yields.scss',
  host: { style: 'display: contents' },
})
export class CityYields {
  readonly profile = input.required<CityProfile>();
  readonly sourceLink = input.required<TemplateRef<unknown>>();
  protected readonly i18n = inject(I18n);
  protected readonly allocationNote = computed(() =>
    municipalYieldAllocationNote(this.profile().release().manifest),
  );

  private readonly sums = computed(() => {
    const city = this.profile().city();
    return city
      ? municipalityYields(this.profile().byId(), city.index, this.profile().publishedYieldCount())
      : { entries: [], total: null };
  });

  protected readonly entries = computed(() => {
    const profile = this.profile();
    const city = profile.city()!;
    const columns = profile.byId();
    return this.sums().entries.map(({ name, value, status }) => {
      const column = columns.get(yieldMetricId(name))!;
      return {
        name,
        id: column.id,
        label: this.i18n.label(column.label),
        value,
        status: status ?? ('unspecified' as const),
        rank: value !== null && city.iso ? rankIn(column, city, profile.peers(), () => true) : null,
      };
    });
  });

  protected readonly hasRank = computed(() => this.entries().some(({ rank }) => rank !== null));
  protected readonly total = computed(() => this.sums().total);
  protected readonly complete = computed(
    () => this.sums().entries.length === this.profile().publishedYieldCount(),
  );

  protected readonly columnIds = computed(() => this.entries().map(({ id }) => id));

  protected rankText(rank: { rank: number; count: number }): string {
    return this.i18n
      .text('yieldCityRank')
      .replace('{rank}', this.i18n.number(rank.rank))
      .replace('{count}', this.i18n.number(rank.count));
  }
}
