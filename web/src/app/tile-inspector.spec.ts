import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { expect, it, vi } from 'vitest';
import { I18n } from './core/i18n/i18n';
import { municipalityOnMap } from './core/release/inspected-place';
import type { Metric, MetricData } from './core/release/release';
import { ReleaseState } from './core/release/release-state';
import { MapScene } from './map/map-scene';
import { LIGHT_THEME } from './map/map-theme';
import { TileInspector } from './tile-inspector';
import { WonderPicture } from './wonders/wonder-picture';
import { wonderIndexPictureFrame } from './wonders/wonder-index-picture';
import type { WonderFeature } from './core/release/wonder-features';

it('opens the municipality named in the inspector, including a place chosen in Cities', () => {
  TestBed.configureTestingModule({
    providers: [
      {
        provide: MapScene,
        useValue: {
          activeLens: () => null,
          activeValues: () => null,
          strategyAvailable: () => false,
          mapTheme: () => LIGHT_THEME,
        },
      },
      {
        provide: ReleaseState,
        useValue: {
          release: () => ({
            explorer: {},
            metrics: [],
            metricsById: new Map(),
            units: [
              { id: 'AT:traun', name: 'Traun', status: 'town' },
              { id: 'AT:wien', iso: 'AT', name: 'Wien', status: 'statutory-city' },
            ],
          }),
          tile: () => ({ key: '604_647', municipality: 'Leonding', municipalityId: 'AT:leonding' }),
          tileAdmin: (_index: number, id?: string) => ({
            status: id === 'AT:traun' ? 'town' : 'market',
          }),
        },
      },
    ],
  });
  TestBed.inject(I18n).setLanguage('de');
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  try {
    const fixture = TestBed.createComponent(TileInspector);
    const open = vi.fn();
    fixture.componentInstance.profile.subscribe(open);
    fixture.componentRef.setInput('index', 0);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('.tile-admin')?.textContent?.replace(/\s+/gu, ' ').trim()).toBe(
      'Marktgemeinde',
    );
    const action = root.querySelector<HTMLButtonElement>('.tile-profile')!;
    expect(action.textContent?.trim()).toBe('Gemeindeprofil');
    expect(action.getAttribute('aria-label')).toBe('Gemeindeprofil Leonding');
    action.click();
    expect(open).toHaveBeenLastCalledWith('AT:leonding');

    fixture.componentRef.setInput(
      'place',
      municipalityOnMap({
        id: 'AT:traun',
        name: 'Traun',
        labelTile: 0,
        tiles: [0, 1],
        parents: [],
      }),
    );
    fixture.detectChanges();
    expect(root.querySelector('h2')?.textContent).toBe('Traun');
    expect(root.querySelector('.tile-id')?.textContent?.trim()).toBe('Kartenfeld 604_647');
    expect(root.querySelector('.tile-admin')?.textContent?.replace(/\s+/gu, ' ').trim()).toBe(
      'Stadtgemeinde',
    );
    expect(root.querySelector('.tile-admin-status')?.textContent?.trim()).toBe('Stadtgemeinde');
    expect(root.querySelector('.tile-majority')?.textContent?.trim()).toBe(
      'Größter Gemeindeanteil im Kartenfeld: Leonding',
    );
    expect(action.textContent?.trim()).toBe('Stadtprofil');
    expect(action.getAttribute('aria-label')).toBe('Stadtprofil Traun');
    action.click();
    expect(open).toHaveBeenLastCalledWith('AT:traun');
    TestBed.inject(I18n).setLanguage('en');
    fixture.detectChanges();
    expect(root.querySelector('.tile-id')?.textContent?.trim()).toBe('Map tile 604_647');
    expect(root.querySelector('.tile-admin')?.textContent?.replace(/\s+/gu, ' ').trim()).toBe(
      'Town',
    );
    expect(action.textContent?.trim()).toBe('City profile');
    expect(action.getAttribute('aria-label')).toBe('Traun city profile');

    fixture.componentRef.setInput(
      'place',
      municipalityOnMap({
        id: 'AT:wien',
        name: 'Wien',
        labelTile: 0,
        tiles: [0, 1],
        parents: [],
      }),
    );
    fixture.detectChanges();
    expect(root.querySelector('h2')?.textContent).toBe('Vienna');
    expect(action.textContent?.trim()).toBe('City profile');
    expect(action.getAttribute('aria-label')).toBe('Vienna city profile');
    action.click();
    expect(open).toHaveBeenLastCalledWith('AT:wien');

    TestBed.inject(I18n).setLanguage('de');
    fixture.detectChanges();
    expect(root.querySelector('h2')?.textContent).toBe('Wien');
    expect(action.textContent?.trim()).toBe('Stadtprofil');
    expect(action.getAttribute('aria-label')).toBe('Stadtprofil Wien');
  } finally {
    vi.unstubAllGlobals();
  }
});

