import { computed } from '@angular/core';
import type { Message } from '../core/i18n/i18n';
import type { CityProfile } from './city-profile';
import { POPULATION } from './municipalities';
import {
  allocateFigures,
  DERIVED,
  STANDOUT_HIGH,
  STANDOUT_LOW,
  comparisonValue,
  formatGdpPerPerson,
  pictogramScale,
  standout,
  valueOf,
  type DerivedId,
  type Standout,
} from './profile';

const EDUCATION_FIGURES = 20;
const PICTOGRAM_FIGURES = 20;
/** Densities of towns always dwarf the national mean; they stay in the comparisons, not standouts. */
const DENSITIES = new Set(['pop.density', 'workplace.density']);

/** A municipal value, its release comparison, the standout flag and its sources. */
interface Compared {
  id: string;
  label: string;
  value: number | null;
  national: number | null;
  text: string;
  nationalText: string;
  coverage: string;
  comparisonLabel: string;
  standout: Standout;
  /** Column IDs whose sources back the value (derived values list both). */
  columns: string[];
}

interface Figure {
  kind: string;
  half: boolean;
}

export class CityComparisons {
  constructor(private readonly profile: CityProfile) {}

  private compare(
    id: string,
    label: string,
    value: number | null,
    columns: string[],
    format: (value: number) => string,
    options: { highOnly?: boolean } = {},
  ): Compared {
    const reference = comparisonValue(
      this.profile.byId(),
      this.profile.peers(),
      id,
      this.profile.city()?.iso,
    );
    const national = reference?.value ?? null;
    let flag = standout(value, national);
    if (options.highOnly && flag === 'low') flag = null;
    return {
      id,
      label,
      value,
      national,
      text: value === null ? '–' : format(value),
      nationalText: national === null ? '–' : format(national),
      coverage: reference
        ? this.profile.coverageText(reference.count, id === 'nightsPerResident')
        : '',
      comparisonLabel: DENSITIES.has(id)
        ? `${this.profile.comparisonCountry()} · ${this.profile.i18n.text('cityDensityAverage')}`
        : this.profile.comparisonCountry(),
      standout: flag,
      columns,
    };
  }

  /** Every compared measure of the profile, keyed for the tabs. */
  readonly compared = computed(() => {
    const city = this.profile.city();
    if (!city) return new Map<string, Compared>();
    const columns = this.profile.byId();
    const value = (id: string) => valueOf(columns, id, city);
    const derived = (id: DerivedId) => DERIVED[id](columns, city);
    const out = new Map<string, Compared>();
    const add = (entry: Compared) => out.set(entry.id, entry);
    const text = (key: Message) => this.profile.i18n.text(key);
    if (this.profile.has('gdp.total', POPULATION)) {
      const modelled = columns.get('gdp.total')?.method === 'modelled';
      add(
        this.compare(
          'gdpPerPerson',
          text('cityGdpPerPerson') + (modelled ? ' · ' + text('cityGdpEstimate') : ''),
          derived('gdpPerPerson'),
          ['gdp.total', POPULATION],
          (v) => formatGdpPerPerson(v, this.profile.i18n.language(), modelled),
        ),
      );
    }
    if (this.profile.has('pop.density')) {
      add(
        this.compare(
          'pop.density',
          this.profile.columnLabel('pop.density'),
          value('pop.density'),
          ['pop.density'],
          (v) => `${this.profile.number(v)} ${this.profile.i18n.unit('persons/km²')}`,
        ),
      );
    }
    for (const id of [
      'education.tertiary',
      'education.secondary',
      'unemployment.aest',
      'built.share',
    ]) {
      if (this.profile.has(id))
        add(
          this.compare(id, this.profile.columnLabel(id), value(id), [id], (v) =>
            this.profile.share(v),
          ),
        );
    }
    if (this.profile.has('protected.nationalpark')) {
      add(
        this.compare(
          'protected.nationalpark',
          this.profile.columnLabel('protected.nationalpark'),
          value('protected.nationalpark'),
          ['protected.nationalpark'],
          (v) => this.profile.share(v),
          { highOnly: true },
        ),
      );
    }
    if (this.profile.has('workplace.total', POPULATION)) {
      add(
        this.compare(
          'jobsPerResident',
          text('cityJobsPerResident'),
          derived('jobsPerResident'),
          ['workplace.total', POPULATION],
          (v) => this.profile.number(v, 2),
        ),
      );
    }
    if (this.profile.has('workplace.density')) {
      add(
        this.compare(
          'workplace.density',
          this.profile.columnLabel('workplace.density'),
          value('workplace.density'),
          ['workplace.density'],
          (v) => `${this.profile.number(v)} ${this.profile.i18n.unit('persons/km²')}`,
        ),
      );
    }
    if (this.profile.has('heritage.monuments', POPULATION)) {
      add(
        this.compare(
          'monumentsPerThousand',
          text('cityMonumentsPerThousand'),
          derived('monumentsPerThousand'),
          ['heritage.monuments', POPULATION],
          (v) => this.profile.number(v, 1),
        ),
      );
    }
    if (this.profile.has('tourism.summer.nights', 'tourism.winter.nights', POPULATION)) {
      add(
        this.compare(
          'nightsPerResident',
          text('cityNightsPerResident'),
          derived('nightsPerResident'),
          ['tourism.summer.nights', 'tourism.winter.nights', POPULATION],
          (v) => this.profile.number(v, 1),
        ),
      );
    }
    for (const [id, unit, digits] of [
      ['climate.temperature', '°C', 1],
      ['climate.precipitation', 'mm', 0],
      ['climate.sunshine', 'h', 0],
      ['elev.mean', 'm', 0],
    ] as const) {
      if (this.profile.has(id)) {
        const entry = this.compare(
          id,
          this.profile.columnLabel(id),
          value(id),
          [id],
          (v) => `${this.profile.number(v, digits)} ${unit}`,
        );
        // Ratios of temperatures and elevations are not meaningful standouts.
        if (id === 'climate.temperature' || id === 'elev.mean') entry.standout = null;
        add(entry);
      }
    }
    return out;
  });

