import { DOCUMENT, NgTemplateOutlet } from '@angular/common';
import {
  afterNextRender,
  afterRenderEffect,
  Component,
  effect,
  Injector,
  inject,
  linkedSignal,
  signal,
  computed,
  untracked,
  viewChild,
  ViewEncapsulation,
  ElementRef,
} from '@angular/core';
import { AdvisorsPanel } from './advisors/advisors-panel';
import { AreaInspector, type AreaSelection } from './area-inspector';
import { AtlasDialogs, type AtlasDialogRequest } from './atlas-dialogs';
import { AtlasHeader } from './atlas-header';
import { AtlasSourceStatus } from './atlas-source-status';
import { AtlasToolbar } from './atlas-toolbar';
import { CitiesIndex, type CitiesSelection } from './city/cities-index';
import { CityPanel } from './city/city-panel';
import type { CityTab } from './city/city-tabs';
import { AtlasLink } from './core/atlas-link';
import { needsPlaceMembership, type DeepLink } from './core/deep-link';
import { center, type Point } from './core/grid/grid';
import { I18n, type Message } from './core/i18n/i18n';
import type { ExplorerLevel, ExplorerUnit } from './core/release/explorer-data';
import {
  inspectedPlace,
  inspectorPlaceName,
  municipalityOnMap,
  type InspectedPlace,
} from './core/release/inspected-place';
import { englishAdminName, type Place } from './core/release/places';
import type { AdminUnit, Release } from './core/release/release';
import { ReleaseState } from './core/release/release-state';
import { RiesenradEggState } from './eggs/riesenrad-egg-state';
import { RIESENRAD_ID } from './eggs/riesenrad-id';
import { RiesenradEgg } from './eggs/riesenrad-egg';
import { RiesenradMap } from './eggs/riesenrad-map';
import { ExplorerSession } from './explorer/explorer-session';
import { ExplorerPanel } from './explorer/explorer-panel';
import { publishAtlasHook } from './map/atlas-hook';
import { tileBounds } from './map/map-fit';
import { AtlasStartup } from './map/atlas-startup';
import type { LandmarkHit } from './map/landmarks/pixi-landmarks';
import { MapHost } from './map/map-host';
import { MapLegend } from './map/map-legend';
import { MapScene } from './map/map-scene';
import { MapViewport } from './map/map-viewport';
import { viewportLocations } from './map/viewport-location';
import type { ScreenArea } from './map/place-labels';
import { StrategyLegend } from './strategy/strategy-legend';
import { StrategyClient } from './strategy/strategy-client';
import { TileInspector } from './tile-inspector';
import { WondersIndex, type WonderSelection } from './wonders/wonders-index';
import { REACH_LENS } from './strategy/strategy-lenses';

import type { FirstTour, Stop, Decision } from './tour/first-tour';
import { takeTourEntry } from './tour/tour-entry';
import { TourGuide } from './tour/tour-guide';
import { TourStory } from './tour/tour-story';

@Component({
  selector: 'app-root',
  imports: [
    TourGuide,
    TourStory,
    AtlasDialogs,
    AtlasHeader,
    AtlasSourceStatus,
    AtlasToolbar,
    MapHost,
    MapLegend,
    NgTemplateOutlet,
    TileInspector,
    RiesenradEgg,
    RiesenradMap,
    AreaInspector,
    StrategyLegend,
    ExplorerPanel,
    CityPanel,
    CitiesIndex,
    AdvisorsPanel,
    WondersIndex,
  ],
  providers: [
    AtlasLink,
    ReleaseState,
    MapViewport,
    MapScene,
    AtlasStartup,
    StrategyClient,
    RiesenradEggState,
  ],
  templateUrl: './app.html',
  styleUrls: [
    './app.scss',
    './inspector-layout.scss',
    './inspector-metrics.scss',
    './map/map-overlays.scss',
    './overlays.scss',
    './atlas-header.scss',
    './look.scss',
    './atlas-toolbar.scss',
    './atlas-toolbar-wide.scss',
    './atlas-toolbar-phone.scss',
  ],
  encapsulation: ViewEncapsulation.None,
  host: {
    '(window:keydown.escape)': 'escape($event)',
    '(window:keydown)': 'shortcut($event)',
  },
})
export class App {
  protected readonly i18n = inject(I18n);
  private readonly failedPlace = signal<{ link: DeepLink; error: unknown } | null>(null);
  protected readonly placeNotice = this.failedPlace.asReadonly();
  protected readonly state = inject(ReleaseState);
  protected readonly scene = inject(MapScene);
  protected readonly link = inject(AtlasLink);
  protected readonly map = inject(MapViewport);
  protected readonly riesenradEgg = inject(RiesenradEggState);
  protected readonly tourViewReady = computed(() => typeof this.riesenradEgg.state() === 'object');
  private readonly window = inject(DOCUMENT).defaultView!;
  protected readonly tour = signal<FirstTour | null>(null);
  protected readonly tourStop = computed(() => this.tour()?.stop() ?? null);
  private welcomeCancelled = false;
  private readonly guide = viewChild<TourGuide>('tourGuide');
  private readonly tourFocusPending = signal(false);
  private tourTrigger?: HTMLElement;

