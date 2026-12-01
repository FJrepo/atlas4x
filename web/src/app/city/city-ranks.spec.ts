import { DestroyRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { I18n } from '../core/i18n/i18n';
import type { Release } from '../core/release/release';
import { CityProfile } from './city-profile';
import type { MunicipalityColumn } from './municipalities';

it('keeps rank order, ties and the reporting count as metric coverage changes', async () => {
  const units = ['a', 'b', 'c'].map((id) => ({ id, name: id, iso: 'AT', parents: [] }));
  const column = (id: string, values: (number | null)[]): MunicipalityColumn => ({
    id,
    column: id,
    label: { de: id, en: id },
    values,
    level: 'municipality',
    unit: '',
    method: 'measured',
    kind: 'extensive',
    aggregation: 'observation',
    sources: [],
  });
  const columns: MunicipalityColumn[] = [];
  const release = {
    units,
    metricsById: new Map(),
    explorer: {
      catalog: async () => ({ levels: [{ id: 'municipality' }], columns }),
      level: async () => ({ units, columns: [...columns] }),
    },
  } as unknown as Release;
  const profile = new CityProfile(
    signal(release),
    signal('a'),
    TestBed.inject(I18n),
    TestBed.inject(DestroyRef),
  );
  const check = async (ids: string[], counts: number[], common: number | null) => {
    await profile.load();
    expect(profile.nationalRanks().map((row) => row.id)).toEqual(ids);
    expect(profile.nationalRanks().map((row) => row.count)).toEqual(counts);
    expect(profile.sharedRankCount()).toBe(common);
  };
  await check([], [], null);
  columns.push(column('pop.total', [20, 20, 10]));
  await check(['pop.total'], [3], 3);
  columns.push(column('education.tertiary', [0.4, 0.6, null]));
  await check(['pop.total', 'education.tertiary'], [3, 2], null);
  columns.push(column('gdp.total', [200, 200, 120]));
  await check(['pop.total', 'gdp.total', 'gdpPerPerson', 'education.tertiary'], [3, 3, 3, 2], null);
  expect(profile.nationalRanks().map((row) => row.rank)).toEqual([1, 1, 2, 2]);
  columns[1] = column('education.tertiary', [null, 0.6, 0.7]);
  await check(['pop.total', 'gdp.total', 'gdpPerPerson'], [3, 3, 3], 3);
});
