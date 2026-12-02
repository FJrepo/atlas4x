/**
 * Every pip explains itself: the rule in words from the published trace (input metrics, their values,
 * the score and the threshold it crossed), following docs/release-format.md#yields-optional-rules-output.
 */
import { formatBounded, sharePercent, withApproximation, type Language } from '../core/format';
import type { Label, ValueStatus } from '../core/release/release';
import type { YieldTrace } from '../core/release/yield-trace';
import type { YieldName } from './yields';

type ScoreUnit = 'share' | 'count' | 'meur';

/** Score units and their nouns per yield (docs/ruleset.md#ruleset-040-yields). */
export const YIELD_SCORES: Readonly<Record<YieldName, { unit: ScoreUnit; noun: Label }>> = {
  food: { unit: 'share', noun: { de: 'offene, flache Fläche', en: 'open, gentle land' } },
  production: {
    unit: 'count',
    noun: { de: 'Beschäftigte am Arbeitsort', en: 'employed people by place of work' },
  },
  gold: { unit: 'meur', noun: { de: 'zugeordnetes BIP', en: 'allocated GDP' } },
  science: {
    unit: 'count',
    noun: {
      de: 'Personen ab 15 mit Tertiärabschluss',
      en: 'residents aged 15+ with a tertiary qualification',
    },
  },
  culture: {
    unit: 'count',
    noun: {
      de: 'Baudenkmale und Welterbe-Bestandteile',
      en: 'listed monuments and World Heritage components',
    },
  },
  tourism: {
    unit: 'count',
    noun: { de: 'Nächtigungen im Sommer und Winter', en: 'summer and winter overnight stays' },
  },
};

/** Rule inputs without an entry in `metrics.json`. */
export const RULE_INPUT_LABELS: Readonly<Record<string, Label>> = {
  'heritage.unesco.components': {
    de: 'Welterbe-Bestandteile (UNESCO)',
    en: 'World Heritage components (UNESCO)',
  },
  'education.tertiary.estimated': {
    de: 'Personen ab 15 mit Tertiärabschluss',
    en: 'Residents aged 15+ with a tertiary qualification',
  },
};

/** Pips earned by a score: one per inclusive threshold reached (0 below the first, `null` without score). */
export function earnedPips(score: number | null, thresholds: readonly number[]): number | null {
  if (score === null || !Number.isFinite(score)) return null;
  let pips = 0;
  for (const threshold of thresholds) {
    if (score >= threshold) pips++;
    else break;
  }
  return pips;
}

const APPROXIMATE = new Set(['modelled', 'estimated']);

function countText(value: number, language: Language, approximate: boolean): string {
  return formatBounded(value, approximate ? 1 : 0.1, (amount) =>
    (approximate ? Math.round(amount) : amount).toLocaleString(language, {
      maximumFractionDigits: 1,
    }),
  );
}

function euroText(millions: number, language: Language): string {
  const digits = Math.abs(millions) < 10 ? 1 : 0;
  return formatBounded(millions, 10 ** -digits, (amount) =>
    euroAmount(amount.toLocaleString(language, { maximumFractionDigits: digits }), language),
  );
}

function euroAmount(amount: string, language: Language): string {
  return language === 'de' ? `${amount} Mio. €` : `€${amount} million`;
}

type ScorePrecision = number | 'exact';

function scoreDigits(unit: ScoreUnit, value: number, approximate: boolean): number {
  if (unit === 'share') return Math.abs(value * 100 - Math.round(value * 100)) < 1e-9 ? 0 : 1;
  if (unit === 'meur') return Math.abs(value) < 10 ? 1 : 0;
  return approximate ? 0 : 1;
}

function scoreNumber(
  unit: ScoreUnit,
  value: number,
  language: Language,
  precision: ScorePrecision,
  useGrouping = true,
): string {
  const digits =
    precision === 'exact' ? { maximumSignificantDigits: 17 } : { maximumFractionDigits: precision };
  return value.toLocaleString(language, {
    style: unit === 'share' ? 'percent' : 'decimal',
    useGrouping,
    ...digits,
  });
}

/** A score or threshold in the yield's score unit (no noun). */
export function scoreValue(
  name: YieldName,
  value: number,
  language: Language,
  approximate = false,
  precision?: ScorePrecision,
): string {
  const unit = YIELD_SCORES[name].unit;
  const amount = scoreNumber(
    unit,
    value,
    language,
    precision ?? scoreDigits(unit, value, approximate),
  );
  const text =
    unit === 'meur'
      ? euroAmount(amount, language)
      : precision === undefined && approximate && value > 0 && value < 1
        ? '< 1'
        : amount;
  return withApproximation(text, value, approximate);
}

/** Keep the score visibly on the correct side of each threshold, including the next pip. */
function explainScore(
  name: YieldName,
  score: number,
  thresholds: readonly number[],
  language: Language,
  approximate: boolean,
): string {
  const unit = YIELD_SCORES[name].unit;
  const digits = scoreDigits(unit, score, approximate);
  const reading = (value: number, precision: ScorePrecision) =>
    Number(scoreNumber(unit, value, 'en', precision, false).replace('%', ''));
  const exact = reading(score, 'exact');
  const preservesComparison = (precision: number) => {
    const rounded = reading(score, precision);
    return thresholds.every((threshold) => {
      const target = reading(threshold, 'exact');
      return Math.sign(rounded - target) === Math.sign(exact - target);
    });
  };
  const precision = preservesComparison(digits)
    ? digits
    : preservesComparison(digits + 1)
      ? digits + 1
      : 'exact';
  return scoreValue(name, score, language, approximate, precision);
}

