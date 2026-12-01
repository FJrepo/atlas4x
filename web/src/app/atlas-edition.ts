import { Component, computed, inject, input, output } from '@angular/core';
import { I18n } from './core/i18n/i18n';
import { formatHeaderGdp, fullCoverageCountries } from './core/release/header-totals';
import type { Release } from './core/release/release';
import { ReleaseState } from './core/release/release-state';
import { dataVintage, editionSequence } from './core/release/vintage';

@Component({
  selector: 'app-atlas-edition',
  templateUrl: './atlas-edition.html',
  styleUrl: './atlas-edition.scss',
})
export class AtlasEdition {
  readonly release = input.required<Release>();
  readonly closed = output<void>();
  protected readonly i18n = inject(I18n);
  protected readonly state = inject(ReleaseState);
  protected readonly vintage = computed(() =>
    dataVintage(this.release().metrics, this.i18n.language()),
  );
  protected readonly choices = computed(() => {
    const options = this.state.developmentEditions();
    const titles = new Map(options.map(({ id, title }) => [id, title]));
    const current = this.release().manifest.releaseId;
    return options.flatMap(({ id, target, title }) => {
      if (id === current || target === current) return [];
      const releaseId = target ?? id;
      const [facts, variant] = releaseId.split('+');
      const revision = /\.r(\d+)(?:-public)?$/.exec(variant ?? facts)?.[1];
      const edition = editionSequence(facts, this.i18n.language());
      const name = target ? (titles.get(target) ?? id) : title;
      const label = [
        target ? this.i18n.text('defaultEditionChoice') : '',
        typeof name === 'string' ? name : this.i18n.label(name),
        edition,
        revision ? `${this.i18n.text('editionRevision')} ${revision}` : '',
      ]
        .filter(Boolean)
        .join(' · ');
      return [{ id, label }];
    });
  });
  protected readonly headerGdp = computed(() => {
    const gdp = this.state.totals()?.gdp;
    return gdp ? formatHeaderGdp(gdp, this.i18n.language()) : null;
  });
  protected readonly coverageNames = computed(() => {
    const current = this.release();
    return current
      ? fullCoverageCountries(current.manifest.countries).map((iso) => this.i18n.country(iso))
      : [];
  });
  protected readonly coverageLabel = computed(() => {
    const current = this.release();
    const names = this.coverageNames();
    return current && names.length === 1 && names[0] === this.i18n.label(current.manifest.title)
      ? names[0]
      : this.i18n.text('fullCoverage');
  });
  protected readonly coverageDescription = computed(() => {
    const names = new Intl.ListFormat(this.i18n.language()).format(this.coverageNames());
    return `${this.i18n.text('fullCoverage')} (${names}). ${this.i18n.text('publishedTotal')}`;
  });
}
