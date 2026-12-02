import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Label } from '../core/release/release';
import { validateYieldTrace, type YieldTrace } from '../core/release/yield-trace';
import { earnedPips, explainYield, inputValue, scoreValue } from './yield-explain';
import { YIELDS } from './yields';

const labels: Record<string, Label> = {
  'workplace.total': { de: 'Beschäftigte am Arbeitsort', en: 'Workplace employment' },
  'heritage.monuments': { de: 'Baudenkmale (BDA)', en: 'Listed monuments (BDA)' },
  'slope.share.lt5': { de: 'Anteil flach (< 5°)', en: 'Share flat (< 5°)' },
};
const context = (language: 'de' | 'en', yieldLabel: Label) => ({
  language,
  yieldLabel,
  inputLabel: (id: string) => labels[id],
});

const production: YieldTrace = {
  metric: 'yield.production',
  ruleId: 'rules-0.4.0/yield.production',
  transform: 'IDENTITY',
  thresholds: [100, 500, 2000, 8000, 32000],
  inputs: [
    {
      metric: 'workplace.total',
      method: 'modelled',
      unit: 'persons',
      factFile: 'tiles/workplace.total.json',
      values: [1470.4, 99.6, null, 32000],
    },
  ],
  score: [1470.4, 99.6, null, 32000],
};
/** Percent signs follow a no-break space (`sharePercent`). */
const nb = (text: string) => text.replace(/ %/g, '\u00a0%');
const PRODUCTION: Label = { de: 'Produktion', en: 'Production' };

describe('pip decoding', () => {
  it('earns one pip per inclusive threshold, up to the cap', () => {
    const thresholds = production.thresholds;
    expect(earnedPips(99.99, thresholds)).toBe(0);
    expect(earnedPips(100, thresholds)).toBe(1);
    expect(earnedPips(1999, thresholds)).toBe(2);
    expect(earnedPips(2000, thresholds)).toBe(3);
    expect(earnedPips(32000, thresholds)).toBe(5);
    expect(earnedPips(1e9, thresholds)).toBe(5);
    expect(earnedPips(null, thresholds)).toBeNull();
    expect(earnedPips(0.45, [0.1, 0.25, 0.45, 0.65, 0.85])).toBe(3);
  });
});

