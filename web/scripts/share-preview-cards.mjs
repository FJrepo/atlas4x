import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { center, GRID_ID, RADIUS, vertices } from '../src/app/core/grid/grid.ts';
import { RIESENRAD_ID } from '../src/app/eggs/riesenrad-id.ts';
import { computeViewshed } from '../src/app/eggs/riesenrad-viewshed.ts';
import { mapClassBreaks, sequentialClass } from '../src/app/map/palette.ts';
import { readRegular } from './assemble-site.mjs';
import { cardSize, escapeHtml } from './share-previews.mjs';

const logo = readFileSync(new URL('../../docs/brand/lockup-dark.svg', import.meta.url));
const creditNames = {
  'bev-boundaries': '© BEV',
  'eurostat-geostat-2021': 'Eurostat',
  ghsl: '© European Union / JRC (GHSL)',
  'natural-earth-countries': 'Natural Earth',
  osm: '© OpenStreetMap contributors',
  swissboundaries3d: '© swisstopo',
  wikidata: 'Wikidata contributors',
};

function required(value, message) {
  if (!value) throw new Error(message);
  return value;
}

function editionData(stage, id) {
  const directory = join(stage, 'releases', id);
  const manifest = JSON.parse(readRegular(directory, 'manifest.json'));
  required(
    manifest.releaseId === id && manifest.audience === 'public' && manifest.grid.id === GRID_ID,
    'Share previews require the assembled public edition on the Atlas4X grid.',
  );
  const read = (path) => {
    required(Object.hasOwn(manifest.files, path), `Missing inventoried share input ${id}/${path}`);
    return JSON.parse(readRegular(directory, path));
  };
  const city = required(
    read('admin/units.json').find(
      ({ iso, level, code }) => iso === 'AT' && level === 'municipality' && code === '90001',
    ),
    'Vienna is absent from the edition.',
  );
  const units = read('explorer/municipality/units.json');
  const cityRow = units.id.indexOf(city.id);
  const cityPop = read('explorer/municipality/pop.total.json').values[cityRow];
  required(
    Number.isSafeInteger(cityPop) && cityPop >= 0,
    'Vienna has no municipal population observation.',
  );
  const cityMetric = required(
    read('explorer/catalog.json').columns.find(
      ({ id, level }) => id === 'pop.total' && level === 'municipality',
    ),
    'The edition has no municipal population descriptor.',
  );
  const lens = required(
    read('lenses.json').find(({ id }) => id === 'population'),
    'No Population lens.',
  );
  const metrics = read('metrics.json');
  const popMetric = required(
    metrics.find(({ id }) => id === lens.metric),
    'No tile population metric.',
  );
  const period = required(
    popMetric.referencePeriodByArea?.find(({ scope, iso }) => scope === 'full' && iso === 'AT')
      ?.date,
    'The edition has no Austria population reference date.',
  );
  const date = new Date(period);
  required(Number.isFinite(date.getTime()), 'Invalid population reference date.');
  const configuredBreaks = popMetric.scale.breaks;
  required(
    lens.palette === 'sequential' &&
      !lens.perCapitaOf &&
      popMetric.unit === 'persons' &&
      configuredBreaks?.length >= 2,
    'Share cards require a classified population total.',
  );
  const breaks = mapClassBreaks(lens.metric, configuredBreaks);
  const population = read(`tiles/${lens.metric}.json`).values;
  const colors = breaks.map((_, index) => sequentialClass(index, breaks.length, lens.metric));
  const tiles = read('tiles/index.json');
  const shares = read('tiles/country-shares.json');
  const austrianTiles = shares.tile.filter(
    (_, row) => shares.iso[row] === 'AT' && shares.share[row] >= 0.25,
  );
  const national = austrianTiles.map((tile) => ({
    tile,
    color: Number.isFinite(population[tile])
      ? colors[
          Math.max(
            0,
            breaks.findLastIndex((lower) => population[tile] >= lower),
          )
        ]
      : '#516071',
  }));
  const municipalTiles = new Set(units.tiles[cityRow]);
  const local = national
    .filter(
      ({ tile }) =>
        Math.hypot(
          ...center(tiles.q[tile], tiles.r[tile]).map((coord, axis) => coord - city.centroid[axis]),
        ) < 41_000,
    )
    .map(({ tile }) => ({ tile, color: municipalTiles.has(tile) ? '#448a80' : '#253952' }));
  const rivers = read('lines/rivers.json')
    .features.filter(({ name }) => ['Donau', 'Neue Donau', 'Donaukanal'].includes(name))
    .map(({ coords }) => coords);
  const wheel = required(
    read('tiles/wonder-features.json').find(({ id }) => id === RIESENRAD_ID),
    'No Wiener Riesenrad landmark.',
  );
  const site = required(wheel.sites[0], 'No published site for the Wiener Riesenrad.');
  const observer = [site.x, site.y];
  const view = required(
    computeViewshed({
      observer,
      observerTile: site.tile,
      q: tiles.q,
      r: tiles.r,
      mean: read('tiles/elev.mean.json').values,
      max: Object.hasOwn(manifest.files, 'tiles/elev.max.json')
        ? read('tiles/elev.max.json').values
        : undefined,
    }),
    'No Wiener Riesenrad viewshed.',
  );
  const visible = new Set(view.tiles);
  // Show the full calculated horizon with subdued terrain around it.
  const horizon = [...new Set([...austrianTiles, ...visible])].map((tile) => ({
    tile,
    color: visible.has(tile) ? '#86dcc8' : '#253952',
  }));
  const allCredits = new Map(read('credits.json').map((credit) => [credit.source, credit]));
  const credits = (ids) => {
    const sources = [...new Set(ids)].map((source) =>
      required(allCredits.get(source), `Missing share attribution for ${source}`),
    );
    return {
      credits: sources,
      creditLine: sources
        .map(({ source, name, attribution }) =>
          source.startsWith('statat-population-')
            ? 'Statistik Austria (CC BY 4.0)'
            : (creditNames[source] ?? (source === 'copernicus-dem-glo30' ? attribution : name)),
        )
        .join(' · '),
    };
  };
  return {
    city,
    cityPop,
    title: manifest.title,
    edition: /-(\d{4})\.(\d+)(?:\.r\d+)?$/.exec(manifest.facts)?.slice(1),
    date,
    breaks,
    colors,
    wheel,
    distance: Math.round(view.farthest.distance / 1000),
    cityCredits: credits([
      ...cityMetric.sources,
      'bev-boundaries',
      'natural-earth-countries',
      'osm',
    ]),
    populationCredits: credits(popMetric.sources),
    wheelCredits: credits([
      ...wheel.sources,
      ...metrics
        .filter(({ id }) => id === 'elev.mean' || id === 'elev.max')
        .flatMap(({ sources }) => sources),
      'natural-earth-countries',
    ]),
    maps: {
      city: hexMap(tiles, local, city.centroid, { rivers }),
      population: hexMap(tiles, national, city.centroid, { pinColor: '#f7f8f2' }),
      wheel: hexMap(tiles, horizon, observer, { extent: view.tiles }),
    },
  };
}

