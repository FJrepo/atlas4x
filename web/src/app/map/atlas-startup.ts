import { ChangeDetectorRef, DestroyRef, Injectable, computed, signal, inject } from '@angular/core';
import { AtlasLink } from '../core/atlas-link';
import { needsPlaceMembership } from '../core/deep-link';
import { I18n } from '../core/i18n/i18n';
import { ReleaseError } from '../core/release/release-error';
import { ReleaseState } from '../core/release/release-state';
import { strategyLens } from '../strategy/strategy-lenses';
import type { Release } from '../core/release/release';
import type { MapPick, UnitOutlineLevel } from './map-renderer';
import { MapScene } from './map-scene';
import { MapViewport } from './map-viewport';

interface AtlasElements {
  canvas: HTMLElement;
  workspace: HTMLElement;
  tooltip: HTMLElement;
  pick: MapPick;
  restore: (
    release: Release,
    tile: number | null,
  ) => {
    outline: readonly number[] | undefined;
    outlineLevel: UnitOutlineLevel | undefined;
    index: number | null;
    name: string | undefined;
  };
  openLinkedView: (current: () => boolean) => Promise<void>;
  reveal: () => void;
}

type SourceRead = 'loadCredits' | 'loadSupplement';
export type SourceStatus = 'loading' | 'failed';

/** Orders the release reads and the first fitted frame, after the shell has rendered. */
@Injectable()
export class AtlasStartup {
  readonly slow = signal(false);
  readonly firstFrame = signal(false);
  readonly gesturesFailed = signal(false);
  private readonly destroyRef = inject(DestroyRef);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly i18n = inject(I18n);
  private readonly link = inject(AtlasLink);
  private readonly state = inject(ReleaseState);
  private readonly scene = inject(MapScene);
  private readonly map = inject(MapViewport);
  private readonly failedReads = signal<ReadonlySet<SourceRead>>(new Set());
  private retry?: () => Promise<void>;
  readonly creditsStatus = computed(() => this.sourceStatus('loadCredits'));
  readonly sourcesStatus = computed<SourceStatus | null>(() => {
    const credits = this.creditsStatus();
    const supplement = this.sourceStatus('loadSupplement');
    return credits === 'failed' || supplement === 'failed' ? 'failed' : credits || supplement;
  });
  readonly retrySources = computed(() => (this.sourcesStatus() === 'failed' ? this.retry : null));

  private sourceStatus(read: SourceRead): SourceStatus | null {
    if (!this.state.release()?.[read]) return null;
    return this.failedReads().has(read) ? 'failed' : 'loading';
  }

