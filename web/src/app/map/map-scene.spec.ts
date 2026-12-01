import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AtlasToolbar } from '../atlas-toolbar';
import { AtlasLink } from '../core/atlas-link';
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
