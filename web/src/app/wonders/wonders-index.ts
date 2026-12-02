import { NgTemplateOutlet } from '@angular/common';
import { RecordLocator } from './record-locator';
import {
  Component,
  Injectable,
  type OnInit,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
  type ElementRef,
} from '@angular/core';
import { I18n, type Message } from '../core/i18n/i18n';
import type { Point } from '../core/grid/grid';
import { AtlasSourceStatus } from '../atlas-source-status';
import type { SourceStatus } from '../map/atlas-startup';
import { foldPlaceName } from '../core/release/places';
import type { Release } from '../core/release/release';
import { ReleaseState } from '../core/release/release-state';
import type { WonderFeature, WonderSite } from '../core/release/wonder-features';
import { austriaLocator, parkFootprints } from './wonder-geography';
import { WonderPicture } from './wonder-picture';
import { wonderIndexPictureFrame } from './wonder-index-picture';
import { WonderRow } from './wonder-row';
import { RowMapPin } from '../row-map-pin';
import { formatWonderStatistic, MODEL_POINT } from './wonder-statistic';
import {
  findWonders,
  landmarkGroup,
  wonderCollection,
  wonderPlaceLine,
  wonderPlaces,
} from './wonders-index-data';

const PARK_SHARE = 'protected.nationalpark';

export interface WonderSelection {
  id: string;
  kind: WonderFeature['kind'];
  target: 'detail' | 'map';
  tile: number;
  point: Point;
}

@Injectable({ providedIn: 'root' })
class WondersViewState {
  readonly views = new WeakMap<
    readonly WonderFeature[],
    { query: string; top: number; left: number }
  >();
}

@Component({
  selector: 'app-wonders-index',
  imports: [
    NgTemplateOutlet,
    RecordLocator,
    WonderPicture,
    WonderRow,
    RowMapPin,
    AtlasSourceStatus,
  ],
  templateUrl: './wonders-index.html',
  styleUrls: ['./wonders-index.scss', './wonders-index-responsive.scss'],
})
export class WondersIndex implements OnInit {
  readonly wonders = input.required<readonly WonderFeature[]>();
  readonly sourcesStatus = input<SourceStatus | null>(null);
  readonly closed = output<WonderSelection | undefined>();
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private readonly body = viewChild.required<ElementRef<HTMLElement>>('body');
  private readonly search = viewChild.required<ElementRef<HTMLInputElement>>('search');
  private readonly recordsStrip = viewChild<ElementRef<HTMLElement>>('recordsStrip');
  private readonly release = inject(ReleaseState).release;
  private readonly viewState = inject(WondersViewState);
  private readonly parkData = signal<{
    release: Release;
    footprints: ReturnType<typeof parkFootprints>;
  } | null>(null);

  protected readonly picture = wonderIndexPictureFrame;
  protected readonly i18n = inject(I18n);
  protected readonly initialFocus = signal(false);
  protected readonly query = signal('');
  protected readonly recordIndex = signal(0);
  protected readonly hasPeakRecord = ({ label }: { label: Message }) =>
    label === 'wonderRecordPeak';
  protected readonly filter = computed(() => foldPlaceName(this.query()));
  protected readonly collection = computed(() =>
    wonderCollection(this.wonders(), this.i18n.language()),
  );
  protected readonly hits = computed(() => {
    const query = this.filter();
    return query ? findWonders(this.collection().ordered, query) : [];
  });
  protected readonly places = computed(() => wonderPlaces(this.release()?.units ?? []));
  protected readonly locator = computed(() => {
    const release = this.release();
    return release ? austriaLocator(release.tiles) : undefined;
  });
  protected readonly footprints = computed(() => {
    const data = this.parkData();
    return data?.release === this.release() ? data?.footprints : undefined;
  });
  protected readonly group = landmarkGroup;

