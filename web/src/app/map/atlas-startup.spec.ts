import { ChangeDetectorRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { RELEASE_OPENING } from '../app.config';
import { AtlasLink } from '../core/atlas-link';
import { I18n } from '../core/i18n/i18n';
import { ReleaseError } from '../core/release/release-error';
import { ReleaseState } from '../core/release/release-state';
import type { Release } from '../core/release/release';
import type { WonderFeature } from '../core/release/wonder-features';
import { AtlasStartup } from './atlas-startup';
import { MapScene } from './map-scene';
import { MapViewport } from './map-viewport';

async function openAtlas(
  loadCredits: NonNullable<Release['loadCredits']>,
  loadSupplement: NonNullable<Release['loadSupplement']>,
) {
  const release = {
    manifest: { releaseId: 'fixture', countries: [] },
    tiles: { count: 1, q: [0], r: [0], country: ['AT'] },
    lines: {},
    metricsById: new Map(),
    units: [],
    fogTiles: [false],
    lakes: new Map([[0, [{ name: 'Test Lake', tile: 0, areaKm2: 2 }]]]),
    credits: [],
    loadCredits,
    loadSupplement,
    placeSummary: {
      dominantMunicipality: [null],
      settlementTile: [],
      settlementPopulation: [],
      populationRank: [],
    },
  };
  const renderer = {
    renderedFrames: 0,
    setTiles: vi.fn(),
    setLakeShapes: vi.fn(),
    setLineFiles: vi.fn(),
    setPlaceLabels: vi.fn(),
    setSelection: vi.fn(),
    destroy: vi.fn(),
  };
  const ready = signal(false);
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
  TestBed.configureTestingModule({
    providers: [
      AtlasStartup,
      ReleaseState,
      {
        provide: RELEASE_OPENING,
        useValue: {
          result: Promise.resolve({ release, selection: null }),
          loader: {
            index: async () => [],
            list: async () => [],
            defaultEditionId: async () => 'fixture',
          },
        },
      },
      { provide: ChangeDetectorRef, useValue: { detectChanges: vi.fn() } },
      { provide: I18n, useValue: { language: () => 'en', prefetchOther: vi.fn() } },
      {
        provide: AtlasLink,
        useValue: {
          initial: { releaseId: null },
          preparePreview: vi.fn(),
          restore: (restore: (current: () => boolean) => Promise<void>) => restore(() => true),
        },
      },
      {
        provide: MapViewport,
        useValue: { ready, renderer, initialize: async () => renderer, finish: vi.fn() },
      },
      {
        provide: MapScene,
        useValue: {
          mapTheme: vi.fn(),
          restyle: vi.fn(),
          regularLens: vi.fn(),
          loadLens: vi.fn(),
          hasPlaceLabels: signal(false),
          applyLayerChoices: vi.fn(),
          applyLens: vi.fn(),
          restoreLayerOverlays: vi.fn(),
          lineError: signal(null),
        },
      },
    ],
  });
  const startup = TestBed.inject(AtlasStartup);
  const state = TestBed.inject(ReleaseState);
  const element = document.createElement('div');
  await startup.load({
    canvas: element,
    workspace: element,
    tooltip: element,
    pick: vi.fn(),
    restore: () => ({
      outline: undefined,
      outlineLevel: undefined,
      index: null,
      name: undefined,
    }),
    openLinkedView: vi.fn(),
    reveal: vi.fn(),
  });
  expect(ready()).toBe(true);
  expect(startup.sourcesStatus()).toBe('loading');
  expect(loadCredits).not.toHaveBeenCalled();
  expect(loadSupplement).not.toHaveBeenCalled();

  renderer.renderedFrames = 1;
  frames.shift()!(0);
  frames.shift()!(0);
  await vi.waitFor(() => expect(startup.firstFrame()).toBe(true));
  return { startup, state, renderer, ready };
}

afterEach(() => vi.unstubAllGlobals());

function deferredCredits() {
  let resolve!: (credits: Release['credits']) => void;
  const promise = new Promise<Release['credits']>((onResolve) => (resolve = onResolve));
  return { promise, resolve };
}

it.each([false, true])(
  'indexes wonders and lakes after post-paint supplement (retry: %s)',
  async (retry) => {
    const credits = deferredCredits();
    const loadCredits = vi.fn(() => credits.promise);
    const supplement = {
      fogTiles: [false],
      wonders: [
        {
          id: 'fixture-site',
          kind: 'curated',
          name: { de: 'Testort', en: 'Test site' },
          sites: [{ tile: 0 }],
        } as WonderFeature,
      ],
    };
    const loadSupplement = vi.fn().mockResolvedValue(supplement);
    if (retry) loadSupplement.mockRejectedValueOnce(new ReleaseError('fetch', 'fixture'));
    const { startup, state } = await openAtlas(loadCredits, loadSupplement);
    if (retry) {
      expect(startup.sourcesStatus()).toBe('failed');
      expect(state.placesReady()).toBe(false);
      await startup.retrySources()?.();
    }
    await vi.waitFor(() => expect(state.placesReady()).toBe(true));
    expect(state.places().map(({ id }) => id)).toEqual(['lake:Test Lake', 'site:fixture-site']);
    expect(loadSupplement).toHaveBeenCalledTimes(retry ? 2 : 1);
    expect(loadCredits).toHaveBeenCalledTimes(1);
    expect(startup.creditsStatus()).toBe('loading');
    credits.resolve([]);
    await vi.waitFor(() => expect(startup.sourcesStatus()).toBeNull());
  },
);

it('tears down an invalid post-paint edition even with another deferred read in flight', async () => {
  const credits = deferredCredits();
  const error = new ReleaseError('invalid', 'tiles/wonder-features.json');
  const { startup, state, renderer, ready } = await openAtlas(
    vi.fn(() => credits.promise),
    vi.fn().mockRejectedValue(error),
  );
  expect(state.error()).toBe(error);
  expect(state.release()).toBeNull();
  expect(ready()).toBe(false);
  expect(renderer.destroy).toHaveBeenCalledOnce();
  expect(startup.retrySources()).toBeNull();

  credits.resolve([]);
  await credits.promise;
  expect(state.release()).toBeNull();
  expect(renderer.destroy).toHaveBeenCalledOnce();
});