  private readonly injector = inject(Injector);
  protected readonly startup = inject(AtlasStartup);
  private readonly mapHost = viewChild.required(MapHost);
  private readonly mapSpace = viewChild.required<ElementRef<HTMLDivElement>>('mapSpace');
  protected readonly toolbar = viewChild(AtlasToolbar);
  private readonly header = viewChild.required(AtlasHeader);
  private readonly dialogs = viewChild<AtlasDialogs>('dialogs');
  protected readonly dialogRequest = signal<AtlasDialogRequest | null>(null);
  private readonly inspector = viewChild('inspector', { read: ElementRef<HTMLElement> });
  private readonly cityPanel = viewChild<ElementRef<HTMLElement>>('cityPanel');
  private revealSelection: 'tile' | Point | null = null;
  protected readonly wonderDetails = signal<WonderSelection | undefined>(undefined);
  private placeRequest = 0;
  protected readonly region = signal<AreaSelection | undefined>(undefined);
  private readonly areaPanel = viewChild<ElementRef<HTMLElement>>('areaPanel');
  private readonly explorer = new ExplorerSession();
  protected readonly explorerLevel = this.explorer.level;
  protected readonly explorerUnit = signal<string | null>(null);
  protected readonly explorerAnalysis = this.explorer.analysis;
  protected readonly explorerScatter = computed(() => this.explorerAnalysis().scatter !== null);
  protected readonly wondersOpen = signal(false);
  protected readonly advisorsOpen = signal(false);
  protected readonly advisorScope = signal<string | null>(null);
  protected readonly citiesOpen = signal(false);
  protected readonly cityId = signal<string | null>(null);
  protected readonly cityTab = signal<CityTab>('overview');
  protected readonly mappedPlace = signal<InspectedPlace | undefined>(undefined);
  private readonly selectedMunicipality = computed(() => {
    const place = this.mappedPlace();
    return this.cityId() ?? (place?.level === 'municipality' ? place.id : null);
  });
  protected readonly shortPanel = computed(() => {
    if (!this.map.shortScreen() || this.tourStop() !== null || this.riesenradEgg.showing())
      return null;
    const area = this.region();
    const level = this.explorerLevel();
    if (area && level !== 'municipality') return 'region';
    if (level) return 'explorer';
    if (this.cityId()) return 'city';
    return this.selected() !== null ? 'inspector' : null;
  });
  protected readonly shortMap = linkedSignal({
    source: this.shortPanel,
    computation: () => false,
  });
  protected readonly panelOnly = computed(() => !!this.shortPanel() && !this.shortMap());
  protected readonly panelToggle = computed(() => {
    const panel = this.shortPanel();
    if (!panel) return null;
    if (!this.shortMap()) return { label: this.i18n.text('cityMapShort'), target: 'atlas-map' };
    const labels: Record<typeof panel, Message> = {
      explorer: 'explorer',
      city: 'cityView',
      region: 'workspaceRegion',
      inspector: 'inspector',
    };
    return { label: this.i18n.text(labels[panel]), target: `atlas-${panel}` };
  });
  protected readonly phoneCityControls = computed(
    () =>
      this.map.phoneControls() &&
      !this.map.shortScreen() &&
      !!this.cityId() &&
      !this.explorerLevel(),
  );
  private cityUnit?: ExplorerUnit;
  private restoreCityView = false;
  private resumeExplorerOnCityClose = false;
  protected readonly selected = signal<number | null>(null);
  protected readonly selection = computed(() => {
    const index = this.selected();
    const release = this.state.release();
    if (!release || index === null) return null;
    const tile = this.state.tile(index);
    const municipalityId =
      this.cityId() ?? (this.explorerLevel() === 'municipality' ? this.explorerUnit() : null);
    const municipality = municipalityId
      ? release.units.find(({ id }) => id === municipalityId)?.name
      : undefined;
    return {
      ...tile,
      municipality: inspectorPlaceName(
        this.mappedPlace(),
        municipality ?? tile.municipality,
        this.i18n.language(),
      ),
    };
  });

  private readonly viewportUnit = signal<AdminUnit | undefined>(undefined);
  private readonly viewportLocation = computed(() => {
    const release = this.state.release();
    return release
      ? viewportLocations(
          release.tiles,
          release.units,
          (index) => (release.fogTiles[index] ? undefined : this.state.municipalityAt(index)),
          new Set(
            release.manifest.countries.filter(({ role }) => role === 'full').map(({ iso }) => iso),
          ),
        )
      : undefined;
  });
  protected readonly headerLocation = computed(() => {
    const language = this.i18n.language();
    const region = this.region();
    const place = this.mappedPlace();
    const selection = place ?? region;
    const units = this.state.release()?.units;
    const selected = this.selected();
    const unitId = this.selectedMunicipality() ?? region?.id;
    if (place && place.level !== 'municipality') {
      return (language === 'en' ? place.englishName : undefined) || place.name;
    }
    const unit = unitId
      ? units?.find(({ id }) => id === unitId)
      : selected === null
        ? this.viewportUnit()
        : this.state.municipalityAt(selected);
    if (unit) return (language === 'en' ? englishAdminName(unit) : unit.label?.de) || unit.name;
    if (selection) return (language === 'en' ? selection.englishName : undefined) || selection.name;
    return undefined;
  });

  private selectionName(): string | undefined {
    if (this.riesenradEgg.showing() || this.phoneCityControls()) return;
    const selection = this.selection();
    return selection?.municipality ?? selection?.key;
  }