  constructor() {
    effect((onCleanup) => {
      const release = this.release();
      const parks = this.wonders().filter(({ kind }) => kind === 'park');
      if (!parks.length || !release?.metricsById.has(PARK_SHARE)) return;
      const { states } = this.places();
      let active = true;
      onCleanup(() => (active = false));
      void release
        .metric(PARK_SHARE)
        .then(({ values }) => {
          if (active)
            this.parkData.set({
              release,
              footprints: parkFootprints(parks, release, values, states),
            });
        })
        .catch(() => {
          // The index remains usable when the optional park layer cannot be loaded.
          if (active) this.parkData.set(null);
        });
    });

    afterNextRender(() => {
      const dialog = this.dialog().nativeElement;
      this.initialFocus.set(!dialog.ownerDocument.activeElement?.matches(':focus-visible'));
      const saved = this.viewState.views.get(this.wonders());
      dialog.showModal();
      if (!saved) return;
      this.body().nativeElement.scrollTop = saved.top;
      const strip = this.recordsStrip()?.nativeElement;
      if (strip) {
        strip.scrollLeft = saved.left;
        this.updateRecordIndex(strip);
      }
    });
  }

  ngOnInit(): void {
    this.query.set(this.viewState.views.get(this.wonders())?.query ?? '');
  }

  protected updateFilter(query: string): void {
    this.query.set(query);
    this.recordIndex.set(0);
    this.body().nativeElement.scrollTop = 0;
  }

  protected updateRecordIndex(strip: HTMLElement): void {
    const first = strip.firstElementChild as HTMLElement | null;
    if (!first) return;
    const cards = Array.from(strip.children) as HTMLElement[];
    const nearest = cards.reduce((best, card, index) => {
      const distance = (item: HTMLElement) =>
        Math.abs(item.offsetLeft - first.offsetLeft - strip.scrollLeft);
      return distance(card) < distance(cards[best]) ? index : best;
    }, 0);
    this.recordIndex.set(nearest);
  }

  protected resetFilter(): void {
    this.updateFilter('');
    this.search().nativeElement.focus({ preventScroll: true });
  }

  protected dismiss(event: Event): void {
    // A search field consumes Escape to clear its value before the dialog can handle it.
    event.preventDefault();
    event.stopPropagation();
    this.choose();
  }

  protected choose(
    wonder?: WonderFeature,
    tile = wonder?.sites[0]?.tile,
    target: WonderSelection['target'] = 'detail',
  ): void {
    if (!this.sourcesStatus()) this.rememberView();
    this.dialog().nativeElement.close();
    const site = wonder?.sites.find((site) => site.tile === tile);
    this.closed.emit(
      wonder && site
        ? { id: wonder.id, kind: wonder.kind, tile: site.tile, point: [site.x, site.y], target }
        : undefined,
    );
  }

  private rememberView(): void {
    this.viewState.views.set(this.wonders(), {
      query: this.query(),
      top: this.body().nativeElement.scrollTop,
      left: this.recordsStrip()?.nativeElement.scrollLeft ?? 0,
    });
  }

  protected location(wonder: WonderFeature, site?: WonderSite): string {
    if (site)
      return this.i18n
        .text('wonderMatchedLocation')
        .replace('{name}', () => this.i18n.label(site.name));
    const place = wonderPlaceLine(
      wonder,
      this.places(),
      this.i18n.language(),
      this.footprints()?.get(wonder.id)?.states,
    );
    return wonder.id === MODEL_POINT
      ? [this.i18n.label(wonder.name), place].filter(Boolean).join(' · ')
      : place;
  }

  protected title(wonder: WonderFeature): string {
    return wonder.id === MODEL_POINT
      ? this.i18n.text('wonderHighestModelPoint')
      : this.i18n.label(wonder.name);
  }

  protected value(wonder: WonderFeature) {
    return formatWonderStatistic(wonder, this.i18n);
  }

  protected groupLabel(group: ReturnType<typeof landmarkGroup>): string {
    return this.i18n.text(`wonderGroup_${group}`);
  }

  protected count(count: number, singular: Message, plural: Message) {
    return this.i18n.text(count === 1 ? singular : plural);
  }
}
