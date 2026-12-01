import { describe, expect, it } from 'vitest';
import { center } from '../core/grid/grid';
import { horizonHeadline } from './riesenrad-copy';
import { computeViewshed, type ViewshedInput } from './riesenrad-viewshed';

function row(mean: ViewshedInput['mean'], max?: ViewshedInput['max']): ViewshedInput {
  return {
    observer: center(0, 0),
    observerTile: 0,
    q: mean.map((_, q) => q),
    r: mean.map(() => 0),
    mean,
    max,
  };
}

describe('the Riesenrad viewshed', () => {
  it('ends near 29 km on level terrain at cabin height with standard refraction', () => {
    // An off-centre cabin gives samples 29, 34, … km east of the observer.
    const input = { ...row(Array(12).fill(200)), observer: [1_000, 0] as const };
    const view = computeViewshed(input)!;
    expect(view.farthest).toMatchObject({ tile: 6, distance: 29_000 });
    expect(view.tiles).toContain(6);
    expect(view.tiles).not.toContain(7);
  });

  it('lights a mountain and leaves the lower ground behind it in shadow', () => {
    const view = computeViewshed(row([200, 200, 600, 200, 200]))!;
    expect(view.tiles).toEqual([0, 1, 2]);
  });

  it('uses a published peak to block the land behind its hex', () => {
    const mean = [200, 200, 200, 200, 200];
    expect(computeViewshed(row(mean))?.tiles).toEqual([0, 1, 2, 3, 4]);
    expect(computeViewshed(row(mean, [200, 200, 600, 200, 200]))?.tiles).toEqual([0, 1, 2]);
  });

  it('takes the headline distance and destination from the same farthest lit hex', () => {
    const input = row([200, 200, 200, 200], [200, 200, 800, 200]);
    const village = { de: 'Dorf', en: 'Village' };
    input.terrain = ['plains', 'valley', 'mountains', 'hills'];
    input.municipalitiesByTile = [undefined, village, { de: 'Bergdorf', en: 'Bergdorf' }];
    input.municipalityCentres = [
      { name: village, point: [6_000, 0] },
      { name: { de: 'Bergdorf', en: 'Bergdorf' }, point: center(3, 0) },
    ];
    const view = computeViewshed(input)!;
    expect(view.tiles).toEqual([0, 1, 2]);
    expect(view.farthest).toMatchObject({ tile: 2, distance: 10_000 });
    expect(view.highPoints).toEqual([view.farthest]);
    expect(view.places).toEqual([{ name: village, point: [6_000, 0], distance: 6_000 }]);
    expect(horizonHeadline(view.farthest, 'de', '10')).toBe(
      'Von der obersten Gondel siehst du bis zu 10 km weit — bis ins Bergland bei Bergdorf.',
    );
  });

  it('uses a curated name from the horizon tile or its immediate neighbours', () => {
    const input = row([200, 200, 600, 200, 200]);
    const adjacent = { de: 'Kamm', en: 'Ridge' };
    const summit = { de: 'Gipfel', en: 'Summit' };
    input.landmarks = [
      { name: { de: 'Fern', en: 'Far' }, point: center(4, 0) },
      { name: adjacent, point: center(3, 0) },
    ];
    expect(computeViewshed(input)?.farthest.landmark).toEqual(adjacent);
    input.landmarks = [...input.landmarks, { name: summit, point: center(2, 0) }];
    const view = computeViewshed(input)!;
    expect(view.farthest.landmark).toEqual(summit);
    expect(horizonHeadline(view.farthest, 'de', '10')).toContain('bis in die Gegend um Gipfel.');
  });

  it('keeps the tile distance even when a visible centre is farther than the tile centre', () => {
    const input = row([200, 600]);
    const village = { de: 'Dorf', en: 'Village' };
    input.municipalityCentres = [{ name: village, point: [6_000, 0] }];
    const view = computeViewshed(input)!;
    expect(view.farthest).toMatchObject({ tile: 1, distance: 5_000 });
    expect(view.places).toEqual([{ name: village, point: [6_000, 0], distance: 6_000 }]);
  });

  it('tests municipality centres on the mean surface and stops at coverage gaps', () => {
    const input = row([200, 200, 200, 200], [200, 400, 200, 200]);
    input.municipalityCentres = [
      { name: { de: 'Village', en: 'Village' }, point: center(1, 0) },
      { name: { de: 'Shadow', en: 'Shadow' }, point: center(2, 0) },
      { name: { de: 'Beyond', en: 'Beyond' }, point: center(4, 0) },
    ];
    const view = computeViewshed(input)!;
    expect(view.places.map(({ name }) => name.en)).toEqual(['Village']);
    expect(view.municipalities).toBe(1);
    expect(
      computeViewshed({ ...input, max: undefined })?.places.map(({ name }) => name.en),
    ).toContain('Shadow');
    expect(computeViewshed(row([200, null, 500]))?.tiles).toEqual([0]);
    expect(computeViewshed(row([null, 200]))).toBeNull();
  });

  it('carries the model height and locates a high point by the nearest municipality when unnamed', () => {
    const peak = center(1, 0);
    const near = { de: 'Nahdorf', en: 'Near village' };
    const far = { de: 'Ferndorf', en: 'Far village' };
    const view = computeViewshed({
      ...row([200, 950, 200, 900]),
      municipalityCentres: [
        { name: far, point: [12_000, 0] },
        { name: near, point: peak },
      ],
    })!;
    expect(view.highPoints[0]).toMatchObject({ tile: 1, height: 950, municipality: near });
  });

  it('limits the distance-ranked lists while counting every visible municipality centre', () => {
    const input = row([200, 300, 500, 800, 1_200, 1_700, 2_300]);
    input.municipalityCentres = input.mean.map((_, tile) => ({
      name: { de: String(tile), en: String(tile) },
      point: center(tile, 0),
    }));
    const view = computeViewshed(input)!;
    expect(view.highPoints.map(({ tile }) => tile)).toEqual([6, 5, 4]);
    expect(view.places.map(({ name }) => name.en)).toEqual(['6', '5', '4', '3', '2']);
    expect(view.municipalities).toBe(7);
  });
});