  constructor() {
    const entry = takeTourEntry(this.window);
    if (entry.open) {
      void this.loadTour(entry.demo).then((tour) => {
        if (entry.demo || !this.welcomeCancelled) tour.go(0);
      });
    }
    afterRenderEffect(() => {
      if (this.tourFocusPending() && this.guide()) {
        this.guide()!.focus();
        this.tourFocusPending.set(false);
      }
    });
    afterRenderEffect(() => {
      const guide = this.guide();
      if (!this.map.ready()) return;
      if (guide && untracked(() => this.tourStop() === 0 && !this.tour()?.paused())) this.fit();
      else if (!guide) this.map.measureLayout(false);
    });
    afterRenderEffect(() => {
      const request = this.dialogRequest();
      const dialogs = this.dialogs();
      if (request && dialogs) {
        untracked(() => dialogs.open(request));
        this.dialogRequest.set(null);
      }
    });

    publishAtlasHook(
      () => this.canvas(),
      computed(() => this.selection()?.key ?? null),
    );
    this.link.connect(
      () =>
        this.map.ready()
          ? {
              releaseId: this.state.releaseSelection() ?? null,
              lens: this.scene.activeLens()?.id ?? null,
              tile: this.selection()?.key ?? null,
              explorer: this.explorerLevel(),
              analysis: this.explorerAnalysis(),
              unit: this.explorerUnit(),
              city: this.cityId(),
              cityTab: this.cityTab(),
              place: this.mappedPlace()?.id ?? this.placeNotice()?.link.place ?? null,
              riesenrad: this.tourStop() === null && this.riesenradEgg.state() !== 'idle',
              region: this.region()?.id ?? this.placeNotice()?.link.region ?? null,
              layers: this.scene.layerLink(),
              ...this.scene.strategyLink(),
            }
          : undefined,
      () => {
        this.map.view();
        return this.map.renderer?.camera.getView();
      },
      () => this.state.release()?.manifest.releaseId,
      (link, current) => this.restoreHistory(link, current),
    );
    effect(() => {
      this.explorerAnalysis();
      this.cityTab();
      this.scene.layerLink();
      untracked(() => this.link.sync());
    });
    effect(() => {
      if (!this.map.ready()) return;
      const index = this.selected();
      const name = this.selectionName();
      const municipality = this.selectedMunicipality();
      untracked(() => this.map.renderer?.setSelection(index, name, municipality ?? undefined));
    });
    effect((onCleanup) => {
      const bounds = this.map.visibleBounds();
      if (!bounds) return;
      const timer = setTimeout(() => {
        this.viewportUnit.update((previous) => this.viewportLocation()?.(bounds, previous));
      }, 240);
      onCleanup(() => clearTimeout(timer));
    });
    effect(() => {
      if (this.map.view()) this.link.viewChanged();
    });
    effect(() => {
      if (this.map.ready()) this.map.renderer?.camera.setPanInertia(!this.tour()?.paused());
    });
    effect(() => {
      if (!this.map.ready()) return;
      const stop = this.tour()?.paused() ? null : this.tourStop();
      this.map.renderer?.setTourTarget(
        stop === 2 ? 'field' : stop === 4 && !this.tourViewReady() ? 'wheel' : null,
      );
    });
    afterNextRender(
      () =>
        void this.startup.load({
          canvas: this.canvas(),
          workspace: this.mapSpace().nativeElement,
          tooltip: this.mapHost().tooltip().nativeElement,
          pick: (index, municipality, feature, landmark) => {
            if (landmark?.wonderId === RIESENRAD_ID) {
              this.pickRiesenrad(landmark);
              return;
            }
            this.riesenradEgg.resetGesture();
            this.placeRequest++;
            if (municipality && this.state.release()?.explorer && !this.scene.strategyActive()) {
              this.openCity(municipality, { tile: index });
            } else if (feature && !(this.scene.strategyActive() && feature.startsWith('lake:'))) {
              const place = this.state.places().find(({ id }) => id === feature);
              if (place) this.selectPlace(place, index);
              else this.pickHex(index);
            } else this.pickHex(index);
          },
          restore: (release, tile) => this.restoreSelection(release, tile),
          openLinkedView: (current) => this.openLinkedRiesenrad(this.link.initial, current),
          reveal: () => {
            if (this.riesenradEgg.showing() && !this.tour()?.paused())
              this.riesenradEgg.frameHorizon();
            else this.revealSelected();
          },
        }),
    );
  }

  protected pickRiesenrad(target: LandmarkHit, keyboard = false): void {
    this.pauseTour();
    this.placeRequest++;
    this.riesenradEgg.activate(target, () => {
      const id = `site:${target.wonderId}`;
      if (this.selected() === target.tile && this.mappedPlace()?.id === id) return;
      const place = this.state.places().find((place) => place.id === id);
      const mapped = place && inspectedPlace(place);
      const focusInspector = !keyboard && this.riesenradEgg.state() !== 'running';
      if (mapped) this.openMappedPlace(mapped, { tile: target.tile, focusInspector });
      else this.link.visit(() => this.select(target.tile));
    });
  }

  private canvas(): HTMLDivElement {
    return this.mapHost().mapElement().nativeElement;
  }

  private async loadTour(demo = false): Promise<FirstTour> {
    const existing = this.tour();
    if (existing) return existing;
    const { FirstTour } = await import('./tour/first-tour');
    const tour = this.tour() ?? new FirstTour(this.window, this.state.release, demo);
    this.tour.set(tour);
    return tour;
  }

  protected pauseTour(): void {
    this.welcomeCancelled = true;
    const tour = this.tour();
    if (!tour || tour.stop() === null) return;
    this.revealSelection = null;
    if (this.tourStop() === 4) this.riesenradEgg.close();
    tour.pause();
    // Stop collecting fling velocity before the pointer can move again.
    if (tour.paused() && this.map.ready()) this.map.renderer?.camera.setPanInertia(false);
  }

  protected pickHex(index: number | null, repeat = false): void {
    this.placeRequest++;
    if (index === this.selected() && !this.cityId() && !this.mappedPlace()) return;
    if (index === null || repeat) this.select(index);
    else this.link.visit(() => this.select(index));
  }

