import { NgStyle, NgTemplateOutlet } from '@angular/common';
import {
  Component,
  computed,
  effect,
  inject,
  input,
  output,
  type TemplateRef,
} from '@angular/core';
import { I18n } from '../core/i18n/i18n';
import type { CityTab } from './city-tabs';
import type { CityComparisons } from './city-comparisons';
import type { CityProfile } from './city-profile';
import { CityYields } from '../yields/city-yields';
import { CityIsoRows } from './city-iso-rows';
import { CityIsoArt } from './city-iso-art';
import { strongestStructureStandout, type StructureRow } from './city-structure';

@Component({
  selector: 'app-city-demographics',
  imports: [NgStyle, NgTemplateOutlet, CityYields, CityIsoRows],
  templateUrl: './city-demographics.html',
  styleUrl: './city-demographics.scss',
  host: { style: 'display: contents' },
})
export class CityDemographics {
  readonly tab = input.required<CityTab>();
  readonly profile = input.required<CityProfile>();
  readonly comparisons = input.required<CityComparisons>();
  readonly sourceLink = input.required<TemplateRef<unknown>>();
  readonly comparison = input.required<TemplateRef<unknown>>();
  readonly ranks = input.required<TemplateRef<unknown>>();
  readonly creditsList = input.required<TemplateRef<unknown>>();
  readonly inspect = output<void>();
  readonly showOnMap = output<void>();

  protected readonly i18n = inject(I18n);
  protected readonly art = inject(CityIsoArt);
  protected readonly hasAttainment = ({ topic }: StructureRow) => topic.id === 'attainment';
  protected readonly structure = computed(() => this.profile().structureFor(this.tab()));
  protected readonly standout = computed(() =>
    this.tab() === 'overview' ? strongestStructureStandout(this.profile().structureRows()) : null,
  );
  protected readonly standoutArt = computed(() => {
    const entry = this.standout();
    return entry ? this.art.style(entry.category.art, 42) : null;
  });

  constructor() {
    effect(() => {
      if (this.standout()) this.art.load();
    });
  }

  protected signedChange(value: number, share = false): string {
    return this.i18n.number(value, {
      signDisplay: 'exceptZero',
      ...(share && { style: 'percent', maximumFractionDigits: 1 }),
    });
  }
}