it('keeps the zero note under its label and gives zero and positive shares the same unit', async () => {
  const metrics = Object.entries({
    'glacier.share': { en: 'Glacier share', de: 'Gletscheranteil' },
    'forest.share': { en: 'Forest share', de: 'Waldanteil' },
  }).map<Metric>(([id, label]) => ({
    id,
    label,
    unit: 'share',
    kind: 'intensive',
    comparability: 'EU',
    method: 'measured',
    methodText: { en: 'Measured', de: 'Gemessen' },
    referencePeriod: '',
    sources: [],
    scale: { type: 'linear' },
  }));
  const data: Record<string, MetricData> = {
    'glacier.share': { metric: 'glacier.share', values: [0, null], status: { 1: 'missing' } },
    'forest.share': { metric: 'forest.share', values: [0.0078, 0.01] },
  };
  TestBed.configureTestingModule({
    providers: [
      {
        provide: MapScene,
        useValue: {
          activeLens: () => null,
          activeValues: () => null,
          strategyAvailable: () => false,
          mapTheme: () => LIGHT_THEME,
        },
      },
      {
        provide: ReleaseState,
        useValue: {
          release: () => ({
            metrics,
            metricsById: new Map(metrics.map((metric) => [metric.id, metric])),
            metric: async (id: string) => data[id],
          }),
          tile: () => ({ key: '633_647' }),
          tileAdmin: () => ({}),
        },
      },
    ],
  });
  const i18n = TestBed.inject(I18n);
  i18n.setLanguage('en');
  const fixture = TestBed.createComponent(TileInspector);
  fixture.componentRef.setInput('index', 0);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const terrain = root.querySelector<HTMLDetailsElement>('.metric-group')!;
  terrain.open = true;
  terrain.dispatchEvent(new Event('toggle'));
  await fixture.whenStable();
  fixture.detectChanges();

  const [glacier, forest] = terrain.querySelectorAll('.inspector-metric-row');
  expect(glacier.querySelector('dt > .metric-zero-reason')?.textContent).toBe('none in this tile');
  expect(glacier.querySelector('.metric-value')?.textContent?.trim()).toBe('0 %');
  expect(forest.querySelector('.metric-zero-reason')).toBeNull();
  expect(forest.querySelector('.metric-value')?.textContent?.trim()).toBe('0.78 %');

  i18n.setLanguage('de');
  fixture.detectChanges();
  expect(glacier.querySelector('dt > .metric-zero-reason')?.textContent).toBe(
    'kein Anteil im Kartenfeld',
  );
  expect(forest.querySelector('.metric-value')?.textContent?.trim()).toBe('0,78 %');

  fixture.componentRef.setInput('index', 1);
  fixture.detectChanges();
  expect(glacier.querySelector('.metric-zero-reason')).toBeNull();
  expect(glacier.querySelector('.metric-unit')).toBeNull();
  expect(glacier.querySelector('.metric-status')?.textContent?.trim()).toContain('—');
  expect(forest.querySelector('.metric-value')?.textContent?.trim()).toBe('1 %');
});

