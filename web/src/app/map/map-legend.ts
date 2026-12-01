import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, input, signal } from '@angular/core';
import { I18n } from '../core/i18n/i18n';
import { ReleaseState } from '../core/release/release-state';
import { YieldIcon } from '../yields/yield-icon';
import { releaseYields } from '../yields/yields';
import { legendSigns } from './legend-signs';
import { TERRAIN_ORDER, type Swatch } from './lens-style';
import { MapScene } from './map-scene';
import { MapViewport } from './map-viewport';
import { MapLegendSigns } from './map-legend-signs';

@Component({
  selector: 'section[appMapLegend]',
  imports: [NgTemplateOutlet, MapLegendSigns, YieldIcon],
  templateUrl: './map-legend.html',
  styleUrl: './map-legend.scss',
})
export class MapLegend {
  readonly embedded = input(false);
  protected readonly i18n = inject(I18n);
  protected readonly scene = inject(MapScene);
  private readonly release = inject(ReleaseState).release;
  protected readonly map = inject(MapViewport);
  protected readonly signsOpen = signal(false);
  protected readonly signs = computed(() => {
    const scene = this.scene;
    return legendSigns(
      this.map.view()?.zoom ?? 0,
      {
        lines: scene.lineLayers(),
        routes: this.map.routeLines(),
        transport: scene.transportVisible(),
        places: scene.hasPlaceLabels(),
        chips: scene.bannerChipsActive(),
        wonders: scene.landmarksShown(),
        parks: scene.parksShown(),
        states: scene.stateBordersVisible(),
        corridors: scene.corridorsVisible(),
        unesco:
          scene.unescoMarkersVisible() &&
          !!(this.release()?.unesco?.size ?? this.release()?.overviewFeatures?.unesco),
        lakes: scene.lakeMarkersVisible(),
        lakeShapes: !!this.release()?.lakeShapes?.length,
      },
      scene.activeLens()?.metric === 'terrain.class',
    );
  });
  protected readonly terrain = computed(() => this.scene.activeLens()?.metric === 'terrain.class');
  protected readonly terrainIndex = (code?: string): number => TERRAIN_ORDER.indexOf(code ?? '');
  protected readonly hasLakeShapes = computed(() => !!this.release()?.lakeShapes?.length);
  protected swatchColor(swatch: Swatch): string {
    return this.terrain() && swatch.code === 'water' && this.hasLakeShapes()
      ? this.scene.mapTheme().lakeFill
      : swatch.color;
  }
  protected readonly singleYield = computed(() => {
    const current = this.scene.activeYield();
    return current === 'total' ? null : current;
  });
  protected readonly yieldNames = computed(() =>
    releaseYields(this.scene.activeYield() === 'total' ? this.release() : null),
  );
  protected readonly unit = computed(() => {
    const metric = this.scene.activeMetric();
    if (this.terrain()) return '';
    if (metric?.unit === 'share') return '%';
    const unit = this.scene.legendUnit();
    return unit && metric?.kind === 'extensive' && !this.scene.activeLens()?.perCapitaOf
      ? this.i18n.text('legendPerTile').replace('{unit}', unit)
      : unit;
  });
  protected rangeLabel(swatch: Swatch): string {
    const lower = swatch.range?.lower;
    const upper = swatch.range?.upper;
    const unit = this.unit() === '%' || this.terrain() ? '' : this.unit();
    let text = this.i18n.label(swatch.label);
    if (lower && upper) {
      text = this.i18n
        .text('legendRangeTo')
        .replace('{low}', this.i18n.label(lower))
        .replace('{high}', this.i18n.label(upper));
    } else if (lower) {
      text = this.i18n.text('legendAtLeast').replace('{value}', this.i18n.label(lower));
    } else if (upper) {
      text = this.i18n.text('legendBelow').replace('{value}', this.i18n.label(upper));
    }
    return [text, unit].filter(Boolean).join(' ');
  }

  protected trackSigns(event: Event): void {
    this.signsOpen.set((event as ToggleEvent).newState === 'open');
  }
}
