import { NgTemplateOutlet } from '@angular/common';
import {
  Component,
  afterRenderEffect,
  computed,
  inject,
  signal,
  input,
  output,
  viewChild,
  type TemplateRef,
} from '@angular/core';
import { I18n, type Message } from './core/i18n/i18n';
import { ReleaseState } from './core/release/release-state';
import { AtlasLensMenu } from './atlas-lens-menu';
import { MapViewport } from './map/map-viewport';
import { MapScene } from './map/map-scene';
import type { ReliefPresetChoice } from './map/relief/relief-style';
type ReliefChoice = ReliefPresetChoice | 'auto';

interface LayerSwitch {
  label: Message;
  shortLabel?: Message;
  hint?: Message;
  available: boolean;
  checked: boolean;
  disabled?: boolean;
  change(checked: boolean): void;
}

@Component({
  selector: 'footer[appAtlasToolbar]',
  imports: [NgTemplateOutlet, AtlasLensMenu],
  templateUrl: './atlas-toolbar.html',
})
export class AtlasToolbar {
  readonly firstFrame = input(false);
  readonly zoomControls = input.required<TemplateRef<unknown>>();
  readonly help = output<Event>();
  readonly sources = output<Event>();
  protected readonly i18n = inject(I18n);
  protected readonly state = inject(ReleaseState);
  protected readonly map = inject(MapViewport);
  protected readonly scene = inject(MapScene);
  protected readonly dockLenses = computed(() => {
    const lenses = this.scene.quickLenses();
    return this.map.phoneControls() && lenses.length > 2
      ? lenses.filter(({ id }) => id !== 'passable')
      : lenses;
  });
  protected readonly groupedLens = computed(() => {
    const active = this.scene.activeLens();
    return active && !this.dockLenses().includes(active) ? this.i18n.label(active.label) : null;
  });

  readonly layerControls =
    viewChild.required<TemplateRef<{ lightMenuId: string }>>('layerControls');
  readonly layers = computed(() => {
    const current = this.state.release()!;
    const scene = this.scene;
    const layers: LayerSwitch[] = [
      {
        label: 'stateBorders',
        available: this.state.hasStates() && !!current.loadFragments,
        checked: scene.stateBordersVisible() || scene.stateBordersPending(),
        disabled: scene.stateBordersPending(),
        change: (checked: boolean) => scene.toggleStateBorders(checked),
      },
      {
        label: 'corridors',
        shortLabel: 'corridorsShort',
        hint: 'corridorsHint',
        available: current.hasEdges,
        checked: scene.corridorsVisible() || scene.corridorsPending(),
        disabled: scene.corridorsPending(),
        change: (checked: boolean) => scene.toggleCorridors(checked),
      },
      {
        label: 'transport',
        hint: 'transportHint',
        available:
          current.lines.available.has('roads-major') || current.lines.available.has('rail'),
        checked: scene.transportVisible(),
        change: (checked: boolean) => scene.setTransportVisible(checked),
      },
      {
        label: 'wondersMapLayer',
        shortLabel: 'wonders',
        available: !!(current.wonders?.length ?? current.overviewFeatures?.wonders),
        checked: scene.wonderMarkersVisible(),
        change: (checked: boolean) => scene.wonderMarkersVisible.set(checked),
      },
      {
        label: 'relief',
        available: scene.reliefAvailable(),
        checked: scene.reliefPreference(),
        change: (checked: boolean) => scene.setReliefVisible(checked),
      },
      {
        label: 'unescoMarkers',
        shortLabel: 'unescoShort',
        available: !!(current.unesco?.size ?? current.overviewFeatures?.unesco),
        checked: scene.unescoMarkersVisible(),
        change: (checked: boolean) => scene.unescoMarkersPreference.set(checked),
      },
      {
        label: 'lakeMarkers',
        shortLabel: 'lakes',
        available: !current.lakeShapes && !!current.lakes?.size,
        checked: scene.lakeMarkersVisible(),
        change: (checked: boolean) => scene.toggleLakeMarkers(checked),
      },
    ];
    return layers.filter((layer) => layer.available);
  });
  protected readonly activeLayers = computed(() => this.layers().filter(({ checked }) => checked));
  protected readonly dockLayerToggles = computed(() =>
    this.layers().filter(
      ({ label }) => label === 'transport' || label === 'wondersMapLayer' || label === 'relief',
    ),
  );
  protected readonly layerStatus = computed(() =>
    this.map.phoneControls()
      ? this.activeLayers()
      : this.activeLayers().filter((layer) => !this.dockLayerToggles().includes(layer)),
  );
  protected readonly activeLayersDescription = computed(() =>
    this.activeLayers()
      .map(({ label }) => this.i18n.text(label))
      .join(' · '),
  );
  protected readonly reliefChoices = ['auto', 'night', 'day', 'evening'] as const;
  protected readonly reliefLightText = computed(() =>
    this.i18n.text(this.reliefChoiceLabel(this.scene.reliefLightChoice() ?? 'auto')),
  );

  protected reliefChoiceLabel(choice: ReliefChoice) {
    return choice === 'auto' ? 'reliefLightAuto' : (`reliefLight_${choice}` as const);
  }

  protected chooseReliefLight(choice: ReliefChoice): void {
    this.scene.reliefLightChoice.set(choice === 'auto' ? null : choice);
  }

  private readonly choices = viewChild<AtlasLensMenu>('choices');
  protected readonly pendingMenu = signal<HTMLButtonElement | null>(null);

  constructor() {
    afterRenderEffect(() => {
      const trigger = this.pendingMenu();
      const choices = this.choices();
      if (trigger && choices) {
        this.pendingMenu.set(null);
        choices.menu().showPopover({ source: trigger });
      }
    });
  }

  protected revealActiveView(event: Event, menu: HTMLElement): void {
    if ((event as ToggleEvent).newState === 'open' && this.map.phoneControls()) {
      menu.querySelector('button[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' });
    }
  }

  protected prepareLensMenu(event: Event, trigger: HTMLButtonElement): void {
    if ((event as ToggleEvent).newState === 'open' && !this.choices()) {
      event.preventDefault();
      this.pendingMenu.update((pending) => (pending ? null : trigger));
    }
  }
}