  protected goToStop(stop: Stop): void {
    const release = this.state.release();
    const tour = this.tour();
    if (!tour || !release || !this.map.ready()) return;
    this.placeRequest++;
    this.hideExplorer();
    const { lens, city, station, tile, fit } = tour.navigate(stop, release);
    this.riesenradEgg.close();
    if (lens) void this.scene.changeLens(lens);
    if (stop === 3) this.cityTab.set('overview');
    if (stop === 4) this.scene.wonderMarkersVisible.set(true);
    if (city) {
      this.openCity(city, { tile });
      this.revealSelection = null;
    } else this.select(tile, { keepView: true });
    if (fit || station !== undefined) {
      afterNextRender(
        () => {
          if (this.tourStop() !== stop || this.tour()?.paused()) return;
          if (fit) this.fit();
          else if (station !== undefined) {
            const cityBounds =
              city && this.cityUnit && tileBounds(release.tiles, this.cityUnit.tiles);
            const bounds = cityBounds || tour.stationBounds(stop, station);
            if (bounds) this.map.frameBounds(bounds, stop === 4 ? 135 : 66);
          }
        },
        { injector: this.injector },
      );
    }
    this.focusTour();
  }

  protected focusTour(): void {
    this.tourFocusPending.set(true);
  }

  protected async calculateView(): Promise<void> {
    await this.riesenradEgg.open();
    if (this.tourStop() !== 4 || this.tour()?.paused()) return;
    afterNextRender(
      () => {
        if (this.tourStop() === 4 && !this.tour()?.paused()) this.riesenradEgg.frameHorizon();
      },
      { injector: this.injector },
    );
    this.focusTour();
  }

  protected async replayTour(trigger?: HTMLElement): Promise<void> {
    if (!this.map.ready()) return;
    this.welcomeCancelled = true;
    await this.loadTour();
    this.tourTrigger = trigger;
    this.goToStop(0);
  }

  protected endTour(decision: Decision): void {
    const finished = this.tourStop() === 5 && !this.tour()?.paused();
    const phone = this.map.phoneControls();
    const revision = this.map.phoneTourViewRevision;
    if (this.tourStop() === 4) this.riesenradEgg.close();
    this.tourFocusPending.set(false);
    this.tour()?.end(decision);
    if (phone && revision !== undefined) {
      afterNextRender(
        {
          read: () => {
            if (!this.guide()) this.map.refitAfterPhoneTour(revision);
          },
        },
        { injector: this.injector },
      );
    } else if (!phone && finished) {
      afterNextRender(() => this.fit(), { injector: this.injector });
    }
    (this.tourTrigger?.isConnected ? this.tourTrigger : this.canvas()).focus({
      preventScroll: true,
    });
    this.tourTrigger = undefined;
  }

  protected tourDirectory(which: 'wonders' | 'advisors'): void {
    this.pauseTour();
    (which === 'wonders' ? this.wondersOpen : this.advisorsOpen).set(true);
  }

  private restoreSelection(release: Release, tile: number | null, link = this.link.initial) {
    this.wonderDetails.set(undefined);
    this.riesenradEgg.resetGesture();
    this.riesenradEgg.close();
    this.resumeExplorerOnCityClose = false;
    this.shortMap.set(false);
    const searchError = needsPlaceMembership(link, tile) ? this.state.searchError() : null;
    this.failedPlace.set(searchError ? { link, error: searchError } : null);
    const place =
      !searchError && !link.city && link.place
        ? inspectedPlace(this.state.places().find(({ id }) => id === link.place))
        : undefined;
    this.revealSelection = !link.view && place?.level !== 'lake' ? 'tile' : null;
    const selected =
      place && (tile === null || !place.regionTiles.includes(tile)) ? place.tile : tile;
    this.mappedPlace.set(place);
    this.selected.set(selected);
    this.region.set(
      !searchError && !place && tile === null && !link.city && link.region
        ? this.state
            .places()
            .find(
              (place): place is Place & AreaSelection =>
                place.id === link.region && this.isArea(place),
            )
        : undefined,
    );
    this.explorer.restore(release.explorer ? link.explorer : null, link.analysis);
    this.cityUnit = this.cityUnit?.id === link.city ? this.cityUnit : undefined;
    this.cityId.set(release.explorer ? link.city : null);
    this.cityTab.set(link.cityTab);
    this.restoreCityView = link.view !== null;
    this.explorerUnit.set(
      this.explorerLevel() === 'municipality'
        ? (this.selectedMunicipality() ?? link.unit)
        : this.explorerLevel()
          ? link.unit
          : null,
    );
    const area = this.region() ?? place;
    return {
      outline: area?.regionTiles,
      outlineLevel: area?.level,
      index: selected,
      name: inspectorPlaceName(place, undefined, this.i18n.language()),
    };
  }

  private async restoreHistory(link: DeepLink, current: () => boolean): Promise<void> {
    this.pauseTour();
    this.placeRequest++;
    const release = this.state.release();
    const renderer = this.map.renderer;
    if (!release || !renderer || !this.map.ready()) return;
    this.scene.cancelPendingLens();
    const tile = link.tile ? (release.tiles.byKey.get(link.tile) ?? null) : null;
    if (needsPlaceMembership(link, tile)) await this.state.prepareSearch(release);
    if (!current()) return;
    this.wondersOpen.set(false);
    this.citiesOpen.set(false);
    this.advisorsOpen.set(false);
    this.dialogRequest.set(null);
    this.dialogs()?.closeOpenDialogs();
    const { outline, outlineLevel } = this.restoreSelection(release, tile, link);
    renderer.setSelection(
      this.selected(),
      this.selectionName(),
      this.selectedMunicipality() ?? undefined,
    );
    renderer.setUnitOutline(outline ?? this.cityUnit?.tiles ?? [], outlineLevel);
    this.scene.applyLayerChoices(link.layers);
    const restoreView = () => {
      if (!current()) return;
      this.map.measureLayout(false);
      this.map.fit(outline && tileBounds(release.tiles, outline));
      if (link.view) renderer.camera.setView(link.view);
      else this.revealSelected();
    };
    restoreView();
    afterNextRender({ read: restoreView }, { injector: this.injector });
    await Promise.all([
      this.scene.restoreLayerOverlays(link.layers),
      this.scene.restoreLens(release, link, current),
    ]);
    await this.openLinkedRiesenrad(link, current);
  }

