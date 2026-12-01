import type { Message } from '../core/i18n/i18n';
import { numericValue } from '../core/release/explorer-data';
import type { ValueStatus } from '../core/release/release';
import type { MunicipalityColumn } from './municipalities';
import { largestRemainder, standout, type Standout } from './profile';

const FIGURES_PER_ROW = 10;

interface Topic {
  id: string;
  tab: 'people' | 'work';
  title: Message;
  employed?: boolean;
  categories: readonly (readonly [suffix: string, art: string])[];
}

export const CITY_STRUCTURE_TOPICS: readonly Topic[] = [
  {
    id: 'age',
    tab: 'people',
    title: 'cityGenerations',
    categories: [
      ['0to17', 'generation-child'],
      ['18to34', 'generation-young-adult'],
      ['35to64', 'generation-adult'],
      ['65plus', 'generation-senior'],
    ],
  },
  {
    id: 'attainment',
    tab: 'people',
    title: 'cityEducation',
    categories: [
      ['compulsory', 'education-compulsory'],
      ['apprenticeship', 'education-apprenticeship'],
      ['bms', 'education-bms'],
      ['ahsbhs', 'education-matura'],
      ['tertiary', 'education-university'],
    ],
  },
  {
    id: 'birthplace',
    tab: 'people',
    title: 'cityBirthplace',
    categories: [
      ['austria', 'origin-austria'],
      ['euefta', 'origin-eu-efta'],
      ['othereurope', 'origin-other-europe'],
      ['outsideeurope', 'origin-outside-europe'],
      ['unknown', 'occupation-other'],
    ],
  },
  {
    id: 'sector',
    tab: 'work',
    title: 'cityOccupation',
    employed: true,
    categories: [
      ['agriculture', 'occupation-agriculture'],
      ['industry', 'occupation-industry'],
      ['construction', 'occupation-construction'],
      ['trade', 'occupation-trade-transport'],
      ['hospitality', 'occupation-hospitality'],
      ['business', 'occupation-office-finance'],
      ['publicservices', 'occupation-public-services'],
      ['other', 'occupation-other'],
    ],
  },
  {
    id: 'commute',
    tab: 'work',
    title: 'cityCommuting',
    employed: true,
    categories: [
      ['within', 'commute-same-municipality'],
      ['district', 'commute-neighbouring-municipality'],
      ['state', 'commute-same-state'],
      ['otherstate', 'commute-other-state'],
      ['abroad', 'commute-abroad'],
    ],
  },
];

export interface StructureCategory {
  art: string;
  column: MunicipalityColumn;
  share: number;
  austria: number | null;
  flag: Standout;
  figures: number;
  paletteIndex: number;
}

export type StructureRow =
  | { topic: Topic; status: ValueStatus | 'unspecified' }
  | { topic: Topic; status: null; categories: StructureCategory[]; peoplePerFigure: number };

export function structureRow(
  topic: Topic,
  columns: ReadonlyMap<string, MunicipalityColumn>,
  row: number,
): StructureRow | null {
  const inputs = topic.categories.map(([suffix, art]) => {
    const base = `${topic.id}.${suffix}`;
    return { art, count: columns.get(base + '.count'), share: columns.get(base + '.share') };
  });
  if (!inputs.some(({ count, share }) => count || share)) return null;

  const parts = inputs.flatMap(({ art, count, share }, paletteIndex) => {
    if (!count || !share) return [];
    const people = numericValue(count, row);
    const value = numericValue(share, row);
    if (people === null || people < 0 || value === null || value < 0 || value > 1) return [];
    const austria = share.comparisonByCountry?.['AT'] ?? null;
    return [
      {
        art,
        column: share,
        share: value,
        austria,
        flag: standout(value, austria),
        people,
        paletteIndex,
      },
    ];
  });
  const total = parts.reduce((sum, part) => sum + part.people, 0);
  if (parts.length !== inputs.length || total === 0) {
    const statuses = inputs.flatMap(({ count, share }) => [
      count?.status?.[row],
      share?.status?.[row],
    ]);
    const status = (['suppressed', 'missing', 'not_reported', 'outside'] as const).find((status) =>
      statuses.includes(status),
    );
    return { topic, status: status ?? 'unspecified' };
  }
  const allocation = largestRemainder(
    parts.map(({ people }) => people),
    FIGURES_PER_ROW,
  );
  return {
    topic,
    status: null,
    peoplePerFigure: total / FIGURES_PER_ROW,
    categories: parts.map(({ people: _, ...part }, index) => ({
      ...part,
      figures: allocation[index],
    })),
  };
}

export function strongestStructureStandout(rows: readonly StructureRow[]) {
  let best: { category: StructureCategory; topic: Topic; ratio: number; score: number } | null =
    null;
  for (const row of rows) {
    if (row.status !== null) continue;
    for (const category of row.categories) {
      if (
        !category.flag ||
        category.share <= 0 ||
        !category.austria ||
        category.column.id === 'birthplace.unknown.share'
      )
        continue;
      const ratio = category.share / category.austria;
      const score = Math.abs(Math.log(ratio));
      if (!best || score > best.score) best = { category, topic: row.topic, ratio, score };
    }
  }
  return best;
}
