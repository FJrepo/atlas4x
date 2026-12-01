import { Component, inject, input } from '@angular/core';
import { I18n } from './core/i18n/i18n';
import type { Lens } from './core/release/release';
import { MapScene } from './map/map-scene';

@Component({
  selector: 'app-atlas-lens-menu',
  templateUrl: './atlas-lens-menu.html',
  host: { style: 'display:contents' },
})
export class AtlasLensMenu {
  readonly menu = input.required<HTMLElement>();
  protected readonly i18n = inject(I18n);
  protected readonly scene = inject(MapScene);
  protected chooseGroupedLens(lens: Lens): void {
    this.menu().hidePopover();
    void this.scene.changeLens(lens);
  }
}
