import { NgTemplateOutlet } from '@angular/common';
import { Component, inject, input, output, type TemplateRef } from '@angular/core';
import { I18n } from '../core/i18n/i18n';
import { WonderCard } from '../wonders/wonder-card';
import type { CityTab } from './city-tabs';
import type { CityComparisons } from './city-comparisons';
import type { CityProfile } from './city-profile';

@Component({
  selector: 'app-city-landscape',
  imports: [NgTemplateOutlet, WonderCard],
  templateUrl: './city-landscape.html',
  host: { style: 'display: contents' },
})
export class CityLandscape {
  readonly tab = input.required<CityTab>();
  readonly profile = input.required<CityProfile>();
  readonly comparisons = input.required<CityComparisons>();
  readonly sourceLink = input.required<TemplateRef<unknown>>();
  readonly comparison = input.required<TemplateRef<unknown>>();
  readonly creditsList = input.required<TemplateRef<unknown>>();
  readonly focusTile = output<number>();
  readonly selectedTile = input<number | null>(null);

  protected readonly i18n = inject(I18n);
}