  async load({
    canvas,
    workspace,
    tooltip,
    pick,
    restore,
    reveal,
    openLinkedView,
  }: AtlasElements): Promise<void> {
    const initial = this.link.initial;
    let failed = false;
    const timer = setTimeout(() => this.slow.set(true), 2000);
    this.destroyRef.onDestroy(() => clearTimeout(timer));
    try {
      const releaseData = this.state.load().then(async (release) => {
        if (this.destroyRef.destroyed || failed) return;
        const lens = this.scene.regularLens(release, initial.lens);
        const [data, population, terrain] = await Promise.all([
          this.scene.loadLens(release, lens),
          release.placeSummary ? undefined : this.state.optionalMetric(release, 'pop.total'),
          this.state.optionalMetric(release, 'terrain.class'),
        ]);
        return { release, lens, data, population, terrain };
      });
      const rendererReady = import('./pixi-map-renderer').then(({ PixiMapRenderer }) => {
        if (this.destroyRef.destroyed || failed) return;
        return this.map.initialize(
          PixiMapRenderer,
          canvas,
          workspace,
          tooltip,
          pick,
          (error, recovered) => {
            if (recovered)
              this.scene.lineError.update((current) => (current === error ? null : current));
            else this.scene.lineError.set(error);
          },
          reveal,
        );
      });
      const [loaded, renderer] = await Promise.all([releaseData, rendererReady]);
      if (!loaded || !renderer || this.destroyRef.destroyed) return;
      const { release, lens, data, population, terrain } = loaded;

      renderer.setTiles(release.tiles, release.fogTiles);
      renderer.setLakeShapes(release.lakeShapes);
      renderer.setLineFiles(release.lines);
      this.scene.restyle(this.scene.mapTheme(), this.i18n.language());
      if (terrain) {
        const scale = release.metricsById.get('terrain.class')?.scale;
        const colors =
          scale?.type === 'categorical'
            ? new Map(scale.categories.map(({ code, color }) => [code, color]))
            : new Map<string, string>();
        renderer.setTerrainArt(
          terrain.values,
          colors,
          release.lakeShapes ? undefined : release.lakes,
        );
        renderer.setWaterTiles(terrain.values.map((value) => value === 'water'));
      }
      const { labels, municipality } = this.state.index(release, population, terrain);
      // This heritage site is the Hallstatt village art, at the published village point.
      const setPlaces = (current: Release) => {
        const village = current.wonders?.find(({ id }) => id === 'unesco-806bis')?.sites[0];
        const villageSite =
          village?.municipalities.length === 1
            ? {
                id: village.municipalities[0],
                tile: village.tile,
                point: [village.x, village.y] as const,
              }
            : undefined;
        renderer.setPlaceLabels(
          labels,
          new Map([...municipality].map(([tile, { unit }]) => [tile, unit.id])),
          villageSite,
        );
      };
      setPlaces(release);
      this.scene.hasPlaceLabels.set(labels.length > 0);
      this.scene.applyLayerChoices(initial.layers);
      this.scene.applyLens(release, lens, data);
      if (initial.view) renderer.prepareView?.(initial.view);

      const tile = initial.tile ? (release.tiles.byKey.get(initial.tile) ?? null) : null;
      // Links to named areas need canonical membership for the outline.
      if (needsPlaceMembership(initial, tile)) {
        await this.state.prepareSearch(release);
        if (this.destroyRef.destroyed) return;
      }
      const { outline, outlineLevel, index, name } = restore(release, tile);
      this.state.publish(release);
      // Measure the populated overlays before submitting the first fitted frame.
      this.changeDetector.detectChanges();
      this.map.finish(release, outline, initial.view);
      if (outline) renderer.setUnitOutline(outline, outlineLevel);
      const selection = index === null ? null : this.state.tile(index);
      renderer.setSelection(index, name ?? selection?.municipality ?? selection?.key);
      reveal();
      const submitted = new Promise<void>((resolve) => {
        const afterSubmission = () => {
          if (this.destroyRef.destroyed) return resolve();
          requestAnimationFrame(renderer.renderedFrames ? () => resolve() : afterSubmission);
        };
        requestAnimationFrame(afterSubmission);
      });
      void submitted
        .then(async () => {
          clearTimeout(timer);
          if (this.destroyRef.destroyed) return;
          this.firstFrame.set(true);
          this.i18n.prefetchOther();
          this.link.preparePreview();
          const active = new Set<SourceRead>();
          const read = async (kind: SourceRead, run: () => Promise<void>) => {
            if (active.has(kind)) return;
            active.add(kind);
            this.failedReads.update((failed) => new Set([...failed].filter((key) => key !== kind)));
            try {
              await run();
            } catch (error) {
              if (this.destroyRef.destroyed || !this.state.release()) return;
              if (error instanceof ReleaseError && error.code === 'invalid') {
                this.state.release.set(null);
                this.map.ready.set(false);
                renderer.destroy();
                this.state.error.set(error);
              } else {
                this.failedReads.update((failed) => new Set([...failed, kind]));
              }
            } finally {
              active.delete(kind);
            }
          };
          const loadSources = () => {
            const current = this.state.release();
            if (!current) return Promise.resolve();
            const { loadCredits, loadSupplement } = current;
            return Promise.all([
              loadCredits &&
                read('loadCredits', async () => {
                  const credits = await loadCredits();
                  if (this.destroyRef.destroyed) return;
                  this.state.release.update((r) => r && { ...r, credits, loadCredits: undefined });
                }),
              loadSupplement &&
                read('loadSupplement', async () => {
                  const extra = await loadSupplement();
                  const latest = this.state.release();
                  if (this.destroyRef.destroyed || !latest) return;
                  const complete = { ...latest, ...extra, loadSupplement: undefined };
                  this.state.release.set(complete);
                  setPlaces(complete);
                  await this.state.prepareSearch(complete);
                }),
            ]).then(() => undefined);
          };
          this.retry = loadSources;
          await Promise.all([
            loadSources(),
            renderer.enableGestures?.().catch(() => {
              if (!this.destroyRef.destroyed) this.gesturesFailed.set(true);
            }),
            release.loadSupplement || this.state.searchError()
              ? undefined
              : this.state.prepareSearch(release),
          ]);
        })
        .catch((error) => {
          if (!this.destroyRef.destroyed) this.scene.lineError.set(error);
        });
      void this.link.restore(async (current) => {
        this.map.ready.set(true);
        const layers = this.scene.restoreLayerOverlays(initial.layers);
        if (strategyLens(initial.lens)) {
          await submitted;
          if (current() && !this.scene.pendingLens())
            await this.scene.restoreLens(release, initial, current);
        }
        await layers;
        if (initial.riesenrad) {
          await submitted;
          await openLinkedView(current);
        }
      });
    } catch (error) {
      clearTimeout(timer);
      failed = true;
      this.map.renderer?.destroy();
      if (this.destroyRef.destroyed) return;
      this.map.ready.set(false);
      this.state.release.set(null);
      this.state.error.set(error);
      if (this.state.releaseNotFound()) this.state.loadEditions();
    }
  }
}