describe('yield explanations', () => {
  it('states the crossed threshold, the next pip and the input lineage', () => {
    const de = explainYield('production', production, 0, { value: 2 }, context('de', PRODUCTION));
    expect(de.rule).toBe('≈ 1.470 Beschäftigte am Arbeitsort ≥ 500 → 2 Produktion');
    expect(de.next).toBe('Nächster Punkt ab 2.000');
    expect(de.steps.map(({ earned }) => earned)).toEqual([true, true, false, false, false]);
    expect(de.steps[4].threshold).toBe('32.000');
    expect(de.formula).toBeNull();
    expect(de.inputs).toEqual([
      {
        metric: 'workplace.total',
        label: 'Beschäftigte am Arbeitsort',
        value: '≈ 1.470',
        method: 'modelled',
        factFile: 'tiles/workplace.total.json',
      },
    ]);
    expect(de.ruleId).toBe('rules-0.4.0/yield.production');
    expect(de.mismatch).toBe(false);

    const en = explainYield('production', production, 0, { value: 2 }, context('en', PRODUCTION));
    expect(en.rule).toBe('≈ 1,470 employed people by place of work ≥ 500 → 2 Production');
    expect(en.next).toBe('Next pip at 2,000');
  });

  it('explains zero pips, the cap and a missing score', () => {
    const zero = explainYield('production', production, 1, { value: 0 }, context('en', PRODUCTION));
    expect(zero.rule).toBe('≈ 99.6 employed people by place of work < 100 → 0 Production');
    expect(zero.next).toBe('Next pip at 100');
    const cap = explainYield('production', production, 3, { value: 5 }, context('de', PRODUCTION));
    expect(cap.rule).toBe('≈ 32.000 Beschäftigte am Arbeitsort ≥ 32.000 → 5 Produktion');
    expect(cap.next).toBeNull();
    const missing = explainYield(
      'production',
      production,
      2,
      { value: null, status: 'missing' },
      context('de', PRODUCTION),
    );
    expect(missing.rule).toBeNull();
    expect(missing.score).toBeNull();
    expect(missing.status).toBe('missing');
    expect(missing.inputs[0].value).toBeNull();
  });

  it('keeps a rounded science score visibly below both the first and next pip thresholds', () => {
    const science: YieldTrace = {
      ...production,
      metric: 'yield.science',
      thresholds: [50, 250, 1000],
      score: [49.9, 249.99, 50],
    };
    const de = context('de', { de: 'Wissenschaft', en: 'Science' });
    const zero = explainYield('science', science, 0, { value: 0 }, de);
    expect(zero.rule).toBe('≈ 49,9 Personen ab 15 mit Tertiärabschluss < 50 → 0 Wissenschaft');
    const next = explainYield('science', science, 1, { value: 1 }, de);
    expect(next.rule).toBe('≈ 249,99 Personen ab 15 mit Tertiärabschluss ≥ 50 → 1 Wissenschaft');
    expect(next.next).toBe('Nächster Punkt ab 250');
    expect(explainYield('science', science, 2, { value: 1 }, de).rule).toBe(
      '≈ 50 Personen ab 15 mit Tertiärabschluss ≥ 50 → 1 Wissenschaft',
    );
  });

  it('flags published pips that disagree with the trace', () => {
    expect(
      explainYield('production', production, 0, { value: 4 }, context('en', PRODUCTION)).mismatch,
    ).toBe(true);
  });

  it.each([
    ['en', '94.9 + 3.5 = ≈ 98.4'],
    ['de', '94,9 + 3,5 = ≈ 98,4'],
  ] as const)('shows seasonal tourism inputs that visibly add up in %s', (language, formula) => {
    const tourism: YieldTrace = {
      metric: 'yield.tourism',
      ruleId: 'rules-0.4.1/yield.tourism',
      transform: 'SUM',
      thresholds: [5000, 25000, 100000, 250000, 500000],
      inputs: [
        { metric: 'tourism.summer.nights', method: 'modelled', unit: 'nights', values: [94.9] },
        { metric: 'tourism.winter.nights', method: 'modelled', unit: 'nights', values: [3.5] },
      ],
      score: [98.4],
    };
    const why = explainYield(
      'tourism',
      tourism,
      0,
      { value: 0 },
      context(language, {
        de: 'Tourismus',
        en: 'Tourism',
      }),
    );
    expect(why.formula).toBe(formula);
    expect(why.pips).toBe(0);
    expect(why.mismatch).toBe(false);
  });

  it('shows how several inputs combine', () => {
    const culture: YieldTrace = {
      metric: 'yield.culture',
      ruleId: 'rules-0.4.0/yield.culture',
      transform: 'SUM',
      thresholds: [1, 5, 20, 75, 250],
      inputs: [
        { metric: 'heritage.monuments', method: 'measured', unit: 'monuments', values: [12] },
        {
          metric: 'heritage.unesco.components',
          method: 'measured',
          unit: 'components',
          factFile: 'tiles/unesco-features.json',
          values: [1],
        },
      ],
      score: [13],
    };
    const why = explainYield(
      'culture',
      culture,
      0,
      { value: 2 },
      context('de', { de: 'Kultur', en: 'Culture' }),
    );
    expect(why.formula).toBe('12 + 1 = 13');
    expect(why.rule).toBe('13 Baudenkmale und Welterbe-Bestandteile ≥ 5 → 2 Kultur');
    expect(why.inputs.map(({ label }) => label)).toEqual([
      'Baudenkmale (BDA)',
      'Welterbe-Bestandteile (UNESCO)',
    ]);
    expect(why.inputs[0].factFile).toBeUndefined();

    const food: YieldTrace = {
      metric: 'yield.food',
      ruleId: 'rules-0.4.0/yield.food',
      transform: 'OPEN_GENTLE_SHARE',
      thresholds: [0.1, 0.25, 0.45, 0.65, 0.85],
      inputs: ['slope.share.lt5', 'lowland.share', 'forest.share', 'built.share'].map(
        (metric, index) => ({
          metric,
          method: index === 1 ? 'modelled' : 'measured',
          unit: 'share',
          values: [[0.62, 0.4, 0.2, 0.05][index]],
        }),
      ),
      score: [0.465],
    };
    const de = explainYield(
      'food',
      food,
      0,
      { value: 3 },
      context('de', { de: 'Nahrung', en: 'Food' }),
    );
    expect(de.formula).toBe(nb('max(62 %; 40 %) × max(0; 1 − 20 % − 5 %) = ≈ 46,5 %'));
    expect(de.rule).toBe(nb('≈ 46,5 % offene, flache Fläche ≥ 45 % → 3 Nahrung'));
    const en = explainYield(
      'food',
      food,
      0,
      { value: 3 },
      context('en', { de: 'Nahrung', en: 'Food' }),
    );
    expect(en.formula).toBe('max(62%, 40%) × max(0, 1 − 20% − 5%) = ≈ 46.5%');
  });

  it('formats scores and inputs in their units', () => {
    expect(scoreValue('gold', 31.24, 'de', true)).toBe('≈ 31 Mio. €');
    expect(scoreValue('gold', 5, 'en')).toBe('€5 million');
    expect(scoreValue('gold', 2.46, 'en')).toBe('€2.5 million');
    expect(scoreValue('food', 0.85, 'de')).toBe(nb('85 %'));
    expect(scoreValue('tourism', 250000, 'de')).toBe('250.000');
    expect(inputValue('nights', 0.4, 'modelled', 'en')).toBe('< 1');
    expect(inputValue('MIO EUR', 12.3, 'modelled', 'de')).toBe('≈ 12 Mio. €');
  });
});

const releases = resolve('../data/releases');
const edition = process.env['ATLAS_YIELD_RELEASE'] ?? 'at-2026.10+rules-0.4.0';
const installed = existsSync(resolve(releases, edition, 'yields/food.json'));

describe.runIf(installed)(`published yields (${edition})`, () => {
  const read = (path: string) => JSON.parse(readFileSync(resolve(releases, edition, path), 'utf8'));
  let count: number;
  beforeAll(() => {
    count = read('tiles/index.json').count;
  });

  it.each(YIELDS)('the %s pips match the trace score and thresholds on every tile', (name) => {
    const trace = validateYieldTrace(read(`yields/${name}.json`), `yield.${name}`, count, name);
    const column = read(`tiles/yield.${name}.json`);
    let scored = 0;
    for (let tile = 0; tile < count; tile++) {
      const published: number | null = column.values[tile];
      expect(earnedPips(trace.score[tile], trace.thresholds), `${name} tile ${tile}`).toBe(
        published,
      );
      if (published === null) expect(column.status?.[tile], `${name} status ${tile}`).toBeTruthy();
      else scored++;
    }
    expect(scored).toBeGreaterThan(3000);
  });
});