  private async openLinkedRiesenrad(link: DeepLink, current: () => boolean): Promise<void> {
    if (!link.riesenrad || !current() || this.mappedPlace()?.id !== `site:${RIESENRAD_ID}`) return;
    await this.riesenradEgg.open(null);
    if (current() && !link.view) this.riesenradEgg.frameHorizon();
  }

  protected async retryLinkedPlace(): Promise<void> {
    const pending = this.placeNotice();
    const release = this.state.release();
    if (!pending || !release) return;
    await this.state.prepareSearch(release);
    if (this.placeNotice() !== pending || this.state.searchError()) return;
    this.failedPlace.set(null);
    const { place: placeId, region: regionId, tile, view } = pending.link;
    const match = this.state.places().find(({ id }) => id === (placeId ?? regionId));
    if (match && !placeId && this.isArea(match)) {
      this.region.set(match);
      this.map.renderer?.setUnitOutline(match.regionTiles, match.level);
      if (!view) this.frameArea(match, release);
    } else {
      const place = inspectedPlace(match);
      if (place) {
        const linkedTile = tile && release.tiles.byKey.get(tile);
        const index =
          typeof linkedTile === 'number' && place.regionTiles.includes(linkedTile)
            ? linkedTile
            : place.tile;
        this.select(index, { place, keepExplorerUnit: true, keepView: true });
        if (!view) {
          afterNextRender(
            {
              read: () => {
                if (this.mappedPlace() !== place) return;
                this.map.measureLayout(false);
                const bounds = tileBounds(release.tiles, place.regionTiles);
                if (bounds) this.map.fit(bounds);
              },
            },
            { injector: this.injector },
          );
        }
      }
    }
    this.link.sync();
  }

  protected openHelp(event?: Event): void {
    this.dialogRequest.set({
      kind: 'help',
      trigger: event?.currentTarget as HTMLElement | undefined,
    });
  }

  protected openSources(event: Event, source?: string): void {
    event.preventDefault();
    this.dialogRequest.set({
      kind: 'sources',
      trigger: event.currentTarget as HTMLElement,
      source,
    });
  }

  /** Global shortcuts: "/" focuses place search, "?" opens Help. */
  protected shortcut(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, select, textarea, [contenteditable="true"], dialog[open]')) return;
    if (event.key === '/') {
      event.preventDefault();
      this.pauseTour();
      this.header().focusSearch();
    } else if (event.key === '?') {
      event.preventDefault();
      this.pauseTour();
      this.openHelp();
    }
  }

  protected toggleExplorer(): void {
    if (this.shortMap() && this.shortPanel() === 'explorer') {
      this.shortMap.set(false);
      return;
    }
    if (this.explorerLevel()) {
      this.closeExplorer();
      return;
    }
    if (this.map.compactWorkspace()) this.riesenradEgg.close();
    this.resumeExplorerOnCityClose = false;
    this.explorer.open(this.map.compactWorkspace() && this.cityId() ? 'municipality' : undefined);
    this.syncExplorerSelection();
  }

  protected closeExplorer(): void {
    this.hideExplorer();
    this.header().focusTrigger('explorer');
  }

  private hideExplorer(): void {
    this.explorer.close();
    this.clearExplorerUnit();
  }

  protected setExplorerLevel(level: ExplorerLevel): void {
    if (level === this.explorerLevel()) return;
    this.explorer.open(level);
    this.syncExplorerSelection();
  }

  private syncExplorerSelection(): void {
    const level = this.explorerLevel();
    const region = this.region();
    this.explorerUnit.set(
      level === 'municipality'
        ? this.selectedMunicipality()
        : region && region.level === level
          ? region.id
          : null,
    );
    this.refreshUnitOutline();
    this.link.sync();
  }

  protected exploreRegion(area: AreaSelection): void {
    this.link.visit(() => {
      this.explorer.openRegion(area.id);
      this.syncExplorerSelection();
    });
    afterNextRender(
      () =>
        this.window.document.getElementById('atlas-explorer')?.querySelector('input')?.focus({
          preventScroll: true,
        }),
      { injector: this.injector },
    );
  }

  protected resetExplorer(): void {
    this.explorer.reset();
    this.syncExplorerSelection();
  }

  protected clearExplorerUnit(): void {
    this.explorerUnit.set(null);
    this.refreshUnitOutline();
    this.link.sync();
  }

  private refreshUnitOutline(): void {
    const area = this.region() ?? this.mappedPlace();
    this.map.renderer?.setUnitOutline(area?.regionTiles ?? this.cityUnit?.tiles ?? [], area?.level);
  }

  protected selectExplorerUnit(unit: ExplorerUnit): void {
    if (this.explorerLevel() === 'municipality') {
      this.openCity(unit.id, { unit });
      return;
    }
    this.link.visit(() => this.focusExplorerUnit(unit));
  }