/** An input reading in its own unit. */
export function inputValue(
  unit: string,
  value: number,
  method: string,
  language: Language,
): string {
  const approximate = APPROXIMATE.has(method);
  const text =
    unit === 'share'
      ? sharePercent(value, language, 1)
      : unit === 'MIO EUR'
        ? euroText(value, language)
        : countText(value, language, approximate);
  return withApproximation(text, value, approximate);
}

export interface PipStep {
  pip: number;
  threshold: string;
  earned: boolean;
}

export interface YieldInputReading {
  metric: string;
  label: string;
  value: string | null;
  method: string;
  factFile?: string;
}

export interface YieldExplanation {
  name: YieldName;
  pips: number | null;
  status?: ValueStatus;
  /** "≈ 1.470 Beschäftigte am Arbeitsort" */
  score: string | null;
  /** "≈ 1.470 Beschäftigte am Arbeitsort ≥ 1.000 → 2 Produktion" */
  rule: string | null;
  /** The next threshold, or null at the cap or without a score. */
  next: string | null;
  /** How several inputs combine, with their values ("12 + 1 = 13"); null for a single input. */
  formula: string | null;
  steps: PipStep[];
  inputs: YieldInputReading[];
  ruleId: string;
  /** The published pips differ from the trace's score and thresholds (a release defect). */
  mismatch: boolean;
}

export interface ExplainContext {
  language: Language;
  yieldLabel: Label;
  /** Catalogue label of an input metric. */
  inputLabel(metric: string): Label | undefined;
}

/**
 * The explanation of one tile's yield. `published` is the pip column's value and status at the tile;
 * the trace supplies the rule, the inputs and the score.
 */
export function explainYield(
  name: YieldName,
  trace: YieldTrace,
  tile: number,
  published: { value: number | null; status?: ValueStatus },
  context: ExplainContext,
): YieldExplanation {
  const { language } = context;
  const approximate = trace.inputs.some(({ method }) => APPROXIMATE.has(method));
  const score = trace.score[tile] ?? null;
  const decoded = earnedPips(score, trace.thresholds);
  const pips = published.value;
  const yieldLabel = context.yieldLabel[language];
  const threshold = (index: number) =>
    scoreValue(name, trace.thresholds[index], language, false, 'exact');
  const reading =
    score === null ? null : explainScore(name, score, trace.thresholds, language, approximate);
  const formulaReading =
    score !== null && name === 'tourism' && trace.transform === 'SUM'
      ? scoreValue(name, score, language, approximate, 1)
      : reading;
  const scoreText = reading === null ? null : `${reading} ${YIELD_SCORES[name].noun[language]}`;
  let rule: string | null = null;
  if (scoreText !== null && pips !== null) {
    rule =
      pips > 0
        ? `${scoreText} ≥ ${threshold(pips - 1)} → ${pips} ${yieldLabel}`
        : `${scoreText} < ${threshold(0)} → 0 ${yieldLabel}`;
  }
  const next =
    pips !== null && score !== null && pips < trace.thresholds.length
      ? (language === 'de' ? 'Nächster Punkt ab ' : 'Next pip at ') + threshold(pips)
      : null;
  const inputs = trace.inputs.map((input) => {
    const value = input.values[tile] ?? null;
    const label = context.inputLabel(input.metric) ?? RULE_INPUT_LABELS[input.metric];
    return {
      metric: input.metric,
      label: label ? label[language] : input.metric,
      value: value === null ? null : inputValue(input.unit, value, input.method, language),
      method: input.method,
      factFile: input.factFile,
    };
  });
  return {
    name,
    pips,
    status: published.status,
    score: scoreText,
    rule,
    next,
    formula: formulaReading === null ? null : formula(name, trace, tile, language, formulaReading),
    steps: trace.thresholds.map((_, index) => ({
      pip: index + 1,
      threshold: threshold(index),
      earned: pips !== null && index < pips,
    })),
    inputs,
    ruleId: trace.ruleId,
    mismatch: pips !== null && decoded !== null && pips !== decoded,
  };
}

/** The combination of several inputs with their values; IDENTITY needs none. */
function formula(
  name: YieldName,
  trace: YieldTrace,
  tile: number,
  language: Language,
  result: string,
): string | null {
  if (trace.transform === 'IDENTITY') return null;
  const values = trace.inputs.map((input) => input.values[tile]);
  if (values.some((value) => value === null || value === undefined)) return null;
  if (name === 'tourism' && trace.transform === 'SUM') {
    const parts = values.map((value) => scoreNumber('count', value!, language, 1));
    return `${parts.join(' + ')} = ${result}`;
  }
  const read = (index: number) =>
    inputValue(
      trace.inputs[index].unit,
      values[index]!,
      trace.inputs[index].method,
      language,
    ).replace(/^≈ /, '');
  if (trace.transform === 'SUM') {
    return `${trace.inputs.map((_, index) => read(index)).join(' + ')} = ${result}`;
  }
  // OPEN_GENTLE_SHARE: the larger of the first two inputs times the open share max(0, 1 − rest).
  const separator = language === 'de' ? '; ' : ', ';
  const rest = trace.inputs
    .slice(2)
    .map((_, index) => ` − ${read(index + 2)}`)
    .join('');
  return `max(${read(0)}${separator}${read(1)}) × max(0${separator}1${rest}) = ${result}`;
}