  /** Measures at least 1.5× or at most 0.67× the comparison value, strongest first. */
  readonly standouts = computed(() =>
    [...this.compared().values()]
      .flatMap((entry) => {
        const { value, national } = entry;
        if (
          !entry.standout ||
          DENSITIES.has(entry.id) ||
          value === null ||
          national === null ||
          value <= 0 ||
          national <= 0
        )
          return [];
        const ratio = value / national;
        return ratio > 0 && Number.isFinite(ratio)
          ? [{ ...entry, score: Math.abs(Math.log(ratio)) }]
          : [];
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, 4),
  );

  entry(id: string): Compared | undefined {
    return this.compared().get(id);
  }

  /** Education pictogram: tertiary, secondary, other, in 20 figures; the comparison's tertiary share marked. */
  readonly education = computed(() => {
    const tertiary = this.entry('education.tertiary');
    const secondary = this.entry('education.secondary');
    if (tertiary?.value == null || secondary?.value == null) return null;
    const [t, s, o] = allocateFigures([tertiary.value, secondary.value], EDUCATION_FIGURES);
    const figures: Figure[] = [
      ...Array.from({ length: t }, () => ({ kind: 'tertiary', half: false })),
      ...Array.from({ length: s }, () => ({ kind: 'secondary', half: false })),
      ...Array.from({ length: o }, () => ({ kind: 'other', half: false })),
    ];
    return {
      figures,
      marker: tertiary.national === null ? null : Math.min(1, tertiary.national),
      tertiary,
      secondary,
      other: Math.max(0, 1 - tertiary.value - secondary.value),
    };
  });

  /** Residents and jobs on one scale ("each figure ≈ N people"), the comparison's jobs ratio marked. */
  readonly workforce = computed(() => {
    const city = this.profile.city();
    if (!city || !this.profile.has('workplace.total', POPULATION)) return null;
    const residents = valueOf(this.profile.byId(), POPULATION, city);
    const jobs = valueOf(this.profile.byId(), 'workplace.total', city);
    if (residents === null || jobs === null) return null;
    const scale = pictogramScale([residents, jobs], PICTOGRAM_FIGURES);
    const ratio = this.entry('jobsPerResident');
    const row = (count: number, kind: string): Figure[] =>
      Array.from({ length: Math.ceil(count) }, (_, index) => ({
        kind,
        half: index + 1 > count,
      }));
    return {
      perFigure: scale.perFigure,
      residents: { value: residents, figures: row(scale.figures[0], 'residents') },
      jobs: { value: jobs, figures: row(scale.figures[1], 'jobs') },
      // Where the jobs row would end at the comparison's jobs-per-resident ratio.
      marker:
        ratio?.national == null
          ? null
          : Math.min(1, (residents * ratio.national) / scale.perFigure / PICTOGRAM_FIGURES),
      ratio,
    };
  });
  percentText(value: number): string {
    return this.profile.share(value);
  }

  perFigureText(people: number): string {
    return this.profile.i18n.text('cityEachFigure').replace('{n}', this.profile.number(people));
  }

  ratioText(entry: { value: number | null; national: number | null }): string {
    if (entry.value === null || !entry.national) return '';
    const value = entry.value / entry.national;
    const ratio = this.profile.i18n.number(
      value,
      Math.abs(value) < 1 ? { maximumSignificantDigits: 2 } : { maximumFractionDigits: 1 },
    );
    return this.profile.i18n.language() === 'de' ? this.comparisonRatio(ratio) : `${ratio}×`;
  }
  private comparisonRatio(ratio: string): string {
    return this.profile.i18n
      .text(this.profile.city()?.iso === 'AT' ? 'cityRatio' : 'cityRatioOther')
      .replace('{ratio}', ratio)
      .replace('{country}', this.profile.comparisonCountry());
  }

  readonly highStandoutText = computed(() =>
    this.profile.i18n
      .text('cityStandoutHigh')
      .replace('{ratio}', this.comparisonRatio(this.profile.number(STANDOUT_HIGH, 2))),
  );

  readonly lowStandoutText = computed(() =>
    this.profile.i18n
      .text('cityStandoutLow')
      .replace('{ratio}', this.comparisonRatio(this.profile.number(STANDOUT_LOW, 2))),
  );
}