  protected showExplorerUnitOnMap(unit: ExplorerUnit): void {
    if (this.explorerLevel() === 'municipality') {
      this.openMappedPlace(municipalityOnMap(unit));
    } else {
      this.selectExplorerUnit(unit);
    }
  }

  protected restoreExplorerUnit(unit: ExplorerUnit): void {
    if (!this.placeNotice() && !this.cityId() && !this.region() && !this.mappedPlace()) {
      this.focusExplorerUnit(unit, !this.revealSelection);
    }
  }

  private focusExplorerUnit(unit: ExplorerUnit, keepView = false): void {
    if (this.explorerLevel() === 'district') {
      this.openArea(
        {
          id: unit.id,
          name: unit.name,
          iso: unit.id.split(':')[0],
          level: 'district',
          regionTiles: unit.tiles,
          tile: unit.labelTile,
        },
        keepView,
      );
      return;
    }
    this.explorerUnit.set(unit.id);
    this.select(unit.labelTile, { keepExplorerUnit: true, keepView });
    this.map.renderer?.setUnitOutline(unit.tiles);
  }

  protected openCity(
    id: string,
    {
      unit,
      tile = null,
      focus = false,
    }: {
      unit?: ExplorerUnit;
      tile?: number | null;
      focus?: boolean;
    } = {},
  ): void {
    if (!this.map.ready()) return;
    const explorerWasOpen = this.explorerLevel() !== null;
    this.link.visit(() => this.showCity(id, unit, tile));
    if (focus || (explorerWasOpen && this.map.compactWorkspace())) {
      afterNextRender(() => this.cityPanel()?.nativeElement.focus({ preventScroll: true }), {
        injector: this.injector,
      });
    }
  }

  private showCity(id: string, unit: ExplorerUnit | undefined, tile: number | null): void {
    this.restoreCityView = false;
    const resolved = this.cityUnit?.id === id ? this.cityUnit : undefined;
    this.cityId.set(id);
    this.shortMap.set(false);
    if (this.explorerLevel() && this.map.compactWorkspace()) {
      this.resumeExplorerOnCityClose = true;
      this.hideExplorer();
    }
    this.explorerUnit.set(this.explorerLevel() === 'municipality' ? id : null);
    if (resolved) {
      this.map.renderer?.setUnitOutline(resolved.tiles);
      this.select(resolved.labelTile, { keepExplorerUnit: true, keepCity: true });
    } else {
      this.cityUnit = undefined;
      this.map.renderer?.setUnitOutline([]);
      if (unit) this.resolveCity(unit);
      else this.select(tile, { keepExplorerUnit: true, keepCity: true });
    }
  }

  protected resolveCity(unit: ExplorerUnit): void {
    if (unit.id !== this.cityId() || this.cityUnit?.id === unit.id) return;
    this.cityUnit = unit;
    this.map.renderer?.setUnitOutline(unit.tiles);
    const restore = this.restoreCityView;
    this.restoreCityView = false;
    const selected = this.selected();
    const tile =
      restore && selected !== null && unit.tiles.includes(selected) ? selected : unit.labelTile;
    const touring = this.tourStop() === 3 && !this.tour()?.paused();
    this.select(tile, {
      keepExplorerUnit: true,
      keepCity: true,
      keepView: restore || touring,
    });
    if (touring) {
      afterNextRender(
        () => {
          if (this.cityUnit !== unit || this.tourStop() !== 3 || this.tour()?.paused()) return;
          const release = this.state.release();
          const bounds = release && tileBounds(release.tiles, unit.tiles);
          if (bounds) this.map.frameBounds(bounds, 66);
        },
        { injector: this.injector },
      );
    }
  }

  protected closeWonders(selection?: WonderSelection): void {
    this.wondersOpen.set(false);
    if (!selection) {
      this.header().focusTrigger('wonders');
      return;
    }
    const { id, target, tile, point } = selection;
    const place = inspectedPlace(this.state.places().find((place) => place.id === `site:${id}`));
    this.link.visit(() => {
      this.scene.wonderMarkersVisible.set(true);
      if (this.explorerLevel() && this.map.compactWorkspace()) this.hideExplorer();
      this.select(tile, { place, wonderPoint: point });
      if (target === 'detail') this.wonderDetails.set(selection);
      if (target === 'map' && this.map.shortScreen()) this.shortMap.set(true);
    });
    afterNextRender(
      () => {
        const panel: HTMLElement | undefined = this.inspector()?.nativeElement;
        const focus =
          target === 'map'
            ? this.canvas()
            : (panel?.querySelector<HTMLElement>('.inspector-body') ?? panel);
        focus?.focus({ preventScroll: true });
      },
      { injector: this.injector },
    );
  }

  protected closeAdvisors(municipalityId?: string): void {
    this.advisorsOpen.set(false);
    if (municipalityId) this.openCity(municipalityId, { focus: true });
    else this.header().focusTrigger('advisors');
  }

  protected closeCities(selection?: CitiesSelection): void {
    this.citiesOpen.set(false);
    if (!selection) {
      this.header().focusTrigger('cities');
    } else if (selection.target === 'city') {
      const { unit } = selection;
      this.openCity(unit.id, { unit, focus: true });
    } else {
      this.openMappedPlace(municipalityOnMap(selection.unit));
    }
  }

