import type { YieldLensData } from '../yields/yield-map';
import { center } from '../core/grid/grid';
import { DestroyRef, Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { municipalityTable } from '../city/municipalities';
import { AtlasLink } from '../core/atlas-link';
import type { DeepLink, LayerChoices } from '../core/deep-link';
import { compactCount, percent } from '../core/format';
import { I18n } from '../core/i18n/i18n';
import type { PlaceNames } from '../core/place-name';
import { numericValue } from '../core/release/explorer-data';
import { perCapita } from '../core/release/lens-data';
import type { LineLayerId } from '../core/release/line-files';
import { groupLenses, quickLenses } from '../core/release/metric-groups';
import { adminSearchNames } from '../core/release/places';
import { ReleaseState } from '../core/release/release-state';
import { isTransientFetch, retryFetch } from '../core/release/retry-fetch';
import type { Label, Lens, MetricData, Release } from '../core/release/release';
import {
  TOTAL_METRIC_ID,
  isYieldLens,
  totalMetric,
  yieldLenses,
  yieldNameOf,
} from '../yields/yields';
import { Theme } from '../core/theme';
import { tileKey } from '../core/grid/grid';
import { StrategyClient } from '../strategy/strategy-client';
import type { Closure } from '../strategy/movement-graph';
import {
  CHOKEPOINT_LENS,
  REACH_LENS,
  closureKey,
  hasMovement,
  parseClosure,
  strategyLens,
} from '../strategy/strategy-lenses';
import { crossingMarks } from './crossing-style';
import { CHIP_MIN_HEX_PX, type LabelChip } from './label-banner';
import { CLOSE_LABEL_MIN_HEX_PX } from './terrain-detail';
import { isHatched, lensStyle, type LensStyle } from './lens-style';
import { mapTheme } from './map-theme';
import { MapViewport } from './map-viewport';
import { DETAIL_MIN_ZOOM } from './terrain-detail';
import type { SettlementSlots } from './settlement-art';
import { scheduleIdle } from './idle-task';
import {
  RELIEF_DATA_LENS_WEIGHT,
  RELIEF_STORAGE_KEY,
  RELIEF_STRENGTHS,
  THEME_LIGHT,
  type ReliefPresetChoice,
} from './relief/relief-style';

/** Per-tile national park share: the source of the park tint and outline. */
const PARK_METRIC = 'protected.nationalpark';
/** Pause between the first map frame and loading the landmark layer. */
const LANDMARK_DELAY_MS = 400;
const TRANSPORT_STORAGE_KEY = 'atlas4x.transport';

@Injectable()
export class MapScene {
  private readonly i18n = inject(I18n);
  private readonly destroyRef = inject(DestroyRef);
  private readonly theme = inject(Theme);
  private readonly state = inject(ReleaseState);
  private readonly map = inject(MapViewport);
  private readonly link = inject(AtlasLink);
  private lensRequest = 0;
  private previousLens?: Lens;
  private strategyStyle?: (typeof import('../strategy/strategy-palette'))['strategyStyle'];
  /** Fills, pip columns and legend thresholds of the yield lenses, loaded with the first one. */
  private yieldMap?: typeof import('../yields/yield-map');
  readonly strategy = inject(StrategyClient);
  readonly strategyAvailable = computed(() => hasMovement(this.state.release()));
  readonly strategyActive = computed(() => !!strategyLens(this.activeLens()?.id ?? null));

  private readonly legendPreference = signal<boolean | undefined>(undefined);
  readonly legendOpen = computed(() => this.legendPreference() ?? !this.map.compactWorkspace());
  toggleLegend(): void {
    this.legendPreference.set(!this.legendOpen());
  }
  readonly activeLens = signal<Lens | null>(null);
  readonly activeStyle = signal<LensStyle | null>(null);
  readonly pendingLens = signal<Lens | null>(null);
  readonly lensError = signal<unknown>(null);
  readonly activeValues = signal<MetricData | null>(null);
  readonly hasPlaceLabels = signal(false);
  readonly lensGroups = computed(() => {
    const lenses = this.state.release()?.lenses ?? [];
    const derived = [
      ...yieldLenses(this.state.release()),
      ...(this.strategyAvailable() ? [CHOKEPOINT_LENS] : []),
    ];
    return groupLenses([...lenses, ...derived]);
  });
  readonly quickLenses = computed(() => {
    const release = this.state.release();
    return release ? quickLenses(release.lenses, release.manifest.defaultLens) : [];
  });
  readonly crossingCount = signal(0);
  readonly transportVisible = signal(this.storedLayer(TRANSPORT_STORAGE_KEY) !== 'off');
  readonly corridorsVisible = signal(false);
  readonly corridorsPending = signal(false);
  readonly lakeMarkersVisible = signal(false);
  readonly unescoMarkersPreference = signal<boolean | null>(null);
  readonly unescoMarkersVisible = computed(
    () => this.unescoMarkersPreference() ?? this.activeLens()?.id === 'heritage',
  );
  readonly lineError = signal<unknown>(null);
  private readonly corridorError = signal<unknown>(null);
  private readonly stateBordersError = signal<unknown>(null);
  readonly layerError = computed(
    () => this.lineError() ?? this.corridorError() ?? this.stateBordersError(),
  );
  private corridorsLoaded = false;
  private corridorRequest = 0;
  readonly mapTheme = computed(() => mapTheme(this.theme.theme()));
  readonly stateBordersVisible = signal(false);
  readonly stateBordersPending = signal(false);
  private readonly stateLabels = signal<(PlaceNames & { color: string })[]>([]);
  readonly stateLegend = computed(() => {
    const language = this.i18n.language();
    return this.stateLabels()
      .map(({ name, englishName, germanName, color }) => ({
        name: (language === 'en' ? englishName : germanName) ?? name,
        color,
      }))
      .sort((a, b) => a.name.localeCompare(b.name, language));
  });
  private statesAssigned = false;
  private bordersRequest = 0;
  private terrainDetailRequested = false;
  private terrainDetailRetryAt = 0;
  private settlementSlots?: SettlementSlots;
  private terrainDetailColumns: readonly (MetricData | undefined)[] = [];
  private chipColumns?: { jobs?: number[]; tertiary?: number[]; ids: string[] };
  private chipsRequested = false;
  private chipsRetryAt = 0;

  /**
   * The Wonders layer: landmark sprites and national parks. On by default so the overview shows the
   * tier 1 landmarks. The layer toggle hides them.
   */
  readonly wonderMarkersVisible = signal(true);
  private landmarksRequested = false;
  /** Whether the edition has wonders and the Wonders layer is enabled. */
  readonly landmarksShown = computed(
    () => this.wonderMarkersVisible() && !!this.state.release()?.wonders?.length,
  );
  readonly parksShown = computed(
    () => this.landmarksShown() && !!this.state.release()?.metricsById.has(PARK_METRIC),
  );
  private parkRequest?: Promise<MetricData | undefined>;
  /** The relief layer: on by default when the release has the extension; the choice persists. */
  readonly reliefAvailable = computed(() => !!this.state.release()?.relief);
  readonly reliefPreference = signal(this.storedLayer(RELIEF_STORAGE_KEY) !== 'off');
  private readonly reliefFailed = signal(false);
  readonly reliefLightingAvailable = signal(false);
  readonly reliefShown = computed(
    () => this.reliefAvailable() && this.reliefPreference() && !this.reliefFailed(),
  );
  /** A light chosen in the layer controls; `null` follows the theme (night → moonlight, light → day). */
  readonly reliefLightChoice = signal<ReliefPresetChoice | null>(null);
  readonly reliefPreset = computed(
    () => this.reliefLightChoice() ?? THEME_LIGHT[this.theme.theme()],
  );
  private reliefRequested = false;
  readonly bannerChipsActive = computed(
    () => this.hasChipValues() && (this.map.view()?.zoom ?? 0) >= CHIP_MIN_HEX_PX,
  );
  private readonly hasChipValues = signal(false);

  readonly activeMetric = computed(() => {
    const release = this.state.release();
    const id = this.activeLens()?.metric ?? '';
    if (release && id === TOTAL_METRIC_ID) return totalMetric(release);
    return release?.metricsById.get(id);
  });
  /** The active yield lens: a yield name, `total`, or null for other lenses. */
  readonly activeYield = computed(() => {
    const lens = this.activeLens();
    if (!isYieldLens(lens)) return null;
    return lens!.metric === TOTAL_METRIC_ID ? 'total' : yieldNameOf(lens!.metric)!;
  });
  /** Legend labels of the active single yield from the rule's thresholds (read with the lens). */
  private yieldLabels?: { metric: string; labels: Label[] };
  readonly legendUnit = computed(() => {
    const code = this.activeMetric()?.unit;
    const unit = code === 'share' ? '' : this.i18n.unit(code);
    const denominatorId = this.activeLens()?.perCapitaOf;
    if (!denominatorId) return unit;
    const denominator = this.state.release()?.metricsById.get(denominatorId);
    if (denominatorId === 'pop.total' || denominator?.unit === 'persons') {
      return [unit, this.i18n.text('perPerson')].filter(Boolean).join(' ');
    }
    return denominator
      ? `${unit || '1'} / ${this.i18n.unit(denominator.unit) || this.i18n.label(denominator.label)}`
      : unit;
  });
  readonly hasFog = computed(() => {
    const fogTiles = this.state.release()?.fogTiles;
    return (
      this.activeValues()?.values.some((value, index) => value !== null && fogTiles?.[index]) ??
      false
    );
  });
  readonly hasNoData = computed(() => {
    const data = this.activeValues();
    return data?.values.some((value, index) => isHatched(value, data.status?.[index])) ?? false;
  });
  readonly hasOutside = computed(() => {
    const data = this.activeValues();
    return (
      data?.values.some((value, index) => value === null && data.status?.[index] === 'outside') ??
      false
    );
  });
  readonly lineLayers = computed(
    () => this.state.release()?.lines.available ?? new Set<LineLayerId>(),
  );

  constructor() {
    effect(() => {
      if (this.map.ready()) this.map.renderer?.setTransportVisible(this.transportVisible());
    });
    let lastClosure: Closure | null = null;
    effect(() => {
      if (!this.map.ready()) return;
      const closure = this.strategy.closure();
      if (lastClosure === closure) return;
      lastClosure = closure;
      this.map.renderer?.setStrategyClosure(closure);
      untracked(() => this.link.sync());
    });
    effect(() => {
      if (!this.map.ready()) return;
      const release = this.state.release();
      const features = this.unescoMarkersVisible() ? release?.unesco : undefined;
      const wonderIds = new Map(
        release?.wonders
          ?.filter(({ kind }) => kind === 'unesco')
          .flatMap(({ id, sites }) => sites.map((site) => [site.id, id] as const)),
      );
      const markers = [...(features?.values() ?? [])].flat().map(({ id, tile, x, y }) => ({
        id: `site:${wonderIds.get(id) ?? 'unesco-marker:' + id}`,
        tile,
        point: [x, y] as const,
      }));
      this.map.renderer?.setUnescoMarkers(markers);
    });
    // Landmarks and national parks load after the first frame, in idle time (not on the startup path).
    effect((onCleanup) => {
      if (!this.map.ready()) return;
      const release = this.state.release();
      const visible = this.wonderMarkersVisible();
      const tint = this.activeLens()?.metric !== PARK_METRIC;
      if (!release) return;
      const show = () => void this.showLandmarks(release, visible, tint);
      if (this.landmarksRequested) show();
      else onCleanup(this.afterFirstFrame(show));
    });
    // The relief loads after the first frame (index and tiles are never on the first-paint path).
    effect((onCleanup) => {
      if (!this.map.ready()) return;
      const release = this.state.release();
      const visible = this.reliefPreference();
      if (!release?.relief) return;
      const show = () => void this.showRelief(release, visible);
      if (this.reliefRequested) show();
      else if (visible) onCleanup(this.afterFirstFrame(show));
    });
    effect(() => {
      if (!this.map.ready()) return;
      const theme = this.theme.theme();
      const weight = this.activeLens()?.metric === 'terrain.class' ? 1 : RELIEF_DATA_LENS_WEIGHT;
      this.map.renderer?.setReliefLight(this.reliefPreset(), RELIEF_STRENGTHS[theme], weight);
    });
    // Theme or language changes restyle the map and refill the current lens.
    effect(() => {
      const theme = this.mapTheme();
      const language = this.i18n.language();
      if (!this.map.ready()) return;
      untracked(() => this.restyle(theme, language));
    });

    effect(() => {
      const view = this.map.view();
      const release = this.state.release();
      if (!this.map.ready() || !view || !release) return;
      untracked(() => {
        this.loadTerrainDetail(release, view.zoom);
        this.loadChips(release, view.zoom);
      });
    });
  }
  startReach(origin: number): Promise<void> {
    return this.changeLens(REACH_LENS, { origin });
  }

  setStrategyFog(includeFog: boolean): Promise<void> {
    return this.changeLens(CHOKEPOINT_LENS, { includeFog });
  }

  closeStrategy(): void {
    if (this.previousLens) void this.changeLens(this.previousLens);
  }

  strategyLink() {
    const release = this.state.release();
    const view = this.strategy.view();
    const closure = this.strategy.closure();
    const origin = view?.origin;
    return {
      reach:
        release && origin !== undefined
          ? tileKey(release.tiles.q[origin], release.tiles.r[origin])
          : null,
      blocked: release && closure ? closureKey(release, closure) : null,
      strategyFog: !!view?.includeFog,
    };
  }

  layerLink(): LayerChoices {
    return {
      borders: this.stateBordersVisible(),
      corridors: this.corridorsVisible(),
      transport: this.transportVisible(),
      wonders: this.wonderMarkersVisible(),
      relief: this.reliefPreference(),
      light: this.reliefLightChoice(),
      unesco: this.unescoMarkersPreference(),
      lakes: this.lakeMarkersVisible(),
    };
  }

  applyLayerChoices(layers: LayerChoices): void {
    this.wonderMarkersVisible.set(layers.wonders ?? true);
    this.reliefPreference.set(layers.relief ?? this.storedLayer(RELIEF_STORAGE_KEY) !== 'off');
    this.transportVisible.set(
      layers.transport ?? this.storedLayer(TRANSPORT_STORAGE_KEY) !== 'off',
    );
    this.reliefLightChoice.set(layers.light);
    this.unescoMarkersPreference.set(layers.unesco);
  }

  async restoreLayerOverlays(layers: LayerChoices): Promise<void> {
    this.toggleLakeMarkers(layers.lakes ?? false);
    await Promise.all([
      this.toggleStateBorders(layers.borders ?? false),
      this.toggleCorridors(layers.corridors ?? false),
    ]);
  }

  regularLens(release: Release, id: string | null): Lens {
    return (
      release.lenses.find((lens) => lens.id === id) ??
      yieldLenses(release).find((lens) => lens.id === id) ??
      release.lenses.find(({ id }) => id === release.manifest.defaultLens)!
    );
  }

  cancelPendingLens(): void {
    this.lensRequest++;
    this.pendingLens.set(null);
  }

  async restoreLens(release: Release, link: DeepLink, current: () => boolean): Promise<void> {
    if (hasMovement(release)) {
      if (link.lens === REACH_LENS.id && link.reach) {
        const origin = release.tiles.byKey.get(link.reach);
        if (origin !== undefined) {
          await this.changeLens(REACH_LENS, { origin }, false, current);
          return;
        }
      } else if (link.lens === CHOKEPOINT_LENS.id) {
        const closure = parseClosure(release, link.blocked) ?? null;
        await this.changeLens(
          CHOKEPOINT_LENS,
          { includeFog: link.strategyFog, closure },
          false,
          current,
        );
        return;
      }
    }
    await this.changeLens(this.regularLens(release, link.lens), undefined, false, current);
  }

  async changeLens(
    lens: Lens,
    strategyOptions?: { origin?: number; includeFog?: boolean; closure?: Closure | null },
    recordVisit = true,
    current = () => true,
  ): Promise<void> {
    const release = this.state.release();
    if (
      !this.map.ready() ||
      !release ||
      (recordVisit && !strategyOptions && lens === this.pendingLens())
    )
      return;
    const request = ++this.lensRequest;
    this.lensError.set(null);
    if (lens === this.activeLens() && !strategyOptions) {
      this.pendingLens.set(null);
      return;
    }
    this.pendingLens.set(lens);
    try {
      const mode = strategyLens(lens.id);
      const data =
        lens === CHOKEPOINT_LENS && hasMovement(release)
          ? this.strategy.chokepoints(release, lens.metric, strategyOptions?.includeFog ?? false)
          : lens === REACH_LENS && hasMovement(release) && strategyOptions?.origin !== undefined
            ? this.strategy.reach(release, lens.metric, strategyOptions.origin)
            : this.loadLens(release, lens);
      const [values, palette] = await Promise.all([
        data,
        mode && !this.strategyStyle ? import('../strategy/strategy-palette') : undefined,
      ]);
      if (this.destroyRef.destroyed || request !== this.lensRequest || !current()) return;
      this.strategyStyle ??= palette?.strategyStyle;
      const groups = this.lensGroups();
      const previous = this.activeLens();
      const groupOf = (candidate: Lens | null) =>
        groups.find(({ lenses }) => candidate && lenses.some(({ id }) => id === candidate.id))?.id;
      let closureReady: Promise<void> | undefined;
      const apply = () => {
        this.applyLens(release, lens, values);
        if (strategyOptions?.closure !== undefined)
          closureReady = this.strategy.setClosure(release, strategyOptions.closure);
      };
      if (
        recordVisit &&
        (groupOf(previous) !== groupOf(lens) || !!strategyLens(previous?.id ?? null) !== !!mode)
      )
        this.link.visit(apply);
      else apply();
      const view = this.map.renderer?.camera.getView();
      if (view) this.loadTerrainDetail(release, view.zoom);
      this.link.sync();
      await closureReady;
    } catch (error) {
      if (!this.destroyRef.destroyed && request === this.lensRequest && current())
        this.lensError.set(error);
    } finally {
      if (!this.destroyRef.destroyed && request === this.lensRequest) this.pendingLens.set(null);
    }
  }

  async loadLens(release: Release, lens: Lens): Promise<MetricData> {
    if (isYieldLens(lens)) {
      this.yieldMap ??= await import('../yields/yield-map');
      return this.yieldMap.loadYieldLens(release, lens);
    }
    if (lens.perCapitaOf == null) return release.metric(lens.metric);
    const [numerator, denominator] = await Promise.all([
      release.metric(lens.metric),
      release.metric(lens.perCapitaOf),
    ]);
    return perCapita(numerator, denominator);
  }

  applyLens(release: Release, lens: Lens, data: MetricData): void {
    const mode = strategyLens(lens.id);
    const previous = this.activeLens();
    if (mode && previous && !this.strategyActive()) this.previousLens = previous;
    if (lens !== CHOKEPOINT_LENS && this.strategy.closure())
      void this.strategy.setClosure(release, null);
    this.strategy.view.set(mode ? data : null);
    const theme = this.mapTheme();
    const yieldName = yieldNameOf(lens.metric);
    const style = mode
      ? this.strategyStyle!(lens === REACH_LENS ? 'reach' : 'chokepoints', theme)
      : lens.metric === TOTAL_METRIC_ID
        ? this.yieldMap!.totalLensStyle(theme)
        : yieldName
          ? this.yieldMap!.yieldLensStyle(
              yieldName,
              theme,
              this.yieldLabels?.metric === lens.metric ? this.yieldLabels.labels : undefined,
            )
          : lensStyle(
              release.metricsById.get(lens.metric)!,
              lens,
              data.values,
              release.fogTiles,
              theme,
            );
    this.map.renderer?.setLens(data, style, lens.id === 'population');
    this.showYieldPips(release, lens, data);
    this.map.renderer?.setTerrainArtVisible(lens.metric === 'terrain.class');
    this.activeStyle.set(style);
    this.activeLens.set(lens);
    this.activeValues.set(data);
  }

  /**
   * Pips of a yield lens. The total view shows per-yield badges, built from the six cached columns;
   * other lenses clear the layer. A single yield also reads its trace once for the legend thresholds.
   */
  private showYieldPips(release: Release, lens: Lens, data: YieldLensData): void {
    const renderer = this.map.renderer;
    if (!renderer) return;
    const name = yieldNameOf(lens.metric);
    const mode = name
      ? { kind: 'single' as const, name, values: data.values }
      : data.yieldPipColumns
        ? { kind: 'total' as const, columns: data.yieldPipColumns }
        : null;
    void renderer.setYieldPips(mode).catch((error: unknown) => {
      if (!this.destroyRef.destroyed && this.activeLens() === lens) this.lensError.set(error);
    });
    if (name && this.yieldLabels?.metric !== lens.metric) void this.loadYieldLabels(release, lens);
  }

  /** Swatch labels "1: ≥ 5.000" from the trace thresholds; the fill colours stay the same. */
  private async loadYieldLabels(release: Release, lens: Lens): Promise<void> {
    const name = yieldNameOf(lens.metric);
    if (!name || !release.yieldTrace) return;
    try {
      const { thresholds } = await release.yieldTrace(lens.metric);
      const labels = this.yieldMap!.thresholdLabels(name, thresholds);
      this.yieldLabels = { metric: lens.metric, labels };
      const data = this.activeValues();
      if (!this.destroyRef.destroyed && this.activeLens() === lens && data) {
        this.applyLens(release, lens, data);
      }
    } catch {
      // The legend keeps the plain pip counts; the inspector reports trace errors.
    }
  }

  async toggleCorridors(visible: boolean): Promise<void> {
    const release = this.state.release();
    const renderer = this.map.renderer;
    if (!release || !renderer) return;
    const request = ++this.corridorRequest;
    this.corridorError.set(null);

    if (visible && !this.corridorsLoaded) {
      this.corridorsPending.set(true);
      try {
        const { crossings, corridors } = await release.edges();
        if (this.destroyRef.destroyed || request !== this.corridorRequest) return;
        renderer.setCrossings(crossingMarks(crossings, corridors));
        this.crossingCount.set(renderer.crossingCount);
        this.corridorsLoaded = true;
      } catch (error) {
        if (!this.destroyRef.destroyed && request === this.corridorRequest) {
          this.corridorsPending.set(false);
          this.corridorError.set(error);
        }
        return;
      }
    }
    this.corridorsPending.set(false);
    renderer.setCorridorsVisible(visible);
    this.corridorsVisible.set(renderer.corridorsVisible);
  }

  /**
   * Runs `run` in idle time a moment after the map's first frame, so the landmark module, atlas and
   * park column stay off the first-paint path (the overview paints first, the sprites follow).
   */
  private afterFirstFrame(run: () => void): () => void {
    let frame = 0;
    let timer = 0;
    let cancelIdle: (() => void) | undefined;
    const tick = () => {
      if ((this.map.renderer?.renderedFrames ?? 0) === 0) {
        frame = requestAnimationFrame(tick);
        return;
      }
      // Two more frames: the first frame has been presented before the timer starts.
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          frame = 0;
          timer = window.setTimeout(
            () => (cancelIdle = scheduleIdle(run, 1500)),
            LANDMARK_DELAY_MS,
          );
        });
      });
    };
    frame = requestAnimationFrame(tick);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      cancelIdle?.();
    };
  }

  private async showLandmarks(release: Release, visible: boolean, tint: boolean): Promise<void> {
    const renderer = this.map.renderer;
    if (!renderer || this.destroyRef.destroyed) return;
    this.landmarksRequested = true;
    const wonders = release.wonders ?? [];
    await renderer.setLandmarks(wonders, visible);
    if (!visible || !wonders.length) {
      await renderer.setNationalParks(null, tint);
      return;
    }
    if (release.metricsById.has(PARK_METRIC)) {
      this.parkRequest ??= retryFetch(() => release.metric(PARK_METRIC)).catch((error: unknown) => {
        if (isTransientFetch(error)) this.parkRequest = undefined;
        return undefined;
      });
    }
    const share = await this.parkRequest;
    if (this.destroyRef.destroyed || !this.wonderMarkersVisible()) return;
    await renderer.setNationalParks(share?.values ?? null, tint);
  }

  private async showRelief(release: Release, visible: boolean): Promise<void> {
    const renderer = this.map.renderer;
    if (!renderer || !release.relief || this.destroyRef.destroyed) return;
    this.reliefRequested = true;
    renderer.setReliefVisible(visible);
    if (visible) {
      try {
        const lighting = await renderer.setRelief(release.relief);
        if (this.destroyRef.destroyed || this.state.release() !== release) return;
        this.reliefLightingAvailable.set(lighting);
        this.reliefFailed.set(false);
      } catch (error) {
        if (
          this.destroyRef.destroyed ||
          this.state.release() !== release ||
          !this.reliefPreference() ||
          (error instanceof DOMException && error.name === 'AbortError')
        )
          return;
        // Leave the toggle available so switching relief off and back on retries the load.
        console.warn('Relief unavailable', error);
        this.reliefLightingAvailable.set(false);
        this.reliefFailed.set(true);
        return;
      }
    }
  }

  setReliefVisible(visible: boolean): void {
    this.reliefPreference.set(visible);
    this.storeLayer(RELIEF_STORAGE_KEY, visible);
  }

  setTransportVisible(visible: boolean): void {
    this.transportVisible.set(visible);
    this.storeLayer(TRANSPORT_STORAGE_KEY, visible);
  }

  private storeLayer(key: string, visible: boolean): void {
    try {
      if (visible) localStorage.removeItem(key);
      else localStorage.setItem(key, 'off');
    } catch {
      // Storage may be blocked; the choice then lasts for this page.
    }
  }

  private storedLayer(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  toggleLakeMarkers(visible: boolean): void {
    const release = this.state.release();
    visible &&= !release?.lakeShapes;
    const markers = [];
    if (visible && release?.lakes) {
      for (const [tile, lakes] of release.lakes) {
        // One circle is drawn per hex. It represents the largest lake area in that hex.
        const lake = lakes.reduce((largest, next) =>
          next.areaKm2 > largest.areaKm2 ? next : largest,
        );
        markers.push({
          id: `lake:${lake.name}`,
          tile,
          point: center(release.tiles.q[tile], release.tiles.r[tile]),
        });
      }
    }
    this.map.renderer?.setLakeMarkers(markers);
    this.lakeMarkersVisible.set(visible);
  }
  private styled?: { theme: ReturnType<typeof mapTheme>; language: 'de' | 'en' };

  /** Applies the theme and language to the map; refills the lens only when the theme changed. */
  restyle(theme: ReturnType<typeof mapTheme>, language: 'de' | 'en'): void {
    const previous = this.styled;
    if (previous?.theme === theme && previous.language === language) return;
    this.styled = { theme, language };
    this.map.renderer?.setTheme(theme, language);
    if (!previous) return;
    if (previous.theme !== theme) {
      const release = this.state.release();
      const lens = this.activeLens();
      const data = this.activeValues();
      if (release && lens && data) this.applyLens(release, lens, data);
    }
    if (previous.language !== language) this.updateChips();
  }

  async toggleStateBorders(visible: boolean): Promise<void> {
    const release = this.state.release();
    const renderer = this.map.renderer;
    if (!release || !renderer) return;
    const request = ++this.bordersRequest;
    this.stateBordersError.set(null);
    if (visible && !this.statesAssigned) {
      this.stateBordersPending.set(true);
      try {
        const [{ assignTiles }, fragments] = await Promise.all([
          import('../core/release/admin-assignment'),
          release.loadFragments?.(),
        ]);
        if (this.destroyRef.destroyed || request !== this.bordersRequest) return;
        const states = assignTiles(
          release.tiles.count,
          release.units,
          fragments,
          release.manifest.countries,
          'state',
        ).map((state, tile) => (release.fogTiles[tile] ? null : state));
        renderer.setStates(states);
        const units = new Map(release.units.map((unit) => [unit.id, unit]));
        this.stateLabels.set(
          renderer.stateColors.map(({ id, color }) => {
            const unit = units.get(id);
            return { name: unit?.name ?? id, color, ...adminSearchNames(unit) };
          }),
        );
        this.statesAssigned = true;
      } catch (error) {
        if (!this.destroyRef.destroyed && request === this.bordersRequest) {
          this.stateBordersPending.set(false);
          this.stateBordersError.set(error);
        }
        return;
      }
    }
    this.stateBordersPending.set(false);
    this.showStates(visible);
  }

  private showStates(visible: boolean): void {
    if (!this.map.renderer) return;
    this.map.renderer.setStateBordersVisible(visible);
    this.stateBordersVisible.set(this.map.renderer.stateBordersVisible);
  }

  /** Trees and settlement blocks need forest and built-up shares: fetched once hexes are large. */
  private loadTerrainDetail(release: Release, zoom: number): void {
    if (
      this.terrainDetailRequested ||
      performance.now() < this.terrainDetailRetryAt ||
      !this.zoomedIn(zoom, DETAIL_MIN_ZOOM)
    )
      return;
    const lens = this.activeLens();
    if (lens?.metric !== 'terrain.class' && zoom < CLOSE_LABEL_MIN_HEX_PX) return;
    this.terrainDetailRequested = true;
    const optional = (id: string) =>
      release.metricsById.has(id) ? retryFetch(() => release.metric(id)) : undefined;
    const columns = Promise.allSettled([optional('forest.share'), optional('built.share')]);
    void columns.then(async (results) => {
      if (this.destroyRef.destroyed) return;
      const [forest, built] = results.map((result) =>
        result.status === 'fulfilled' ? result.value : undefined,
      );
      if (forest !== this.terrainDetailColumns[0] || built !== this.terrainDetailColumns[1]) {
        this.terrainDetailColumns = [forest, built];
        this.map.renderer?.setTerrainDetail(forest?.values, built?.values, this.settlementSlots);
      }
      let retry = results.some(
        (result) => result.status === 'rejected' && isTransientFetch(result.reason),
      );
      if (built && !this.settlementSlots) {
        try {
          const { loadSettlementSlots } = await import('./settlement-art');
          const slots = await loadSettlementSlots(release, built.values);
          if (this.destroyRef.destroyed) return;
          if (slots) {
            this.settlementSlots = slots;
            this.map.renderer?.setTerrainDetail(forest?.values, built.values, slots);
          }
        } catch (error: unknown) {
          retry ||= isTransientFetch(error);
        }
      }
      if (retry) {
        this.terrainDetailRetryAt = performance.now() + 1500;
        this.terrainDetailRequested = false;
      }
    });
  }

  /** Banner chips (workplace jobs, tertiary share) load from the municipality table on close zoom. */
  private loadChips(release: Release, zoom: number): void {
    if (
      this.chipsRequested ||
      performance.now() < this.chipsRetryAt ||
      !this.zoomedIn(zoom, CHIP_MIN_HEX_PX) ||
      !release.explorer
    )
      return;
    this.chipsRequested = true;
    void retryFetch(() => municipalityTable(release, ['workplace.total', 'education.tertiary']))
      .then((table) => {
        if (this.destroyRef.destroyed) return;
        const column = (id: string) => {
          const found = table.columns.find((candidate) => candidate.id === id);
          return found
            ? table.units.map((_, index) => numericValue(found, index) ?? NaN)
            : undefined;
        };
        this.chipColumns = {
          ids: table.units.map(({ id }) => id),
          jobs: column('workplace.total'),
          tertiary: column('education.tertiary'),
        };
        this.updateChips();
      })
      .catch((error: unknown) => {
        if (isTransientFetch(error)) {
          this.chipsRetryAt = performance.now() + 1500;
          this.chipsRequested = false;
        }
      });
  }

  /** Detail data loads only after the user zooms in past the threshold, never for the start view. */
  private zoomedIn(zoom: number, threshold: number): boolean {
    const fit = this.map.renderer?.camera.fitZoom ?? zoom;
    return zoom >= threshold && zoom > fit * 1.2;
  }

  private updateChips(): void {
    const columns = this.chipColumns;
    if (!columns || !this.map.renderer) return;
    const language = this.i18n.language();
    const chips = new Map<string, LabelChip[]>();
    columns.ids.forEach((id, index) => {
      const list: LabelChip[] = [];
      const jobs = columns.jobs?.[index];
      const tertiary = columns.tertiary?.[index];
      if (jobs !== undefined && Number.isFinite(jobs)) {
        list.push({ icon: 'jobs', text: compactCount(jobs, language) });
      }
      if (tertiary !== undefined && Number.isFinite(tertiary)) {
        list.push({ icon: 'tertiary', text: percent(tertiary, language, 0) });
      }
      if (list.length) chips.set(id, list);
    });
    this.map.renderer.setLabelChips(chips);
    this.hasChipValues.set(chips.size > 0);
  }
}
