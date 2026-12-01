import { NgTemplateOutlet } from '@angular/common';
import {
  Component,
  DestroyRef,
  afterNextRender,
  computed,
  inject,
  input,
  model,
  OnInit,
  output,
  signal,
  viewChild,
  type ElementRef,
} from '@angular/core';
import { municipalities, municipalityTable } from '../city/municipalities';
import { YieldIcon } from '../yields/yield-icon';
import { municipalYieldAllocationNote } from '../yields/municipal-yield-allocation';
import { topYieldMunicipality } from '../yields/yield-leader';
import {
  releaseYields,
  TOTAL_LENS_ID,
  yieldLenses,
  yieldMetricId,
  type YieldName,
} from '../yields/yields';
import { MapScene } from '../map/map-scene';
import { I18n } from '../core/i18n/i18n';
import { AtlasSourceStatus } from '../atlas-source-status';
import type { SourceStatus } from '../map/atlas-startup';
import type { ExplorerTable } from '../core/release/explorer-data';
import type { Release } from '../core/release/release';
import { ADVISOR_METRICS, adviceLabel, advisorBrief, type AdvisorScope } from './advice';
import { AdvisorStatements } from './advisor-statements';

@Component({
  selector: 'app-advisors-panel',
  imports: [NgTemplateOutlet, AdvisorStatements, YieldIcon, AtlasSourceStatus],
  templateUrl: './advisors-panel.html',
  styleUrls: ['../city/cities-index.scss', './advisors-panel.scss'],
})
export class AdvisorsPanel implements OnInit {
  readonly release = input.required<Release>();
  readonly sourcesStatus = input<SourceStatus | null>(null);
  readonly cityId = input<string | null>(null);
  readonly selected = model<string | null>(null);
  readonly closed = output<string | undefined>();
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private readonly destroy = inject(DestroyRef);
  private readonly data = signal<ExplorerTable | null>(null);
  private readonly yieldData = signal<ExplorerTable | null>(null);
  protected readonly yieldNames = computed(() => releaseYields(this.release()));
  protected readonly allocationNote = computed(() =>
    municipalYieldAllocationNote(this.release().manifest),
  );
  /** The six yield tokens with their names: the legend under the yields note. */
  protected readonly yieldLegend = computed(() =>
    this.yieldNames().map((name: YieldName) => ({
      name,
      label: this.i18n.label(this.release().metricsById.get(yieldMetricId(name))!.label),
    })),
  );
  /** The map's total yields view (the single yield when a release has only one); the note links to it. */
  protected readonly yieldLens = computed(() => {
    const lenses = yieldLenses(this.release());
    return lenses.find(({ id }) => id === TOTAL_LENS_ID) ?? lenses[0] ?? null;
  });
  /** Optional: the panel can render outside the atlas shell, where no map scene is provided. */
  private readonly scene = inject(MapScene, { optional: true });
  protected readonly i18n = inject(I18n);
  protected readonly reportingNote = computed(() =>
    adviceLabel('reportingNote', this.i18n.language()),
  );
  protected readonly guideLead = computed(() => {
    const topics = this.briefs().length;
    const observations = this.briefs().reduce((sum, brief) => sum + brief.statements.length, 0);
    const language = this.i18n.language();
    return `${topics} ${adviceLabel(topics === 1 ? 'oneTopic' : 'topics', language)} · ${observations} ${adviceLabel(observations === 1 ? 'oneObservation' : 'observations', language)}`;
  });
  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  private chosen?: string;
  protected readonly scopes = computed<AdvisorScope[]>(() => {
    const units = this.release().units;
    const city = units.find(({ id, iso }) => id === this.cityId() && iso === 'AT');
    return [
      { kind: 'country', name: this.i18n.country('AT') },
      ...units
        .filter(({ iso, level }) => iso === 'AT' && level === 'state')
        .map(({ id, name }) => ({ kind: 'state' as const, id, name }))
        .sort((a, b) => a.name.localeCompare(b.name, this.i18n.language())),
      ...(city ? [{ kind: 'municipality' as const, id: city.id, name: city.name }] : []),
    ];
  });
  protected readonly scope = computed(() => {
    const scopes = this.scopes();
    return (
      scopes.find((item) => item.kind !== 'country' && item.id === this.selected()) ?? scopes[0]
    );
  });
  /** One line naming the area's municipality with the most yield pips (Austria and the Länder). */
  protected readonly yieldLine = computed(() => {
    const table = this.yieldData();
    const scope = this.scope();
    if (!table || scope.kind === 'municipality') return null;
    const rows = municipalities(table, this.release().units);
    const leader = topYieldMunicipality(table, rows, (row) =>
      scope.kind === 'country' ? row.iso === 'AT' : row.states.some(({ id }) => id === scope.id),
    );
    if (!leader) return null;
    return {
      ...leader,
      text: this.i18n
        .text('yieldAdvisor')
        .replace('{name}', leader.name)
        .replace('{total}', this.i18n.number(leader.total)),
    };
  });
  protected readonly briefs = computed(() => {
    const data = this.data();
    const scope = this.scope();
    return data
      ? advisorBrief(
          data,
          this.release().units,
          scope,
          this.i18n.country('AT'),
          this.i18n.language(),
        )
      : [];
  });
  protected readonly medianNote = computed(() =>
    this.briefs().some(({ role }) => role === 'defining')
      ? adviceLabel('medianNote', this.i18n.language())
      : null,
  );

  constructor() {
    afterNextRender(() => this.dialog().nativeElement.showModal());
  }

  /** Closes the council and switches the map to the yields view the note explains. */
  protected showYields(): void {
    const lens = this.yieldLens();
    if (lens) void this.scene?.changeLens(lens);
    this.dialog().nativeElement.close();
  }

  ngOnInit(): void {
    const previous = this.selected();
    if (
      previous !== 'AT' &&
      !this.scopes().some((item) => item.kind !== 'country' && item.id === previous)
    ) {
      const city = this.scopes().find((item) => item.kind === 'municipality');
      this.selected.set(city?.kind === 'municipality' ? city.id : 'AT');
    }
    void this.load();
  }

  protected choosePlace(id: string): void {
    this.chosen = id;
    this.dialog().nativeElement.close();
  }

  protected onClose(): void {
    this.closed.emit(this.chosen);
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.failed.set(false);
    try {
      const table = await municipalityTable(this.release(), ADVISOR_METRICS);
      if (!this.destroy.destroyed) this.data.set(table);
      void this.loadYields();
    } catch {
      this.failed.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  /** The yield totals load with the panel only for releases with yields; the line is optional. */
  private async loadYields(): Promise<void> {
    const ids = this.yieldNames().map(yieldMetricId);
    if (!ids.length || this.yieldData()) return;
    try {
      const table = await municipalityTable(this.release(), ids);
      if (!this.destroy.destroyed) this.yieldData.set(table);
    } catch {
      // The council stays complete without the yield line.
    }
  }
}
