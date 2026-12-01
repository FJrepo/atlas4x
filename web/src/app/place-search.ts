import {
  Component,
  computed,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  viewChild,
  type ElementRef,
} from '@angular/core';
import { I18n } from './core/i18n/i18n';
import { matchPlaces, placeLevelKey, searchPlaceName, type Place } from './core/release/places';

@Component({
  selector: 'app-place-search',
  templateUrl: './place-search.html',
  styleUrl: './place-search.scss',
})
export class PlaceSearch {
  readonly places = input.required<readonly Place[]>();
  readonly enabled = input.required<boolean>();
  readonly ready = input.required<boolean>();
  readonly error = input<string | null>(null);
  readonly requested = output<void>();
  readonly chosen = output<Place>();
  protected readonly i18n = inject(I18n);
  protected readonly query = signal('');
  protected readonly expanded = signal(false);
  protected readonly results = computed(() => matchPlaces(this.places(), this.query()));
  protected readonly activeIndex = linkedSignal<Place[], number>({
    source: this.results,
    computation: (results, previous) => {
      const active = previous?.source[previous.value];
      return active
        ? Math.max(
            0,
            results.findIndex(({ id }) => id === active.id),
          )
        : 0;
    },
  });
  protected readonly searchPlaceName = searchPlaceName;
  protected readonly placeLevelKey = placeLevelKey;
  protected readonly showResults = computed(
    () =>
      this.expanded() &&
      !!this.query().trim() &&
      (this.results().length > 0 || this.ready() || !!this.error()),
  );
  private readonly field = viewChild.required<ElementRef<HTMLInputElement>>('field');

  /** Focuses the search field (the "/" shortcut). */
  focus(): void {
    const field = this.field().nativeElement;
    field.focus();
    field.select();
  }

  protected onFocus(): void {
    this.expanded.set(true);
    if (!this.ready()) this.requested.emit();
  }

  protected placeKind(place: Place): string {
    const level = this.i18n.text(this.placeLevelKey(place));
    const countries = place.lakeCountries;
    if (!countries) return level;
    const prefix = countries.partly ? this.i18n.text('lakePartlyIn') + ' ' : '';
    return [level, prefix + countries.foreign.join('/')].join(' · ');
  }

  protected placeContext(place: Place): string {
    if (place.level === 'lake') return '';
    return [place.state ?? place.iso, place.district].filter(Boolean).join(' · ');
  }

  protected update(query: string): void {
    this.query.set(query);
    this.expanded.set(true);
    this.activeIndex.set(0);
    if (query.trim() && !this.ready()) this.requested.emit();
  }

  protected onKey(event: KeyboardEvent): void {
    if (event.key === 'Escape' && this.showResults()) {
      event.stopPropagation();
      event.preventDefault();
      this.expanded.set(false);
      return;
    }
    const results = this.results();
    if (!results.length) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (this.expanded()) {
        const step = event.key === 'ArrowDown' ? 1 : -1;
        this.activeIndex.update((index) => (index + step + results.length) % results.length);
      } else {
        this.expanded.set(true);
        this.activeIndex.set(event.key === 'ArrowDown' ? 0 : results.length - 1);
      }
      const id = `place-match-${this.activeIndex()}`;
      requestAnimationFrame(() =>
        document.getElementById(id)?.scrollIntoView({ block: 'nearest' }),
      );
    } else if (event.key === 'Enter' && this.expanded()) {
      event.preventDefault();
      this.choose(results[this.activeIndex()] ?? results[0]);
    }
  }

  protected choose(place: Place): void {
    this.query.set(place.name);
    this.expanded.set(false);
    this.chosen.emit(place);
  }
}
