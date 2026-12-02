import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AtlasToolbar } from '../atlas-toolbar';
import { AtlasLink } from '../core/atlas-link';
import { I18n } from '../core/i18n/i18n';
import { ReleaseState } from '../core/release/release-state';
import type { ReliefSource } from '../core/release/release';
import { StrategyClient } from '../strategy/strategy-client';
import { MapScene } from './map-scene';
import { MapViewport } from './map-viewport';

@Component({
  imports: [AtlasToolbar],
  template:
    '<ng-template #zoom></ng-template><footer appAtlasToolbar [zoomControls]="zoom"></footer>',
})
class ReliefToolbarHost {}

it('relabels and reorders state borders when the language changes', async () => {
  const language = signal<'de' | 'en'>('de');
  const units = ['Oberösterreich', 'Tirol', 'Wien'].map((name, index) => ({
    id: `state-${index}`,
    name,
    iso: 'AT',
    level: 'state',
  }));
  const ids = units.map(({ id }) => id);
  const renderer = {
    stateColors: ids.map((id, index) => ({ id, color: `color-${index}` })),
    setStates: vi.fn(),
    setStateBordersVisible: vi.fn(),
    stateBordersVisible: true,
  };
  TestBed.configureTestingModule({
    providers: [
      MapScene,
      { provide: I18n, useValue: { language } },
      { provide: AtlasLink, useValue: {} },
      { provide: StrategyClient, useValue: {} },
      { provide: MapViewport, useValue: { renderer, ready: () => false, view: () => undefined } },
      {
        provide: ReleaseState,
        useValue: {
          release: () => ({
            units,
            tiles: { count: 3 },
            fogTiles: [false, false, false],
            manifest: { countries: [{ iso: 'AT', role: 'full' }] },
            loadFragments: async () => ({ tile: [0, 1, 2], unit: ids, areaShare: [1, 1, 1] }),
          }),
        },
      },
    ],
  });
  const scene = TestBed.inject(MapScene);
  await scene.toggleStateBorders(true);
  expect(renderer.setStates).toHaveBeenCalledExactlyOnceWith(ids);
  expect(scene.stateLegend()).toEqual([
    { name: 'Oberösterreich', color: 'color-0' },
    { name: 'Tirol', color: 'color-1' },
    { name: 'Wien', color: 'color-2' },
  ]);
  language.set('en');
  expect(scene.stateLegend()).toEqual([
    { name: 'Tyrol', color: 'color-1' },
    { name: 'Upper Austria', color: 'color-0' },
    { name: 'Vienna', color: 'color-2' },
  ]);
});

it('keeps the Relief switch available after a failed load and retries when re-enabled', async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'],
  });
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const relief: ReliefSource = { index: vi.fn(), has: vi.fn(), size: vi.fn(), read: vi.fn() };
  const release = {
    relief,
    lenses: [],
    manifest: {},
    metricsById: new Map(),
    lines: { available: new Set() },
  };
  const renderer = {
    renderedFrames: 1,
    setRelief: vi.fn().mockRejectedValueOnce(new Error('HTTP 503')).mockResolvedValue(true),
    setReliefVisible: vi.fn(),
    setTransportVisible: vi.fn(),
    setReliefLight: vi.fn(),
    setTheme: vi.fn(),
    setStrategyClosure: vi.fn(),
    setUnescoMarkers: vi.fn(),
    setLandmarks: vi.fn(),
    setNationalParks: vi.fn(),
  };
  TestBed.configureTestingModule({
    providers: [
      MapScene,
      {
        provide: ReleaseState,
        useValue: {
          release: () => release,
          hasStates: () => false,
          creditsBySource: () => new Map(),
        },
      },
      {
        provide: MapViewport,
        useValue: {
          ready: () => true,
          view: () => undefined,
          desktopDock: () => false,
          phoneControls: () => false,
          compactWorkspace: () => false,
          mapScale: () => null,
          renderer,
        },
      },
      { provide: AtlasLink, useValue: { sync: vi.fn() } },
      { provide: StrategyClient, useValue: { closure: () => null } },
    ],
  });
  try {
    const fixture = TestBed.createComponent(ReliefToolbarHost);
    const scene = TestBed.inject(MapScene);
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(600);
    fixture.detectChanges();
    expect(renderer.setRelief).toHaveBeenCalledExactlyOnceWith(relief);
    expect(scene.reliefShown()).toBe(false);

    const root: HTMLElement = fixture.nativeElement;
    const reliefToggle = () => root.querySelector<HTMLInputElement>('#mobile-layers input');
    expect(reliefToggle()?.checked).toBe(true);
    reliefToggle()!.click();
    fixture.detectChanges();
    expect(reliefToggle()?.checked).toBe(false);
    expect(renderer.setReliefVisible).toHaveBeenLastCalledWith(false);
    expect(renderer.setRelief).toHaveBeenCalledTimes(1);

    reliefToggle()!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(renderer.setRelief).toHaveBeenCalledTimes(2);
    expect(renderer.setReliefVisible).toHaveBeenLastCalledWith(true);
    expect(scene.reliefShown()).toBe(true);
    expect(scene.reliefLightingAvailable()).toBe(true);
  } finally {
    TestBed.resetTestingModule();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});
