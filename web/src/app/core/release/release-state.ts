import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, computed, inject, isDevMode, signal } from '@angular/core';
import { editionPickerEnabled } from '../../public-mode';
import { AtlasLink } from '../atlas-link';
import { I18n, type Message } from '../i18n/i18n';
import { tileKey } from '../grid/grid';
import type { HeaderTotals } from './header-totals';
import { indexPlaces, indexSearchPlaces, municipalityContext, type Place } from './places';
import { ReleaseError } from './release-error';
import { RELEASE_OPENING } from '../../app.config';
import { archivedEditions, releaseChoiceLabels } from './release-choices';
import type { AdminUnit, MetricData, Release, ReleaseChoice } from './release';

const ERROR_MESSAGES: Record<ReleaseError['code'], Message> = {
  version: 'versionError',
  grid: 'gridError',
  invalid: 'invalidError',
  fetch: 'fetchError',
  'not-found': 'releaseNotFound',
};

@Injectable()
export class ReleaseState {
  private readonly window = inject(DOCUMENT).defaultView!;
  private readonly i18n = inject(I18n);
  private readonly opening = inject(RELEASE_OPENING);
  private readonly loader = this.opening.loader;
  private readonly link = inject(AtlasLink);
  private readonly destroyRef = inject(DestroyRef);
  private readonly initial = this.link.initial;
  readonly error = signal<unknown>(null);
  readonly places = signal<readonly Place[]>([]);
  readonly placesReady = signal(false);
  readonly searchError = signal<unknown>(null);
  readonly terrain = signal<MetricData | undefined>(undefined);
  readonly totals = signal<HeaderTotals | undefined>(undefined);
  private placeIndex?: Pick<ReturnType<typeof indexPlaces>, 'municipality' | 'unitsById'>;
  private searchRequest?: Promise<void>;
  private totalsRequest?: Promise<void>;
  readonly release = signal<Release | null>(null);
  readonly showEditionPicker = editionPickerEnabled(this.window, isDevMode());
  private readonly releaseChoices = signal<ReleaseChoice[]>([]);
  private readonly releaseIndex = signal<ReleaseChoice[]>([]);
  private readonly defaultEditionId = signal<string | null>(null);
  readonly developmentEditions = this.releaseChoices.asReadonly();
  readonly editionOptions = computed(() =>
    releaseChoiceLabels(this.releaseChoices(), this.i18n.language()),
  );
  readonly editionArchive = computed(() =>
    releaseChoiceLabels(
      archivedEditions(
        this.releaseIndex(),
        this.release()?.manifest.releaseId ?? '',
        this.defaultEditionId(),
      ),
      this.i18n.language(),
    ),
  );
  readonly earlierEdition = computed(() => {
    const edition = this.release()?.manifest;
    const defaultId = this.defaultEditionId();
    // Only an older edition of the same world as the default gets the "switch to current" notice; other worlds
    // (fixtures, mock releases) are not editions of the current atlas.
    const world = (id: string) => id.split(/-\d{4}\./)[0];
    return this.initial.releaseId &&
      edition &&
      defaultId &&
      edition.releaseId !== defaultId &&
      world(edition.releaseId) === world(defaultId)
      ? edition
      : null;
  });
  readonly releaseSelection = signal(this.initial.releaseId);
  readonly releaseNotFound = computed(() => {
    const error = this.error();
    return (
      this.initial.releaseId !== null && error instanceof ReleaseError && error.code === 'not-found'
    );
  });
  readonly hasAdvisors = computed(() => {
    const release = this.release();
    return (
      !!release?.explorer &&
      release.manifest.countries.some(({ iso, role }) => iso === 'AT' && role === 'full')
    );
  });
  readonly hasStates = computed(
    () => this.release()?.units.some(({ level }) => level === 'state') ?? false,
  );
  readonly canSearch = computed(() =>
    this.placesReady()
      ? this.places().length > 0
      : !!(
          this.release()?.units.some(({ name }) => typeof name === 'string' && name.trim()) ||
          this.release()?.lakes?.size ||
          this.release()?.wonders?.length
        ),
  );
  readonly creditsBySource = computed(
    () => new Map(this.release()?.credits.map((credit) => [credit.source, credit])),
  );

  async load(): Promise<Release> {
    const { release, selection } = await this.opening.result;
    this.releaseSelection.set(selection);
    return release;
  }

