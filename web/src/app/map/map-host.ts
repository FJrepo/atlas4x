import {
  Component,
  computed,
  inject,
  input,
  output,
  viewChild,
  type ElementRef,
} from '@angular/core';
import { I18n } from '../core/i18n/i18n';
import { hexAt, neighbour, tileKey, type Direction } from '../core/grid/grid';
import { ReleaseState } from '../core/release/release-state';
import { inspectorMetricValue, metricValue, statusText } from '../core/tile-format';
import type { LandmarkHit } from './landmarks/pixi-landmarks';
import { MapScene } from './map-scene';
import { MapViewport } from './map-viewport';

const KEY_DIRECTIONS = new Map<string, Direction>([
  ['arrowleft', 'W'],
  ['arrowright', 'E'],
  ['q', 'NW'],
  ['e', 'NE'],
  ['z', 'SW'],
  ['c', 'SE'],
]);
@Component({
  selector: 'div[appMapHost]',
  templateUrl: './map-host.html',
  styles: `
    .riesenrad-target {
      position: absolute;
      z-index: 1;
      pointer-events: none;
      border: 0;
      border-radius: 0.25rem;
      padding: 0;
      background: transparent;
    }

    .riesenrad-target:focus-visible {
      outline: 2px solid var(--accent-strong);
      outline-offset: 2px;
    }
  `,
})
export class MapHost {
  readonly selection = input<{ key: string; municipality?: string } | null>(null);
  readonly selected = input<number | null>(null);
  readonly picked = output<{ index: number; repeat: boolean }>();
  readonly riesenradPicked = output<LandmarkHit>();
  readonly mapElement = viewChild.required<ElementRef<HTMLDivElement>>('mapElement');
  readonly tooltip = viewChild.required<ElementRef<HTMLDivElement>>('tooltip');
  protected readonly i18n = inject(I18n);
  protected readonly scene = inject(MapScene);
  private readonly map = inject(MapViewport);
  protected readonly riesenradTarget = this.map.riesenradTarget;
  protected readonly landmark = this.map.hoverLandmark;
  protected readonly place = this.map.hoverPlace;
  protected readonly placeBadges = this.map.placeBadges;
  private readonly state = inject(ReleaseState);
  protected readonly hover = computed(() => {
    const index = this.map.hoverIndex();
    const release = this.state.release();
    const metric = this.scene.activeMetric();
    const data = this.scene.activeValues();
    if (index === null || !release || !metric || !data) return null;
    const { q, r } = release.tiles;
    const terrainMetric = release.metricsById.get('terrain.class');
    const terrain = this.state.terrain()?.values[index];
    const lens = this.scene.activeLens()!;
    const value = data.values[index];
    return {
      key: tileKey(q[index], r[index]),
      municipality: this.state.tile(index).municipality,
      terrain:
        terrainMetric && terrain != null && metric !== terrainMetric
          ? metricValue(this.i18n, terrainMetric, terrain)
          : null,
      label: this.i18n.label(lens.label),
      value: value === null ? null : metricValue(this.i18n, metric, value, !!lens.perCapitaOf),
      unit:
        value !== null && metric.unit === 'monuments' && !lens.perCapitaOf
          ? inspectorMetricValue(this.i18n, metric, value).unit
          : this.scene.legendUnit(),
      status: data.status?.[index],
      fog: release.fogTiles[index],
    };
  });

  protected focusMap(event: PointerEvent): void {
    if (event.isPrimary) this.mapElement().nativeElement.focus({ preventScroll: true });
  }

  protected moveSelection(event: KeyboardEvent): void {
    if (!this.map.ready() || event.ctrlKey || event.altKey || event.metaKey) return;
    const direction = KEY_DIRECTIONS.get(event.key.toLowerCase());
    if (!direction) return;
    event.preventDefault();
    const release = this.state.release()!;
    const tiles = release.tiles;
    if (!tiles.count) return;
    const index = this.selected();
    if (index === null) {
      const view = this.map.renderer!.camera.getView();
      const { q, r } = hexAt(view.x, view.y);
      this.picked.emit({ index: tiles.byKey.get(tileKey(q, r)) ?? 0, repeat: event.repeat });
      return;
    }
    const { q, r } = neighbour(tiles.q[index], tiles.r[index], direction);
    const next = tiles.byKey.get(tileKey(q, r));
    if (next !== undefined) this.picked.emit({ index: next, repeat: event.repeat });
  }

  protected statusText(status?: string): string {
    return statusText(this.i18n, status);
  }

  protected ignoreRepeat(event: KeyboardEvent): void {
    if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
  }
}