function hexMap({ q, r }, cells, pin, { rivers = [], extent, pinColor = '#f6cf55' } = {}) {
  const centres = (extent ?? cells.map(({ tile }) => tile)).map((tile) => center(q[tile], r[tile]));
  const xs = centres.map(([x]) => x);
  const ys = centres.map(([, y]) => y);
  const west = Math.min(...xs) - 2 * RADIUS;
  const east = Math.max(...xs) + 2 * RADIUS;
  const south = Math.min(...ys) - 2 * RADIUS;
  const north = Math.max(...ys) + 2 * RADIUS;
  const scale = Math.min(550 / (east - west), 350 / (north - south));
  const point = ([x, y]) => [
    (300 + (x - (west + east) / 2) * scale).toFixed(2),
    (194 - (y - (south + north) / 2) * scale).toFixed(2),
  ];
  const polygons = cells.map(({ tile, color }) => {
    const points = vertices(q[tile], r[tile])
      .map((xy) => point(xy).join(','))
      .join(' ');
    return `<polygon fill="${color}" points="${points}"/>`;
  });
  const riverLines = rivers.map((coords) => {
    const points = coords.map((xy) => point(xy).join(',')).join(' ');
    return `<polyline points="${points}"/>`;
  });
  const [cx, cy] = point(pin);
  return `<svg viewBox="0 0 600 388" aria-hidden="true">
<g stroke="#101b2c" stroke-width=".55">${polygons.join('')}</g>
<g stroke="#70b5e6" stroke-width="3" fill="none" stroke-linejoin="round" stroke-linecap="round">${riverLines.join('')}</g>
<circle cx="${cx}" cy="${cy}" r="8" fill="#0b1424" stroke="${pinColor}" stroke-width="3"/>
<circle cx="${cx}" cy="${cy}" r="2.5" fill="${pinColor}"/>
</svg>`;
}

