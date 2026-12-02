import { expect, it } from 'vitest';
import { DEFAULT_ANALYSIS } from '../explorer/explorer-analysis';
import { readDeepLink, writeDeepLink, type DeepLink } from './deep-link';

const base = 'https://atlas.test/?other=kept';

function roundTrip(link: DeepLink, href = base): string {
  const window = {
    location: { href },
    history: {
      state: null,
      replaceState: (_: unknown, _title: string, url: URL) => (href = url.href),
    },
  };
  writeDeepLink(window as unknown as Window, link);
  return href;
}

it('treats an empty city as absent and keeps a separate place selection', () => {
  const href = base + '&city=&cityTab=economy&place=AT%3Agem%3A2026%3A60101';
  const link = readDeepLink(href);
  expect(link).toMatchObject({ city: null, cityTab: 'overview', place: 'AT:gem:2026:60101' });
  expect(new URL(roundTrip(link, href)).searchParams.has('city')).toBe(false);
});

it('reads a typed plus in a release ID and serializes it as an encoded plus', () => {
  const href = base + '&release=at-2026.16+rules-0.4.1.r3';
  const link = readDeepLink(href);
  expect(link.releaseId).toBe('at-2026.16+rules-0.4.1.r3');
  expect(new URL(roundTrip(link, href)).search).toContain('release=at-2026.16%2Brules-0.4.1.r3');
});

it('round-trips Explorer filters, sorting, plot axes, scales and a raw data-space brush', () => {
  const link: DeepLink = {
    ...readDeepLink(base),
    releaseId: 'at-2026.7+rules-0.3.0.r3',
    lens: 'terrain',
    view: { x: 4260000.5, y: 2647890, zoom: 8.3456 },
    explorer: 'municipality',
    unit: 'AT:gem:2026:60101',
    city: 'AT:gem:2026:60101',
    layers: {
      borders: true,
      corridors: true,
      transport: false,
      wonders: false,
      relief: false,
      light: 'evening',
      unesco: true,
      lakes: true,
    },
    analysis: {
      query: 'Mödling & Groß',
      columnSet: 'education',
      parent: 'AT:state:2026:3',
      sortKey: 'education.tertiary',
      descending: true,
      scatter: {
        axisX: 'unemployment.aest',
        axisY: 'gdp.total',
        logX: true,
        logY: false,
        colourBy: 'terrain.dominant',
        sizeByPopulation: false,
        brush: [
          [0.10999999999999999, 0.00273],
          [-10, 52.75],
        ],
      },
    },
  };
  const href = roundTrip(link);
  expect(new URL(href).searchParams.get('other')).toBe('kept');
  expect(readDeepLink(href)).toEqual(link);
  const cleared = roundTrip({ ...link, explorer: null, unit: null }, href);
  expect(readDeepLink(cleared).analysis).toEqual(DEFAULT_ANALYSIS);
  expect(new URL(cleared).searchParams.has('brush')).toBe(false);
  expect(new URL(cleared).searchParams.has('colour')).toBe(false);
  expect(new URL(cleared).searchParams.has('size')).toBe(false);
});

it('handles legacy links, invalid brush ranges and scatter settings on other levels', () => {
  expect(readDeepLink(base + '&explorer=district&unit=AT%3A1&region=AT%3A2')).toMatchObject({
    explorer: 'district',
    unit: 'AT:1',
    region: 'AT:2',
    analysis: DEFAULT_ANALYSIS,
  });
  for (const brush of ['0,1,2,3', '1,Infinity,2,3', '1,2,,3', '1,2,3']) {
    const link = readDeepLink(base + '&explorer=municipality&scatter=1&logX=1&brush=' + brush);
    expect(link.analysis.scatter).toMatchObject({
      logX: true,
      brush: null,
      colourBy: 'state',
      sizeByPopulation: true,
    });
  }
  expect(readDeepLink(base + '&explorer=district&scatter=1&filter=Graz').analysis).toMatchObject({
    scatter: null,
    query: 'Graz',
  });
});

it('keeps absent or invalid settings on their legacy defaults', () => {
  const link = readDeepLink(base + '&explorer=municipality&columns=unknown&relief=unset&light=bad');
  expect(link.analysis.columnSet).toBe('overview');
  expect(Object.values(link.layers)).toEqual([null, null, null, null, null, null, null, null]);
});

it('pushes distinct visits and replaces continuous updates', () => {
  let href = base;
  const history: string[] = [href];
  const window = {
    location: {
      get href() {
        return href;
      },
    },
    history: {
      replaceState: (_: unknown, _title: string, url: URL) =>
        (history[history.length - 1] = href = url.href),
      pushState: (_: unknown, _title: string, url: URL) => history.push((href = url.href)),
    },
  } as unknown as Window;
  const map = readDeepLink(base);
  const graz = { ...map, city: 'AT:gem:2026:60101' };
  writeDeepLink(window, graz, 'push');
  writeDeepLink(window, graz, 'push');
  writeDeepLink(window, { ...graz, view: { x: 10, y: 20, zoom: 30 } });
  expect(history).toHaveLength(2);
  expect(readDeepLink(history[0])).toEqual(map);
  expect(readDeepLink(history[1])).toMatchObject({
    city: graz.city,
    view: { x: 10, y: 20, zoom: 30 },
  });
});

it('round-trips the City View tab and discards tabs without a profile', () => {
  const city = 'AT:gem:2026:60101';
  const href = roundTrip({ ...readDeepLink(base), city, cityTab: 'work' });
  expect(readDeepLink(href)).toMatchObject({ city, cityTab: 'work' });
  expect(readDeepLink(base + '&cityTab=work').cityTab).toBe('overview');
  expect(readDeepLink(base + '&city=' + city + '&cityTab=invalid').cityTab).toBe('overview');
  expect(
    new URL(roundTrip({ ...readDeepLink(href), city: null }, href)).searchParams.has('cityTab'),
  ).toBe(false);
});

it('round-trips a mapped lake or municipality through the chosen place ID', () => {
  const link = { ...readDeepLink(base), place: 'lake:Bodensee', tile: '541_628' };
  expect(readDeepLink(roundTrip(link))).toEqual(link);
});

it('round-trips the viewshed only with the canonical Riesenrad place', () => {
  const href = base + '&place=site%3Acurated-wiener-riesenrad&riesenrad=1';
  const link = readDeepLink(href);
  expect(link.riesenrad).toBe(true);
  expect(readDeepLink(roundTrip(link)).riesenrad).toBe(true);
  expect(readDeepLink(href + '&city=AT%3Agem%3A2026%3A90001').riesenrad).toBe(false);
  expect(readDeepLink(base + '&riesenrad=1').riesenrad).toBe(false);
  expect(
    new URL(roundTrip({ ...link, place: 'site:elsewhere' }, href)).searchParams.has('riesenrad'),
  ).toBe(false);
});