  protected closeCity(inspect = false): void {
    const panel = this.cityPanel()?.nativeElement;
    const restoreFocus = panel?.contains(panel.ownerDocument.activeElement);
    const resumeExplorer = this.resumeExplorerOnCityClose && !inspect;
    const cityUnit = this.cityUnit;
    this.resumeExplorerOnCityClose = false;
    this.cityId.set(null);
    this.cityTab.set('overview');
    this.cityUnit = undefined;
    this.restoreCityView = false;
    if (resumeExplorer) {
      this.explorer.open();
      if (this.explorerLevel() === 'municipality' && cityUnit) {
        this.explorerUnit.set(cityUnit.id);
      }
    }
    if (inspect && this.explorerLevel() && this.map.compactWorkspace()) {
      this.closeExplorer();
    }
    if (this.explorerUnit() === null) this.map.renderer?.setUnitOutline([]);
    if (!inspect && !this.explorerUnit()) this.select(null);
    else this.link.sync();
    if (restoreFocus) {
      afterNextRender(
        () =>
          (inspect
            ? this.inspector()?.nativeElement
            : this.explorerLevel()
              ? this.header().trigger('explorer')
              : this.canvas()
          )?.focus({ preventScroll: true }),
        { injector: this.injector },
      );
    }
  }

  protected select(
    index: number | null,
    {
      keepExplorerUnit = false,
      keepCity = false,
      keepView = false,
      wonderPoint,
      place,
    }: {
      keepExplorerUnit?: boolean;
      keepCity?: boolean;
      keepView?: boolean;
      wonderPoint?: Point;
      place?: InspectedPlace;
    } = {},
  ): void {
    const release = this.state.release();
    if (!release || !this.map.ready()) return;
    this.failedPlace.set(null);
    this.wonderDetails.set(undefined);
    if (place?.id !== `site:${RIESENRAD_ID}`) {
      this.riesenradEgg.resetGesture();
      this.riesenradEgg.close();
    }
    this.clearRegion();
    const hadOutline =
      this.cityUnit !== undefined || this.explorerUnit() !== null || !!this.mappedPlace();
    if (!keepCity) {
      this.resumeExplorerOnCityClose = false;
      this.cityId.set(null);
      this.cityTab.set('overview');
      this.cityUnit = undefined;
      this.restoreCityView = false;
    }
    this.mappedPlace.set(place);
    this.selected.set(index);
    this.map.renderer?.setSelection(
      index,
      this.selectionName(),
      this.selectedMunicipality() ?? undefined,
    );
    if (!keepExplorerUnit && hadOutline) this.clearExplorerUnit();
    if (place) {
      if (place.level === 'municipality' && this.explorerLevel() === 'municipality') {
        this.explorerUnit.set(place.id);
      }
      this.map.renderer?.setUnitOutline(place.regionTiles, place.level);
    }
    this.link.sync();
    this.revealSelection = index !== null && !keepView ? (wonderPoint ?? 'tile') : null;
    if (!this.revealSelection || index === null) return;
    const { q, r } = release.tiles;
    const footprint =
      !wonderPoint && place?.level === 'site'
        ? this.map.landmarkFootprint(
            center(q[index], r[index]),
            place.id.slice('site:'.length),
            index,
          )
        : undefined;
    afterNextRender(
      {
        read: () => {
          if (this.selected() !== index || !this.revealSelection) return;
          this.map.measureLayout(true);
          this.revealSelected(footprint);
        },
      },
      { injector: this.injector },
    );
  }

  private revealSelected(footprint?: ScreenArea): void {
    const index = this.selected();
    if (index === null || !this.revealSelection || this.riesenradEgg.showing()) return;
    if (this.revealSelection !== 'tile') {
      this.map.centreWonder(this.revealSelection, index);
      return;
    }
    const { q, r } = this.state.release()!.tiles;
    this.map.reveal(center(q[index], r[index]), footprint);
  }

  private isArea(place: Place): place is Place & AreaSelection {
    return !!place.regionTiles && (place.level === 'state' || place.level === 'district');
  }

  protected async selectSearchPlace(place: Place): Promise<void> {
    const request = ++this.placeRequest;
    const selected = this.selected();
    const area = this.region();
    const city = this.cityId();
    const resolved = await this.state.resolvePlace(place);
    if (
      resolved &&
      request === this.placeRequest &&
      selected === this.selected() &&
      area === this.region() &&
      city === this.cityId()
    ) {
      this.selectPlace(resolved);
    }
  }

  private selectPlace(place: Place, markerTile: number | null = null): void {
    if (this.isArea(place)) {
      this.link.visit(() => this.openArea(place));
      return;
    } else if (place.level === 'municipality' && this.state.release()?.explorer) {
      this.openCity(place.id, { tile: place.tile, focus: true });
      return;
    }
    const mapped = inspectedPlace(place);
    if (mapped) {
      const tile =
        markerTile !== null && mapped.regionTiles.includes(markerTile) ? markerTile : mapped.tile;
      this.openMappedPlace(mapped, { tile });
      return;
    }
    this.link.visit(() => this.select(place.tile));
    this.canvas().focus({ preventScroll: true });
  }

  private openMappedPlace(
    place: InspectedPlace,
    { tile = place.tile, focusInspector = true, frame = place.level === 'lake' } = {},
  ): void {
    this.link.visit(() => {
      if (this.explorerLevel() && this.map.compactWorkspace()) this.hideExplorer();
      this.select(tile, { place, keepView: frame });
    });
    afterNextRender(
      {
        read: () => {
          if (this.mappedPlace() !== place) return;
          if (frame) {
            this.map.measureLayout(false);
            const bounds = tileBounds(this.state.release()!.tiles, place.regionTiles);
            if (bounds) this.map.fit(bounds);
            if (this.map.phoneControls() && !this.map.shortScreen()) {
              this.revealSelection = 'tile';
              this.revealSelected();
            }
          }
          if (focusInspector) this.inspector()?.nativeElement.focus({ preventScroll: true });
        },
      },
      { injector: this.injector },
    );
  }