  index(release: Release, population?: MetricData, terrain?: MetricData) {
    const { places, municipality, labels, unitsById } = indexPlaces(release, population);
    this.places.set(places);
    this.placesReady.set(!release.placeSummary);
    this.placeIndex = { municipality, unitsById };
    this.terrain.set(terrain);
    return { labels, municipality };
  }

  publish(release: Release): void {
    this.release.set(release);
    this.loadEditions();
  }

  loadEditions(): void {
    void this.loader.index().then((index) => {
      if (!this.destroyRef.destroyed) this.releaseIndex.set(index);
    });
    void this.loader.defaultEditionId().then(
      (id) => {
        if (!this.destroyRef.destroyed) this.defaultEditionId.set(id);
      },
      () => {
        /* The current edition remains usable without the default alias. */
      },
    );
    if (this.showEditionPicker) {
      void this.loader.list().then(
        (choices) => {
          if (!this.destroyRef.destroyed) this.releaseChoices.set(choices);
        },
        async () => {
          const index = await this.loader.index();
          if (!this.destroyRef.destroyed) this.releaseChoices.set(index);
        },
      );
    }
  }

  loadTotals(): void {
    const release = this.release();
    if (!release || this.totalsRequest) return;
    this.totalsRequest = import('./header-totals')
      .then(({ loadHeaderTotals }) => loadHeaderTotals(release))
      .then((totals) => {
        if (!this.destroyRef.destroyed) this.totals.set(totals);
      })
      .catch(() => {
        // Explorer sidecars are optional. The map and tile count remain available.
        this.totalsRequest = undefined;
      });
  }

  prepareSearch(release = this.release()): Promise<void> {
    if (!release?.placeSummary || this.placesReady()) return Promise.resolve();
    return (this.searchRequest ??= this.indexSearch(release).finally(() => {
      this.searchRequest = undefined;
    }));
  }

  private async indexSearch(release: Release): Promise<void> {
    this.searchError.set(null);
    try {
      const [fragments, population, supplement] = await Promise.all([
        release.loadFragments?.(),
        this.optionalMetric(release, 'pop.total'),
        release.loadSupplement?.(),
      ]);
      if (this.destroyRef.destroyed) return;
      const places = await indexSearchPlaces(
        { ...release, ...supplement, placeSummary: undefined, fragments },
        population,
      );
      if (this.destroyRef.destroyed) return;
      this.places.set(places);
      this.placesReady.set(true);
    } catch (error) {
      if (!this.destroyRef.destroyed) this.searchError.set(error);
    }
  }

  async resolvePlace(place: Place): Promise<Place | undefined> {
    if (place.level === 'lake' || place.level === 'site') return place;
    await this.prepareSearch();
    if (this.destroyRef.destroyed || !this.placesReady()) return undefined;
    return this.places().find(({ id }) => id === place.id);
  }

  municipalityAt(index: number): AdminUnit | undefined {
    return this.placeIndex?.municipality.get(index)?.unit;
  }

  tile(index: number) {
    const release = this.release()!;
    const { q, r, country } = release.tiles;
    const municipality = this.municipalityAt(index);
    return {
      key: tileKey(q[index], r[index]),
      country: country[index],
      fog: release.fogTiles[index],
      municipality: municipality?.name,
      municipalityId: municipality?.id,
      lakes: release.lakes?.get(index),
      unesco: release.unesco?.get(index),
    };
  }

  tileAdmin(index: number, municipalityId?: string) {
    const places = this.placeIndex;
    const unit = municipalityId
      ? places?.unitsById.get(municipalityId)
      : places?.municipality.get(index)?.unit;
    return places && unit
      ? { ...municipalityContext(unit, places.unitsById), status: unit.status }
      : undefined;
  }

  optionalMetric(release: Release, id: string): Promise<MetricData | undefined> {
    return release.metricsById.has(id)
      ? release.metric(id).catch(() => undefined)
      : Promise.resolve(undefined);
  }
  switchRelease(id: string): void {
    if (!id || id === this.releaseSelection()) return;
    const url = new URL(this.link.releaseHref(id));
    url.searchParams.delete('tile');
    url.searchParams.delete('unit');
    url.searchParams.delete('city');
    url.searchParams.delete('cityTab');
    url.searchParams.delete('place');
    url.searchParams.delete('region');
    url.searchParams.delete('view');
    this.window.location.assign(url.href);
  }
  reload(): void {
    this.window.location.reload();
  }

  errorText(error: unknown): string {
    if (error instanceof ReleaseError)
      return `${this.i18n.text(ERROR_MESSAGES[error.code])} · ${error.detail}`;
    return this.i18n.text('mapError');
  }
}