it('distinguishes allocated population from the GHSL grid and keeps missing values separate', async () => {
  const label = { en: 'Population', de: 'Bevölkerung' };
  const data = {
    'pop.total': { metric: 'pop.total', values: [8, null], status: { 1: 'outside' } },
    'ghsl.pop': { metric: 'ghsl.pop', values: [14, 182] },
  } satisfies Record<string, MetricData>;
  const metrics = Object.keys(data).map<Metric>((id) => ({
    id,
    label,
    unit: 'persons',
    kind: 'extensive',
    comparability: 'EU',
    method: 'modelled',
    methodText: label,
    referencePeriod: '',
    sources: [],
    scale: { type: 'quantile' },
  }));
  TestBed.configureTestingModule({
    providers: [
      {
        provide: MapScene,
        useValue: {
          activeLens: () => ({ metric: 'pop.total', label }),
          activeMetric: () => metrics[0],
          activeValues: () => data['pop.total'],
          legendUnit: () => 'Personen',
          strategyAvailable: () => false,
          mapTheme: () => LIGHT_THEME,
        },
      },
      {
        provide: ReleaseState,
        useValue: {
          release: () => ({
            metrics,
            metricsById: new Map(metrics.map((metric) => [metric.id, metric])),
            metric: async (id: keyof typeof data) => data[id],
          }),
          tile: (index: number) => ({
            key: '586_634',
            country: index ? 'DE' : 'AT',
            fog: index === 1,
          }),
          tileAdmin: () => ({}),
        },
      },
    ],
  });
  TestBed.inject(I18n).setLanguage('de');
  const fixture = TestBed.createComponent(TileInspector);
  fixture.componentRef.setInput('index', 0);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const headline = root.querySelector('.active-lens-value')!;
  expect(headline.textContent?.replace(/\s+/gu, ' ').trim()).toBe(
    '≈ 8 Personen in diesem Kartenfeld',
  );
  expect(root.querySelector('.population-comparison')).toBeNull();
  headline.closest('.active-lens-reading')!.querySelector('button')!.click();
  await fixture.whenStable();
  fixture.detectChanges();
  expect(
    root
      .querySelector('.population-comparison > summary')
      ?.textContent?.replace(/\s+/gu, ' ')
      .trim(),
  ).toBe('Vergleich: GHSL-Modell · ≈ 14 Personen');

  fixture.componentRef.setInput('index', 1);
  fixture.detectChanges();
  expect(root.querySelector('h2')?.textContent).toBe('Deutschland · Nachbargebiet');
  expect(headline.querySelector('.active-lens-measure')?.textContent?.trim()).toBe('—');
  expect(headline.textContent).toContain('Außerhalb der Abdeckung');
});

it('matches the Wonders picture to the named sight and restores the tile badge on deselection', () => {
  const wonders: WonderFeature[] = ['curated-grazer-uhrturm', 'unesco-931ter'].map((id, i) => {
    const name = { en: id, de: id };
    return {
      id,
      kind: i ? 'unesco' : 'curated',
      name,
      sources: [],
      sites: [{ id: i ? '931ter-002' : id, name, tile: 0, x: 0, y: 0, municipalities: [] }],
    };
  });
  TestBed.configureTestingModule({
    providers: [
      {
        provide: MapScene,
        useValue: {
          activeLens: () => null,
          activeValues: () => null,
          strategyAvailable: () => false,
          mapTheme: () => LIGHT_THEME,
        },
      },
      {
        provide: ReleaseState,
        useValue: {
          release: () => ({ wonders, units: [], metrics: [], metricsById: new Map(), credits: [] }),
          tile: () => ({ key: '635_649', unesco: [wonders[1].sites[0]] }),
          tileAdmin: () => ({}),
        },
      },
    ],
  });
  const fixture = TestBed.createComponent(TileInspector);
  fixture.componentRef.setInput('index', 0);
  for (const wonder of wonders) {
    fixture.componentRef.setInput('place', {
      level: 'site',
      id: `site:${wonder.id}`,
      name: wonder.name.de,
      tile: 0,
      regionTiles: [0],
    });
    fixture.detectChanges();
    const art: WonderPicture = fixture.debugElement.query(
      By.directive(WonderPicture),
    ).componentInstance;
    expect(art.picture()).toEqual(wonderIndexPictureFrame(wonder, '64', wonder.sites[0]));
    expect(fixture.nativeElement.querySelector('.tile-key').textContent).toBe('635_649');
  }
  const heritage = wonders[1];
  const site = heritage.sites[0];
  fixture.componentRef.setInput('place', {
    level: 'site',
    id: `site:unesco-marker:${site.id}`,
    name: site.name.de,
    tile: 0,
    regionTiles: [0],
  });
  fixture.detectChanges();
  const heritagePicture: WonderPicture = fixture.debugElement.query(
    By.directive(WonderPicture),
  ).componentInstance;
  expect(heritagePicture.picture()).toEqual(wonderIndexPictureFrame(heritage, '64', site));
  fixture.componentRef.setInput('place', undefined);
  fixture.detectChanges();
  expect(fixture.debugElement.query(By.directive(WonderPicture))).toBeNull();
  expect(fixture.nativeElement.querySelector('app-tile-badge')).toBeTruthy();
});
