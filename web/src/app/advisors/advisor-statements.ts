import { NgTemplateOutlet } from '@angular/common';
import {
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { I18n } from '../core/i18n/i18n';
import type { Credit, Label } from '../core/release/release';
import {
  adviceChip,
  adviceLabel,
  adviceParts,
  adviceScope,
  adviceText,
  speakerOf,
  type Advice,
  type AdviceChip,
  type AdviceLabel,
  type AdvicePart,
  type AdvisorBrief,
  type AdvisorId,
  type AdvisorRole,
} from './advice';
import { AdvisorPersonas, portraitUrl, type AdvisorPersona } from './advisor-personas';
import { VoicePacks, VoicePlayer, voiceKey, voicePackBase } from './voice';

const PROVIDERS: ReadonlyMap<string, Label> = new Map([
  ['eurostat-gdp-nuts3', { en: 'Eurostat', de: 'Eurostat' }],
  ['statat-population-2026', { en: 'Statistics Austria', de: 'Statistik Austria' }],
  ['statat-aest-municipal', { en: 'Statistics Austria', de: 'Statistik Austria' }],
  ['at-national-parks', { en: 'Environment Agency Austria', de: 'Umweltbundesamt' }],
  ['bda-monuments-2026', { en: 'Federal Monuments Authority', de: 'Bundesdenkmalamt' }],
  ['statat-tourism-municipal', { en: 'Statistics Austria', de: 'Statistik Austria' }],
  ['copernicus-dem-glo30', { en: 'Copernicus DEM', de: 'Copernicus DEM' }],
  ['geosphere-spartacus-normals', { en: 'GeoSphere Austria', de: 'GeoSphere Austria' }],
  ['ghsl', { en: 'GHSL', de: 'GHSL' }],
]);

const SOURCE_NAMES: ReadonlyMap<string, Label> = new Map([
  ...PROVIDERS,
  ['bev-boundaries', { en: 'BEV boundaries', de: 'BEV-Grenzen' }],
  ['osm', { en: 'OpenStreetMap', de: 'OpenStreetMap' }],
  ['statat-municipality-register-2026', { en: 'Municipal register', de: 'Gemeindeverzeichnis' }],
  ['statat-population-2026', { en: 'Population figures', de: 'Bevölkerungszahlen' }],
]);

// Show allocation and population inputs before the shared reconciliation sources.
const METHOD_PRIORITY = new Map([
  ['ghsl', 0],
  ['statat-population-2026', 1],
]);

/** Advisor comparisons use Austrian municipalities. The column's lineage can include fog-country geometry. */
export function advisorSources(
  sources: readonly string[],
  credits: readonly Credit[],
): { primary?: Credit; method: Credit[]; further: Credit[] } {
  const lineage = [...new Set(sources)]
    .filter((id) => id !== 'swissboundaries3d' && id !== 'gisco-countries')
    .map((id) => credits.find(({ source }) => source === id))
    .filter((credit): credit is Credit => credit !== undefined);
  const primary =
    [...PROVIDERS.keys()]
      .map((id) => lineage.find(({ source }) => source === id))
      .find((credit) => credit !== undefined) ?? lineage[0];
  const method = lineage
    .filter((credit) => credit !== primary)
    .sort((a, b) => (METHOD_PRIORITY.get(a.source) ?? 2) - (METHOD_PRIORITY.get(b.source) ?? 2));
  return { primary, method: method.slice(0, 2), further: method.slice(2) };
}

/**
 * Splits the cards into two columns for wide layouts, keeping the advisor order (the first column reads first, and on
 * narrow layouts the columns simply stack). The split balances estimated card heights: a card is at least as tall as
 * its portrait and grows with its statements. Fixed at render time, so opening a disclosure never moves a card to the
 * other column (a CSS multi-column flow would rebalance).
 */
export function councilColumns<T extends { statements: readonly unknown[] }>(
  briefs: readonly T[],
): [T[], T[]] {
  const height = (brief: T) => Math.max(1.75, 0.6 + brief.statements.length) + 0.15;
  const total = briefs.reduce((sum, brief) => sum + height(brief), 0);
  let best = 0;
  let bestDifference = Infinity;
  let first = 0;
  for (let split = 0; split <= briefs.length; split++) {
    // The first column may be the taller one by up to one card, never the shorter one by more.
    const difference = Math.abs(total - 2 * first) + (2 * first < total ? 0.01 : 0);
    if (difference < bestDifference) {
      best = split;
      bestDifference = difference;
    }
    if (split < briefs.length) first += height(briefs[split]);
  }
  return [briefs.slice(0, best), briefs.slice(best)];
}

/** Element ids stay unique when City View and the Advisors dialog are open at once. */
let instances = 0;

interface Clip {
  key: string;
  url: string;
}

/**
 * The advisor council: per advisor a large portrait, name and title, and each statement as a speech bubble with the
 * key figure emphasised, a rank chip, an optional "▶ Read aloud · AI voice" control and a collapsed
 * "Details & sources" disclosure.
 */
@Component({
  selector: 'app-advisor-statements',
  imports: [NgTemplateOutlet],
  templateUrl: './advisor-statements.html',
  styleUrls: ['./advisor-statements.scss', './advisor-register.scss'],
})
export class AdvisorStatements {
  readonly briefs = input.required<readonly AdvisorBrief[]>();
  readonly credits = input.required<readonly Credit[]>();
  readonly showScope = input(true);
  readonly register = input(false);
  readonly localScope = input(false);
  readonly featuredVoice = input(false);
  readonly placeChosen = output<string>();
  /** Release whose voice pack may read the statements aloud; null keeps the cards silent (City View). */
  readonly voiceRelease = input<string | null>(null);
  protected readonly i18n = inject(I18n);
  protected readonly player = inject(VoicePlayer);
  private readonly personas = inject(AdvisorPersonas);
  private readonly packs = inject(VoicePacks);
  /** Clips that match the exact spoken text, by statement (role + metric). */
  protected readonly clips = signal<ReadonlyMap<string, Clip>>(new Map());
  /** Statements whose "Details & sources" disclosure is open. */
  protected readonly opened = signal<ReadonlySet<string>>(new Set());
  protected readonly uid = 'council-' + ++instances;
  protected readonly columns = computed(() =>
    this.register() ? [this.briefs()] : councilColumns(this.briefs()),
  );

  constructor() {
    void this.personas.load();
    let generation = 0;
    effect(() => {
      const briefs = this.briefs();
      const language = this.i18n.language();
      const release = this.voiceRelease();
      // A new area or language ends the clip that belonged to the previous text.
      untracked(() => this.player.stop(this.uid));
      this.clips.set(new Map());
      this.opened.set(new Set());
      const run = ++generation;
      if (!release) return;
      void this.match(briefs, language, release)
        .then((clips) => {
          if (run === generation) this.clips.set(clips);
        })
        .catch(() => {
          // Voice is optional. The written statements stay available if matching clips fails.
        });
    });
    inject(DestroyRef).onDestroy(() => {
      generation++;
      this.player.stop(this.uid);
    });
  }

  private async match(
    briefs: readonly AdvisorBrief[],
    language: ReturnType<I18n['language']>,
    release: string,
  ): Promise<Map<string, Clip>> {
    const index = await this.packs.index(release);
    const clips = new Map<string, Clip>();
    if (!index.size) return clips;
    for (const brief of briefs) {
      for (const advice of brief.statements) {
        const key = await voiceKey(
          language,
          speakerOf(brief.role, advice.id),
          adviceText(advice, language),
        );
        if (key === null) return clips;
        const file = index.get(key);
        if (file)
          clips.set(this.id(brief.role, advice), { key, url: voicePackBase(release) + file });
      }
    }
    return clips;
  }

  protected id(role: AdvisorRole, advice: Advice): string {
    return role + '-' + advice.id.replaceAll('.', '-');
  }

  /** The full sentence the voice pack speaks (the bubble shows it without the rank clause the chip carries). */
  protected statement(advice: Advice): string {
    return adviceText(advice, this.i18n.language());
  }

  protected parts(advice: Advice): AdvicePart[] {
    return adviceParts(advice, this.i18n.language());
  }

  protected chipOf(advice: Advice): AdviceChip {
    return adviceChip(advice, this.i18n.language());
  }

  /** The comparison area, once above the cards (rank sentences of a municipality do not name it). */
  protected scope(): string | null {
    const ranked = this.briefs()
      .flatMap(({ statements }) => statements)
      .find((advice) => !('reference' in advice));
    return ranked ? adviceScope(ranked.region, this.i18n.language()) : null;
  }

  protected label(key: AdviceLabel): string {
    return adviceLabel(key, this.i18n.language());
  }

  protected toggle(key: string): void {
    this.opened.update((open) => {
      const next = new Set(open);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }

  /** The advisor who speaks a card (a defining fact is spoken by the advisor of its metric). */
  protected speaker(brief: AdvisorBrief): AdvisorId | undefined {
    return brief.statements[0] ? speakerOf(brief.role, brief.statements[0].id) : undefined;
  }

  protected persona(brief: AdvisorBrief): AdvisorPersona | undefined {
    const speaker = this.speaker(brief);
    return speaker ? this.personas.personas().get(speaker) : undefined;
  }

  protected readonly portraitUrl = portraitUrl;

  protected topicToggled(open: boolean, brief: AdvisorBrief): void {
    if (open) return;
    for (const advice of brief.statements) {
      const clip = this.clips().get(this.id(brief.role, advice));
      if (clip && this.player.isPlaying(this.uid, clip.key)) this.player.stop(this.uid);
    }
  }

  protected playLabel(persona: AdvisorPersona | undefined, playing: boolean): string {
    if (playing) return this.i18n.text('advisorStop');
    return this.i18n.text('advisorPlay').replace('{name}', persona?.name ?? '');
  }

  protected sources(advice: Advice) {
    return advisorSources(advice.sources, this.credits());
  }

  protected sourceName(credit: Credit, primary = false): string {
    const label = (primary ? PROVIDERS : SOURCE_NAMES).get(credit.source);
    return label ? this.i18n.label(label) : credit.name;
  }

  protected heading(kind: AdvisorRole): string {
    return this.i18n.text(`advisor_${kind}`);
  }
}
