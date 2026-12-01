import { archivedEditions, releaseChoiceLabels } from './release-choices';

it('only disambiguates titles that collide in the selected language', () => {
  const first = 'at-2026.11+rules-0.4.0';
  const revision = first + '.r2';
  const choices = [
    { id: first, title: { de: 'Österreich', en: 'Austria' } },
    { id: revision, title: { de: 'Österreich, korrigiert', en: 'Austria' } },
    { id: 'fixture', title: 'Fixture' },
  ];
  expect(releaseChoiceLabels(choices, 'en').map(({ label }) => label)).toEqual([
    `Austria · ${first}`,
    `Austria · ${revision}`,
    'Fixture',
  ]);
  expect(releaseChoiceLabels(choices, 'de').map(({ label }) => label)).toEqual([
    'Österreich',
    'Österreich, korrigiert',
    'Fixture',
  ]);
});

it('lists published alternatives without the current, default, or test editions', () => {
  const ids = [
    'at-2026.12+rules-0.4.0',
    'at-2026.12+rules-0.3.0',
    'at-2026.11+facts',
    'fixture-at-2026.5+facts',
    'fixture-2026.5+rules-0.4.1-public',
    'mock-0.1',
    'test-2026.4+facts',
    'stress-0.1',
  ];
  const choices = ids.map((id) => ({ id, title: id }));
  expect(archivedEditions(choices, ids[1], ids[0]).map(({ id }) => id)).toEqual([ids[2]]);
});
