import {
  Component,
  afterRenderEffect,
  inject,
  input,
  output,
  signal,
  viewChild,
  type ElementRef,
  type OutputEmitterRef,
} from '@angular/core';
import { AtlasLink } from './core/atlas-link';
import { I18n } from './core/i18n/i18n';
import type { Place } from './core/release/places';
import { ReleaseState } from './core/release/release-state';
import { editionSequence } from './core/release/vintage';
import { Theme } from './core/theme';
import { AtlasEdition } from './atlas-edition';
import { MapViewport } from './map/map-viewport';
import { PlaceSearch } from './place-search';

@Component({
  selector: 'header[appAtlasHeader]',
  imports: [AtlasEdition, PlaceSearch],
  templateUrl: './atlas-header.html',
})
export class AtlasHeader {
  readonly location = input<string>();
  readonly cityProfileOpen = input(false);
  readonly explorerOpen = input.required<boolean>();
  readonly panelToggle = input<{ label: string; target: string } | null>(null);
  readonly panelToggled = output<void>();
  readonly citiesOpen = input.required<boolean>();
  readonly place = output<Place>();
  readonly explorerToggle = output<void>();
  readonly wonders = output<void>();
  readonly advisors = output<void>();
  readonly cities = output<void>();
  readonly help = output<HTMLElement>();
  readonly sources = output<HTMLElement>();

  protected readonly i18n = inject(I18n);
  protected readonly theme = inject(Theme);
  protected readonly state = inject(ReleaseState);
  protected readonly link = inject(AtlasLink);
  protected readonly map = inject(MapViewport);
  readonly firstFrame = input(true);
  protected readonly focusRequested = signal(false);
  private readonly search = viewChild<PlaceSearch>('search');
  constructor() {
    afterRenderEffect(() => {
      if (this.focusRequested() && this.search()) {
        this.search()!.focus();
        this.focusRequested.set(false);
      }
    });
  }
  private readonly searchPanel = viewChild<ElementRef<HTMLElement>>('searchPanel');
  private readonly searchTrigger = viewChild<ElementRef<HTMLButtonElement>>('searchTrigger');
  private readonly utilities = viewChild.required<ElementRef<HTMLElement>>('utilitiesPanel');
  private readonly utilitiesTrigger = viewChild<ElementRef<HTMLButtonElement>>('utilitiesTrigger');
  private readonly explorerTrigger = viewChild<ElementRef<HTMLButtonElement>>('explorerTrigger');
  private readonly citiesTrigger = viewChild<ElementRef<HTMLButtonElement>>('citiesTrigger');
  private readonly wondersTrigger = viewChild<ElementRef<HTMLButtonElement>>('wondersTrigger');
  private readonly advisorsTrigger = viewChild<ElementRef<HTMLButtonElement>>('advisorsTrigger');

  protected readonly editionSequence = editionSequence;
  protected readonly vintageOpen = signal(false);

  protected vintageToggled(event: ToggleEvent): void {
    const open = event.newState === 'open';
    this.vintageOpen.set(open);
    if (open) void this.state.loadTotals();
  }

  protected closeVintage(details: HTMLElement, trigger: HTMLButtonElement): void {
    details.hidePopover();
    trigger.focus({ preventScroll: true });
  }

  focusSearch(): void {
    const panel = this.searchPanel()?.nativeElement;
    if (panel?.popover && !panel.matches(':popover-open')) {
      panel.showPopover({ source: this.searchTrigger()?.nativeElement });
    }
    this.focusRequested.set(true);
  }

  protected searchToggled(event: ToggleEvent): void {
    if (event.newState === 'open') this.focusRequested.set(true);
  }

  protected choosePlace(place: Place): void {
    const panel = this.searchPanel()?.nativeElement;
    if (panel?.matches(':popover-open')) panel.hidePopover();
    this.place.emit(place);
  }

  protected openUtility(event: Event, action: OutputEmitterRef<HTMLElement>): void {
    const trigger = this.utilitiesTrigger()?.nativeElement;
    if (trigger) {
      this.utilities().nativeElement.hidePopover();
      trigger.focus({ preventScroll: true });
    }
    action.emit(trigger ?? (event.currentTarget as HTMLElement));
  }

  protected closeVintageOnExit(event: FocusEvent): void {
    const details = event.currentTarget as HTMLElement;
    const next = event.relatedTarget as Node | null;
    if (next && !details.contains(next) && details.matches(':popover-open')) {
      details.hidePopover();
    }
  }

  focusTrigger(trigger: 'explorer' | 'wonders' | 'advisors' | 'cities'): void {
    this.trigger(trigger)?.focus({ preventScroll: true });
  }

  trigger(trigger: 'explorer' | 'wonders' | 'advisors' | 'cities'): HTMLButtonElement | undefined {
    switch (trigger) {
      case 'explorer':
        return this.explorerTrigger()?.nativeElement;
      case 'wonders':
        return this.wondersTrigger()?.nativeElement;
      case 'advisors':
        return this.advisorsTrigger()?.nativeElement;
      case 'cities':
        return this.citiesTrigger()?.nativeElement;
    }
  }
}
