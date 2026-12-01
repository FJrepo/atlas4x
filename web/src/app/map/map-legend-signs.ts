import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, input } from '@angular/core';
import { I18n, type Message } from '../core/i18n/i18n';
import type { legendSigns } from './legend-signs';
import { MapScene } from './map-scene';
import { CROSSING_PAINT, HIGHWAY_PAINT, ROUTE_LINE_PAINT } from './route-style';

type Signs = ReturnType<typeof legendSigns>;
type Sign = Signs['base'][number] | Signs['optional'][number];

const signLabels: Record<Sign, Message> = {
  place: 'labelDots',
  population: 'bannerLegend',
  jobs: 'legendJobs',
  tertiary: 'legendTertiary',
  wonder: 'landmarkLegend',
  park: 'wonder_park',
  highway: 'highway',
  road: 'majorRoads',
  rail: 'railways',
  river: 'river',
  water: 'legendWater',
  border: 'border',
  trees: 'legendTrees',
  houses: 'legendHouses',
  states: 'stateBorders',
  roadCorridor: 'crossingRoad',
  railCorridor: 'crossingRail',
  tunnel: 'crossingTunnel',
  unesco: 'legendUnesco',
  lake: 'legendLake',
};

const lineColor = (color: number) => `#${color.toString(16).padStart(6, '0')}`;

@Component({
  selector: 'app-map-legend-signs',
  imports: [NgTemplateOutlet],
  templateUrl: './map-legend-signs.html',
  styleUrl: './map-legend-signs.scss',
})
export class MapLegendSigns {
  readonly signs = input.required<Signs>();
  protected readonly i18n = inject(I18n);
  protected readonly scene = inject(MapScene);
  protected readonly zoomHints = computed(() =>
    this.signs()
      .hints.map((hint) => this.i18n.text(hint))
      .join(', '),
  );
  private readonly signTitles: Partial<Record<Sign, Message>> = {
    jobs: 'mapChipJobs',
    tertiary: 'mapChipTertiary',
  };
  private readonly lineColors: Partial<Record<Sign, string>> = {
    road: lineColor(ROUTE_LINE_PAINT['roads-major'].color),
    rail: lineColor(ROUTE_LINE_PAINT.rail.color),
    roadCorridor: lineColor(CROSSING_PAINT.road),
    railCorridor: lineColor(CROSSING_PAINT.rail),
    tunnel: lineColor(CROSSING_PAINT.road),
  };
  protected readonly reliefNote = computed(() =>
    this.i18n
      .text('reliefNote')
      .replace(
        '{lighting}',
        this.scene.reliefLightingAvailable()
          ? this.i18n
              .text('reliefNoteLighting')
              .replace('{light}', this.i18n.text(`reliefLit_${this.scene.reliefPreset()}`))
          : '',
      ),
  );

  protected signLabel(sign: Sign): string {
    return this.i18n.text(signLabels[sign]);
  }

  protected signTitle(sign: Sign): string | null {
    const title = this.signTitles[sign];
    return title ? this.i18n.text(title) : null;
  }

  protected routeColor(sign: Sign): string | undefined {
    return sign === 'highway'
      ? lineColor(HIGHWAY_PAINT[this.scene.mapTheme().id].motorway)
      : this.lineColors[sign];
  }

  protected highwayCasing(sign: Sign): string | undefined {
    return sign === 'highway'
      ? lineColor(HIGHWAY_PAINT[this.scene.mapTheme().id].casing)
      : undefined;
  }
}
