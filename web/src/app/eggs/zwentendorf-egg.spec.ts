import { TestBed } from '@angular/core/testing';
import { I18n } from '../core/i18n/i18n';
import { MapViewport } from '../map/map-viewport';
import { ZwentendorfEgg } from './zwentendorf-egg';

const tile = 6669;
const pulse = vi.fn();
const audioContext = vi.fn();
function setup(lang: 'de' | 'en', reducedMotion: boolean) {
  vi.useFakeTimers({ toFake: ['performance', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  vi.stubGlobal('matchMedia', () => ({ matches: reducedMotion }));
  vi.stubGlobal('AudioContext', audioContext);
  TestBed.configureTestingModule({
    providers: [{ provide: MapViewport, useValue: { renderer: { setSelectionPulse: pulse } } }],
  });
  TestBed.inject(I18n).setLanguage(lang);
  const fixture = TestBed.createComponent(ZwentendorfEgg);
  fixture.componentRef.setInput('tile', tile);
  fixture.detectChanges();
  const view: HTMLElement = fixture.nativeElement;
  const start = () => {
    view.querySelector('button')!.click();
    fixture.detectChanges();
  };
  return { fixture, view, start };
}

afterEach(() => {
  sessionStorage.removeItem('atlas4x.sound-muted');
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it.each([
  [
    'de',
    [
      'Volksabstimmung vom 5. November 1978: 50,47 % Nein (1.606.777 zu 1.576.709 Stimmen).',
      'Strom seit 1978: 0 kWh (gemessen).',
      'Status: schlafendes Weltwunder – Führungen möglich.',
    ],
  ],
  [
    'en',
    [
      'Referendum of 5 November 1978: 50.47% No (1,606,777 to 1,576,709 votes).',
      'Electricity generated since 1978: 0 kWh (measured).',
      'Status: dormant wonder — guided tours available.',
    ],
  ],
] as const)('announces the exact %s result immediately with reduced motion', (lang, copy) => {
  const { start, view } = setup(lang, true);
  const live = view.querySelector('[aria-live="polite"]')!;
  expect(live.textContent).toBe('');

  start();

  expect(
    [...live.querySelectorAll('.slip > p')].slice(1).map((p) => p.textContent?.trim()),
  ).toEqual(copy);
  expect(live.querySelector('.unfold')).toBeNull();
  expect(live.querySelector('details')?.open).toBe(false);
  expect(view.querySelector('.power')).toBeNull();
  vi.advanceTimersByTime(3100);
  expect(pulse).not.toHaveBeenCalled();
  expect(audioContext).not.toHaveBeenCalled();
});

it('ramps to 692 MW, clears the selected hex at the trip, and respects the page mute', () => {
  sessionStorage.setItem('atlas4x.sound-muted', '1');
  const { fixture, start, view } = setup('en', false);
  start();
  expect(view.querySelector('.power')?.textContent).toBe('0 MW');
  expect(view.querySelector('.slip')).toBeNull();

  vi.advanceTimersByTime(1400);
  fixture.detectChanges();
  expect(view.querySelector('.power')?.textContent).toMatch(/34\d MW/);
  expect(pulse).toHaveBeenLastCalledWith(tile, expect.any(Number));

  vi.advanceTimersByTime(1450);
  fixture.detectChanges();
  expect(view.querySelector('.power')?.textContent).toBe('692 MW');

  vi.advanceTimersByTime(170);
  fixture.detectChanges();
  expect(pulse).toHaveBeenLastCalledWith(tile, 0);
  expect(view.querySelector('.power')).toBeNull();
  expect(view.querySelector('.slip')?.classList.contains('unfold')).toBe(true);
  expect(audioContext).not.toHaveBeenCalled();
});
