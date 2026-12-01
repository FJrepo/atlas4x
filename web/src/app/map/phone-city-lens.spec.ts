import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import type { Lens } from '../core/release/release';
import { REACH_LENS } from '../strategy/strategy-lenses';
import { MapScene } from './map-scene';
import { PhoneCityLens } from './phone-city-lens';

@Component({
  imports: [PhoneCityLens],
  template: '<select appPhoneCityLens></select>',
})
class LensHost {}

describe('the City View phone lens control', () => {
  it('shows the active lens and sends changes through the normal lens selection', () => {
    const terrain: Lens = {
      id: 'terrain',
      palette: 'categorical',
      metric: 'terrain.class',
      label: { de: 'Gelände', en: 'Terrain' },
    };
    const population: Lens = {
      id: 'population',
      palette: 'sequential',
      metric: 'pop.total',
      label: { de: 'Bevölkerung', en: 'Population' },
    };
    const activeLens = signal<Lens | null>(terrain);
    const pendingLens = signal<Lens | null>(null);
    const changeLens = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        {
          provide: MapScene,
          useValue: {
            activeLens,
            pendingLens,
            lensGroups: () => [{ id: 'terrainLandCover', lenses: [terrain, population] }],
            changeLens,
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(LensHost);
    const field = fixture.nativeElement.querySelector('select') as HTMLSelectElement;
    fixture.detectChanges();
    expect(field.value).toBe('terrain');
    field.value = 'population';
    field.dispatchEvent(new Event('change'));
    expect(changeLens).toHaveBeenCalledWith(population);

    pendingLens.set(population);
    fixture.detectChanges();
    expect(field.value).toBe('population');
    pendingLens.set(null);
    activeLens.set(REACH_LENS);
    fixture.detectChanges();
    expect(field.value).toBe('reachability');
  });
});
