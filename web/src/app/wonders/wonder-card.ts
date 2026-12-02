import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, effect, inject, input, linkedSignal } from '@angular/core';
import { I18n } from '../core/i18n/i18n';
import type { Credit } from '../core/release/release';
import type { WonderFeature, WonderKind } from '../core/release/wonder-features';
import { DisclosureChevron } from '../disclosure-chevron';
import { RIESENRAD_ID } from '../eggs/riesenrad-id';
import { riesenradCopy } from '../eggs/riesenrad-copy';
import { RiesenradEggState } from '../eggs/riesenrad-egg-state';
import { ZwentendorfEgg } from '../eggs/zwentendorf-egg';
import { formatWonderStatistic, MODEL_POINT } from './wonder-statistic';
import type { WonderSelection } from './wonders-index';

@Component({
  selector: 'app-wonder-card',
  imports: [NgTemplateOutlet, ZwentendorfEgg, DisclosureChevron],
  templateUrl: './wonder-card.html',
  styleUrl: './wonder-card.scss',
})
export class WonderCard {
  readonly wonder = input.required<WonderFeature>();
  readonly credits = input.required<readonly Credit[]>();
  readonly tile = input<number>();
  readonly municipality = input<string>();
  readonly detailsRequest = input<WonderSelection>();
  protected readonly detailsOpen = linkedSignal(() => !!this.detailsRequest());
  protected readonly i18n = inject(I18n);
  protected readonly modelPoint = MODEL_POINT;
  protected readonly riesenrad = inject(RiesenradEggState, { optional: true });
  protected readonly isRiesenradVisit = computed(
    () =>
      this.wonder().id === RIESENRAD_ID && this.tile() !== undefined && !!this.localSites().length,
  );
  protected readonly viewCopy = computed(() => riesenradCopy[this.i18n.language()]);
  protected readonly formattedStatistic = computed(() =>
    formatWonderStatistic(this.wonder(), this.i18n),
  );
  protected readonly sources = computed(() =>
    this.wonder().sources.flatMap((id) => this.credits().filter((credit) => credit.source === id)),
  );
  protected readonly localSites = computed(() =>
    this.wonder().sites.filter(
      (site) =>
        site.tile === this.tile() ||
        (this.municipality() !== undefined && site.municipalities.includes(this.municipality()!)),
    ),
  );
  protected readonly propertyUrl = computed(
    () => 'https://whc.unesco.org/en/list/' + this.wonder().id.match(/\d+/)?.[0] + '/',
  );

  constructor() {
    effect(() => {
      if (this.isRiesenradVisit()) this.riesenrad?.visits.update((visits) => visits + 1);
    });
  }

  protected heading(kind: WonderKind): string {
    return this.i18n.text(`wonder_${kind}`);
  }
}
