import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { expect, it } from 'vitest';
import { I18n } from '../core/i18n/i18n';
import { ReleaseState } from '../core/release/release-state';
import { MapHost } from './map-host';
import { MapScene } from './map-scene';
import { MapViewport } from './map-viewport';
import type { PlaceLabelTarget } from './place-labels';

it('names the hovered banner and keeps its field reading separately identified', () => {
  const place = signal<Partial<PlaceLabelTarget> | undefined>({
    name: 'Hallein',
    readings: ['Einwohnerzahl: 20.000', 'Tertiärabschluss: 31 %'],
  });
  const label = { de: 'Bevölkerung', en: 'Population' };
  TestBed.configureTestingModule({
    providers: [
      {
        provide: MapViewport,
        useValue: {
          hoverIndex: () => 0,
          hoverPlace: place,
          placeBadges: () => ['Hallein · Einwohnerzahl: 20.000 · Tertiärabschluss: 31 %'],
          hoverLandmark: () => null,
          riesenradTarget: () => null,
        },
      },
      {
        provide: MapScene,
        useValue: {
          activeLens: () => ({ label }),
          activeMetric: () => ({ unit: 'persons', kind: 'extensive', method: 'measured' }),
          activeValues: () => ({ values: [165] }),
          legendUnit: () => 'Personen',
        },
      },
      {
        provide: ReleaseState,
        useValue: {
          release: () => ({
            tiles: { q: [595], r: [632] },
            metricsById: new Map(),
            fogTiles: [false],
          }),
          terrain: () => undefined,
          tile: () => ({ municipality: 'Adnet' }),
        },
      },
    ],
  });
  TestBed.inject(I18n).setLanguage('de');
  const fixture = TestBed.createComponent(MapHost);
  fixture.detectChanges();
  const hover = fixture.nativeElement.querySelector('.map-tooltip') as HTMLElement;
  const lines = () =>
    [...hover.querySelectorAll('p')].map((p) => p.textContent?.replace(/\s+/g, ' ').trim());
  expect(lines()).toEqual([
    'Hallein',
    'Einwohnerzahl: 20.000',
    'Tertiärabschluss: 31 %',
    'Adnet · Kartenfeld 595_632',
    'Bevölkerung · 165 Personen',
  ]);
  expect(fixture.nativeElement.querySelector('[role="img"]').getAttribute('aria-label')).toBe(
    'Hallein · Einwohnerzahl: 20.000 · Tertiärabschluss: 31 %',
  );
  place.set(undefined);
  fixture.detectChanges();
  expect(lines()[0]).toBe('Adnet · Kartenfeld 595_632');
  expect(hover.querySelector('.tooltip-tile')?.textContent?.trim()).toBe('Kartenfeld 595_632');
});
