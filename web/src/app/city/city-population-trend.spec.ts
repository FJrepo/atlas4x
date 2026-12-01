import { describe, expect, it } from 'vitest';
import { explorerData, type PopulationTrend } from '../core/release/explorer-data';
import { populationTrendRow } from './city-population-trend';

const path = 'explorer/municipality/population-trend.json';
const data: PopulationTrend = {
  years: [2020, 2021, 2026],
  values: [[100, 110, 90], null],
  status: { '1': 'not_reported' },
  sources: ['statat-population-trend'],
};

describe('municipal population series', () => {
  it('preserves year spacing and exposes the exact change and observations', () => {
    expect(populationTrendRow(data, 0)).toEqual({
      status: null,
      startYear: 2020,
      endYear: 2026,
      points: '2.00,17.00 21.33,4.00 118.00,30.00',
      change: -10,
      relative: -0.1,
      observations: [
        { year: 2020, value: 100 },
        { year: 2021, value: 110 },
        { year: 2026, value: 90 },
      ],
    });
    expect(populationTrendRow(data, 1)).toEqual({ status: 'not_reported' });
    expect(populationTrendRow({ ...data, values: [[0, 0, 0]] }, 0)).toMatchObject({
      points: '2.00,17.00 21.33,17.00 118.00,17.00',
      change: 0,
      relative: null,
    });
  });

  it('discovers and caches the sidecar and rejects a series with misaligned rows', async () => {
    const catalog = {
      levels: [{ id: 'municipality', label: { en: 'Municipalities', de: 'Gemeinden' }, count: 2 }],
      columns: [],
    };
    let requests = 0;
    const reader = explorerData(
      () => true,
      0,
      async <T>(file: string) => {
        if (file === path) {
          requests++;
          return data as T;
        }
        return catalog as T;
      },
    );
    expect(requests).toBe(0);
    expect(await reader.populationTrend?.()).toBe(data);
    expect(await reader.populationTrend?.()).toBe(data);
    expect(requests).toBe(1);

    const invalid = { ...data, values: [[100, 110, 90]] };
    const malformed = explorerData(
      () => true,
      0,
      async <T>(file: string) => (file === path ? invalid : catalog) as T,
    );
    await expect(malformed.populationTrend?.()).rejects.toThrow(path);
    expect(
      explorerData(
        (file) => file !== path,
        0,
        async <T>() => catalog as T,
      ).populationTrend,
    ).toBeUndefined();
  });
});
