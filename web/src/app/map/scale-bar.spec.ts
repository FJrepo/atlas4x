import { expect, it } from 'vitest';
import { scaleBar } from './scale-bar';

it('represents an exact metric distance close to 100 px and updates with zoom', () => {
  expect(scaleBar(10, 'en')).toEqual({ width: 100, label: '50 km' });
  expect(scaleBar(13, 'en')).toEqual({ width: 130, label: '50 km' });
  expect(scaleBar(20, 'en')).toEqual({ width: 100, label: '25 km' });
  expect(scaleBar(50, 'de')).toEqual({ width: 100, label: '10 km' });
  expect(scaleBar(800, 'de')).toEqual({ width: 80, label: '500 m' });
  expect(scaleBar(200, 'de').label).toBe('2,5 km');
  expect(scaleBar(200, 'en').label).toBe('2.5 km');
});

it('keeps the bar between about 70 and 142 px at every zoom', () => {
  // Round 3 found 20 km at 45 px and 50 km at 107 px at almost the same zoom.
  for (let zoom = 0.5; zoom < 4000; zoom *= 1.07) {
    const { width } = scaleBar(zoom, 'en');
    expect(width).toBeGreaterThanOrEqual(70);
    expect(width).toBeLessThanOrEqual(142);
  }
  expect(scaleBar(7.69, 'en').label).toBe('50 km');
  expect(scaleBar(11, 'en').label).toBe('50 km');
});

it('groups the distance according to the map language', () => {
  expect(scaleBar(0.1, 'en').label).toBe('5,000 km');
  expect(scaleBar(0.1, 'de').label).toBe('5.000 km');
});

it('chooses a shorter exact distance for the phone footer', () => {
  expect(scaleBar(70, 'de')).toEqual({ width: 140, label: '10 km' });
  expect(scaleBar(70, 'de', true)).toEqual({ width: 70, label: '5 km' });
  for (let zoom = 0.5; zoom < 4000; zoom *= 1.07) {
    const { width } = scaleBar(zoom, 'en', true);
    expect(width).toBeGreaterThanOrEqual(70);
    expect(width).toBeLessThanOrEqual(105);
  }
});