function cardContent(entry, data) {
  const { language, target } = entry;
  const de = language === 'de';
  const locale = de ? 'de-AT' : 'en-GB';
  const number = (value) => value.toLocaleString(language);
  const date = data.date.toLocaleDateString(locale, { dateStyle: 'medium', timeZone: 'UTC' });
  const cityName = de ? data.city.name : 'Vienna';
  const residents = number(data.cityPop);
  const mapKey = (color, text, marker = false) =>
    `<div class="map-key"><i class="${marker ? 'marker' : ''}" style="--key:${color}"></i>${escapeHtml(text)}</div>`;
  if (target === 'city') {
    const description = de
      ? `${cityName} zählt ${residents} Einwohnerinnen und Einwohner am ${date}.`
      : `${cityName} has ${residents} residents as of ${date}.`;
    return {
      title: de ? `${cityName} in Zahlen · Atlas4X` : 'Vienna in figures · Atlas4X',
      description,
      alt: de
        ? `Türkise Kartenfelder enthalten Wiener Gemeindegebiet. ${description}`
        : `Teal tiles contain parts of the municipality of Vienna. ${description}`,
      heading: cityName,
      headline: residents,
      detail: de ? `Einwohner:innen am ${date}` : `Residents on ${date}`,
      kicker: de ? 'Stadtprofil' : 'City profile',
      legend: mapKey(
        '#448a80',
        de ? 'Felder mit Wiener Gemeindegebiet' : 'Tiles with parts of Vienna',
      ),
      parameters: { city: data.city.id },
      value: data.city.id,
      ...data.cityCredits,
    };
  }
  if (target === 'wheel') {
    const name = data.wheel.name[language];
    const distance = `${number(data.distance)} km`;
    const description = de
      ? `Das Geländemodell ergibt bis zu ${distance} Sichtweite von der obersten Gondel.`
      : `The terrain model estimates a viewing distance of up to ${distance} from the top cabin.`;
    return {
      title: `${name} · Atlas4X`,
      description,
      alt: de
        ? `Türkise Kartenfelder sind im Sichtmodell sichtbar. ${description}`
        : `Teal map tiles represent visible terrain. ${description}`,
      heading: name,
      headline: distance,
      detail: de
        ? 'Modellierte Sichtweite von der obersten Gondel'
        : 'Modelled viewing distance from the top cabin',
      kicker: de ? 'Wiener Prater' : 'Vienna Prater',
      legend: mapKey('#86dcc8', de ? 'Von der Gondel aus sichtbar' : 'Visible from the cabin'),
      parameters: { place: `site:${RIESENRAD_ID}`, riesenrad: '1' },
      value: `site:${RIESENRAD_ID}`,
      ...data.wheelCredits,
    };
  }
  const description = de
    ? 'Von Violett bis Gelb zeigen die Farben die geschätzte Bevölkerung je Kartenfeld.'
    : 'From purple to yellow, the colours show estimated population per tile.';
  return {
    title: de ? 'Wo Österreich wohnt · Atlas4X' : 'Where Austria lives · Atlas4X',
    description,
    alt: de
      ? 'Bevölkerungsansicht Österreichs mit hellen Feldern um Wien.'
      : 'Population view of Austria with bright tiles around Vienna.',
    heading: de ? 'Wo Österreich wohnt' : 'Where Austria lives',
    detail: de ? 'Geschätzte Bevölkerung je Kartenfeld' : 'Estimated population per tile',
    kicker: de ? 'Bevölkerung' : 'Population',
    legend: `<div class="classes">${data.breaks
      .map((lower, i) => {
        const upper = data.breaks[i + 1];
        const label =
          upper === undefined ? `≥ ${number(lower)}` : `${number(lower)}–<${number(upper)}`;
        return mapKey(data.colors[i], label);
      })
      .join('')}</div>${mapKey('#f7f8f2', cityName, true)}`,
    parameters: { lens: 'population' },
    value: 'population',
    ...data.populationCredits,
  };
}

