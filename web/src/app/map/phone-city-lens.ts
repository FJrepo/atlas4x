import { Component, computed, inject } from '@angular/core';
import { I18n } from '../core/i18n/i18n';
import { REACH_LENS } from '../strategy/strategy-lenses';
import { MapScene } from './map-scene';

@Component({
  selector: 'select[appPhoneCityLens]',
  host: {
    '[attr.aria-label]': "i18n.text('lenses')",
    '(change)': 'choose($event)',
  },
  templateUrl: './phone-city-lens.html',
  styleUrl: './phone-city-lens.scss',
})
export class PhoneCityLens {
  protected readonly i18n = inject(I18n);
  protected readonly scene = inject(MapScene);
  protected readonly active = computed(() => this.scene.pendingLens() ?? this.scene.activeLens());
  protected readonly reach = REACH_LENS;

  protected choose(event: Event): void {
    const id = (event.target as HTMLSelectElement).value;
    const lens = this.scene
      .lensGroups()
      .flatMap(({ lenses }) => lenses)
      .find((lens) => lens.id === id);
    if (lens) void this.scene.changeLens(lens);
  }
}