  private openArea(area: AreaSelection, keepView = false): void {
    const release = this.state.release();
    if (!release || !this.map.ready()) return;
    this.select(null);
    this.region.set(area);
    if (area.level === 'district' && this.explorerLevel() === 'district') {
      this.explorerUnit.set(area.id);
    }
    this.map.renderer?.setUnitOutline(area.regionTiles, area.level);
    this.link.sync();
    if (!keepView) this.frameArea(area, release);
  }

  private frameArea(area: AreaSelection, release: Release): void {
    afterNextRender(
      {
        read: () => {
          if (this.region() !== area) return;
          this.map.measureLayout(false);
          const bounds = tileBounds(release.tiles, area.regionTiles);
          if (bounds) this.map.fit(bounds);
          this.areaPanel()?.nativeElement.focus({ preventScroll: true });
        },
      },
      { injector: this.injector },
    );
  }

  protected inspectAreaHex(tile: number): void {
    this.link.visit(() => {
      if (this.explorerLevel() && this.map.compactWorkspace()) this.hideExplorer();
      this.select(tile);
    });
    afterNextRender(() => this.inspector()?.nativeElement.focus({ preventScroll: true }), {
      injector: this.injector,
    });
  }

  protected clearRegion(): void {
    const area = this.region();
    if (!area) return;
    if (this.areaPanel()?.nativeElement.contains(this.window.document.activeElement)) {
      this.canvas().focus({ preventScroll: true });
    }
    this.region.set(undefined);
    if (this.explorerUnit() === area.id) this.clearExplorerUnit();
    else {
      this.map.renderer?.setUnitOutline(this.cityUnit?.tiles ?? []);
      this.link.sync();
    }
  }

  protected focusInspectorBody(event: FocusEvent): void {
    if (this.map.phoneControls() && !this.riesenradEgg.showing()) return;
    const panel = event.currentTarget as HTMLElement;
    panel.querySelector<HTMLElement>('.inspector-body')?.focus({ preventScroll: true });
  }

  protected closeInspector(): void {
    const inspector = this.inspector()?.nativeElement;
    if (inspector?.contains(inspector.ownerDocument.activeElement)) {
      this.canvas().focus({ preventScroll: true });
    }
    this.select(null);
    if (this.map.ready() && this.map.phoneControls() && !this.map.shortScreen()) {
      afterNextRender({ read: () => this.map.measureLayout(false) }, { injector: this.injector });
    }
  }

  protected closeRiesenradResult(): void {
    this.riesenradEgg.close();
    this.link.sync();
    afterNextRender(
      () => {
        const inspector: HTMLElement | undefined = this.inspector()?.nativeElement;
        (inspector?.querySelector<HTMLElement>('.riesenrad-hint') ?? inspector)?.focus({
          preventScroll: true,
        });
      },
      { injector: this.injector },
    );
  }

  protected escape(event: Event): void {
    if (event.defaultPrevented || this.window.document.querySelector('dialog[open], :popover-open'))
      return;
    const legend = this.window.document.querySelector<HTMLButtonElement>(
      '.map-meta button.legend-heading[aria-expanded="true"]',
    );
    if (legend?.checkVisibility()) {
      event.preventDefault();
      this.scene.toggleLegend();
      legend.focus({ preventScroll: true });
      return;
    }
    if (this.tourStop() !== null && !this.tour()?.paused()) {
      const disclosure = this.window.document.querySelector<HTMLDetailsElement>(
        '.workspace details[open]',
      );
      if (disclosure) {
        disclosure.open = false;
        disclosure.querySelector('summary')?.focus({ preventScroll: true });
      } else if (this.tourStop() === 4 && this.riesenradEgg.state() !== 'idle') {
        this.riesenradEgg.close();
        this.focusTour();
      } else {
        this.endTour('dismissed');
      }
      event.preventDefault();
      return;
    }
    if (this.riesenradEgg.state() === 'running') {
      event.preventDefault();
      this.riesenradEgg.close();
    } else if (this.riesenradEgg.showing()) {
      event.preventDefault();
      this.closeRiesenradResult();
    } else if (!this.map.phoneControls() && this.scene.activeLens() === REACH_LENS) {
      event.preventDefault();
      if (this.window.document.activeElement?.closest('app-strategy-legend')) {
        this.canvas().focus({ preventScroll: true });
      }
      this.scene.closeStrategy();
    } else if (this.explorerLevel() && this.map.compactWorkspace()) {
      event.preventDefault();
      this.closeExplorer();
    } else if (this.cityId()) {
      event.preventDefault();
      this.closeCity();
    } else if (this.region()) {
      event.preventDefault();
      this.clearRegion();
    } else if (this.explorerLevel()) {
      event.preventDefault();
      this.closeExplorer();
    } else if (this.selected() !== null) {
      event.preventDefault();
      this.closeInspector();
    }
  }

  protected focusCityTile(tile: number): void {
    this.select(tile, { keepExplorerUnit: true, keepCity: true });
  }

  protected showCityOnMap(): void {
    if (!this.cityUnit) return;
    const short = this.map.shortScreen();
    this.openMappedPlace(municipalityOnMap(this.cityUnit), { frame: true, focusInspector: !short });
    if (short) {
      this.shortMap.set(true);
      afterNextRender(() => this.canvas().focus({ preventScroll: true }), {
        injector: this.injector,
      });
    }
  }

  protected zoom(factor: number): void {
    this.pauseTour();
    this.map.renderer?.camera.zoomBy(factor);
  }
  protected fit(manual = false): void {
    if (!this.map.ready()) return;
    if (manual) this.map.renderer!.camera.interruptRefit();
    this.map.measureLayout(false);
    this.map.fit();
  }
}
