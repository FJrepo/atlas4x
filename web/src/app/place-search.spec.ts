import { TestBed } from '@angular/core/testing';
import { expect, it } from 'vitest';
import { I18n, type Language } from './core/i18n/i18n';
import type { Place } from './core/release/places';
import { PlaceSearch } from './place-search';

const vienna = {
  name: 'Wien',
  englishName: 'Vienna',
  iso: 'AT',
  tile: 0,
  point: [0, 0],
  population: 0,
} as const;
const places: Place[] = [
  { ...vienna, id: 'at-state', level: 'state' },
  { ...vienna, id: 'at-district', level: 'district' },
  { ...vienna, id: 'at-municipality', level: 'municipality', state: 'Wien' },
  { ...vienna, id: 'ch-canton', name: 'Aargau', englishName: undefined, level: 'state', iso: 'CH' },
];

function setup(language: Language, query: string) {
  TestBed.inject(I18n).setLanguage(language);
  const fixture = TestBed.createComponent(PlaceSearch);
  fixture.componentRef.setInput('places', places);
  fixture.componentRef.setInput('enabled', true);
  fixture.componentRef.setInput('ready', true);
  fixture.detectChanges();

  const root: HTMLElement = fixture.nativeElement;
  const field = root.querySelector('input')!;
  field.value = query;
  field.dispatchEvent(new Event('input'));
  fixture.detectChanges();
  return { fixture, root };
}

it.each([
  ['de', ['Bundesland', 'Bezirk', 'Gemeinde']],
  ['en', ['State', 'District', 'Municipality']],
] as const)('labels same-name places by administrative level in %s', (language, levels) => {
  const { fixture, root } = setup(language, 'Vienna');
  const results = Array.from(root.querySelectorAll<HTMLElement>('[role="option"]'));
  expect(
    results.map((result) => result.querySelector('.result-title')?.getAttribute('title')),
  ).toEqual(levels.map((level) => 'Wien (Vienna) · ' + level));
  expect(
    results.map((result) => result.querySelector('.result-level')?.textContent?.trim()),
  ).toEqual(levels.map((level) => '· ' + level));
  const choices: Place[] = [];
  fixture.componentInstance.chosen.subscribe((place) => choices.push(place));
  results[1].click();
  expect(choices).toEqual([places[1]]);
});

it('uses canton for Swiss states', () => {
  const { root } = setup('en', 'Aargau');
  expect(root.querySelector('.result-title')?.getAttribute('title')).toBe('Aargau · Canton');
});
