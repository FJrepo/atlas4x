import { inRegion } from './core/i18n/region-name';
import { Component, computed, inject, input, output, resource } from '@angular/core';
import { I18n } from './core/i18n/i18n';
import { AREA_TOTALS, areaTotals } from './core/release/area-totals';
import { placeLevelKey, type Place } from './core/release/places';
import type { Release } from './core/release/release';
import { inspectorMetricValue, statusText } from './core/tile-format';

export type AreaSelection = Pick<Place, 'id' | 'name' | 'englishName' | 'iso' | 'tile'> & {
  level: 'state' | 'district';
  regionTiles: readonly number[];
};

@Component({
  selector: 'app-area-inspector',
  templateUrl: './area-inspector.html',
  styleUrl: './area-inspector.scss',
})
export class AreaInspector {
  readonly release = input.required<Release>();
  readonly area = input.required<AreaSelection>();
  readonly closed = output<void>();
  readonly inspect = output<number>();
  readonly explore = output<void>();
  protected readonly i18n = inject(I18n);
  protected readonly placeLevelKey = placeLevelKey;
  protected readonly name = computed(() => {
    const area = this.area();
    return this.i18n.language() === 'en' ? (area.englishName ?? area.name) : area.name;
  });
  protected readonly exploreLabel = computed(() =>
    this.i18n.text('exploreRegion').replace('{where}', inRegion(this.name(), this.i18n.language())),
  );
  protected readonly totals = resource({
    params: () => ({ release: this.release(), area: this.area() }),
    loader: async ({ params: { release, area } }) => {
      const explorer = release.explorer;
      if (!explorer || !(await explorer.catalog()).levels.some(({ id }) => id === 'district'))
        return [];
      const table = await explorer.level('district', AREA_TOTALS);
      return areaTotals(table, area.id, area.level, release.units);
    },
  });
  protected readonly metricValue = inspectorMetricValue;

  protected statusText(status?: string): string {
    return statusText(this.i18n, status);
  }
}