function cardMarkup(entry, card, data) {
  const e = escapeHtml;
  const [year, sequence] = data.edition ?? [];
  const country = data.title[entry.language];
  const edition = year
    ? `${country} · ${entry.language === 'de' ? 'Ausgabe' : 'Edition'} ${sequence} (${year})`
    : country;
  return `<!doctype html><meta charset="utf-8"><style>
*{box-sizing:border-box} body{margin:0;background:#0b1424;color:#f7f8f2;font:20px/1.3 system-ui,sans-serif}
main{position:relative;width:1200px;height:630px;padding:70px 76px}
figure{position:absolute;inset:84px 76px auto auto;width:600px;margin:0;border:1px solid #314259;border-radius:24px;overflow:hidden;background:#111f32}
svg{display:block;width:100%}
header img{width:152px;height:auto}
section{width:396px;margin-top:34px}
.kicker{margin:0 0 10px;color:#86dcc8;font-weight:650;letter-spacing:.055em}
h1{font-size:52px;line-height:1.02;letter-spacing:-.04em;margin:0 0 19px}
strong{display:block;font-size:44px;color:#f6cf55;margin-bottom:3px}
.detail{color:#e0e9f3;margin:0}
footer{position:absolute;inset:auto 76px 36px;padding-top:9px;border-top:1px solid #314259;font-size:19px;color:#e0e9f3}
.edition{display:block;color:#c0cedf;font-size:16px;margin-bottom:4px}
.classes{display:grid;grid-template-columns:repeat(2,max-content);column-gap:22px;margin-top:12px}
.map-key{display:flex;align-items:center;gap:8px;margin-top:5px;color:#e0e9f3;font-size:18px;font-variant-numeric:tabular-nums}
.map-key i{flex:none;width:14px;height:14px;border-radius:3px;background:var(--key)}
.map-key .marker{border:2px solid var(--key);border-radius:50%;background:radial-gradient(var(--key) 2px,transparent 2px)}
</style>
<main>
<header><img alt="Atlas4X" src="data:image/svg+xml;base64,${logo.toString('base64')}"></header>
<section><p class="kicker">${e(card.kicker)}</p><h1>${e(card.heading)}</h1>
${card.headline ? `<strong>${e(card.headline)}</strong>` : ''}
<p class="detail">${e(card.detail)}</p>${card.legend ?? ''}</section>
<figure>${data.maps[entry.target]}</figure>
<footer><span class="edition">${e(edition)}</span>${e(card.creditLine)}</footer>
</main>`;
}

export async function renderCards(stage, entries) {
  const cards = new Map();
  if (!entries.length) return cards;
  const editions = new Map();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: cardSize, deviceScaleFactor: 1 });
    for (const entry of entries) {
      if (!editions.has(entry.releaseId))
        editions.set(entry.releaseId, editionData(stage, entry.releaseId));
      const data = editions.get(entry.releaseId);
      const card = cardContent(entry, data);
      await page.setContent(cardMarkup(entry, card, data));
      const image = await page.screenshot({ type: 'png' });
      cards.set(entry.path, { ...card, edition: data.edition, image });
    }
  } finally {
    await browser.close();
  }
  return cards;
}
