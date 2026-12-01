import type { Language } from '../core/format';
import type { Label } from '../core/release/release';
import type { VisibleTerrain } from './riesenrad-viewshed';

export const riesenradCopy = {
  de: {
    hint: 'Schon einmal ganz oben gewesen?',
    title: 'Aussicht vom Riesenrad',
    distance: 'Von der obersten Gondel siehst du bis zu {km} km weit — {destination}.',
    highPoints: 'Hohe Punkte in Sicht',
    places: 'Orte in Sicht',
    municipalities: '{shown} von {count} sichtbaren Gemeindezentren',
    noMunicipalities: 'Keine sichtbaren Gemeindezentren',
    highlighted: 'Mintgrün markierte Felder sind im Modell von der Gondel aus sichtbar.',
    methodTitle: 'Zum Sichtmodell',
    method:
      'Vereinfachtes Modell mit mittleren und verfügbaren maximalen Höhen je 5-km-Feld. Ortszentren liegen auf mittlerer Geländehöhe. Markiert sind die Feldzentren entfernter Höhenpunkte. Keine Gebäude. Bis zum Kartenrand.',
    unavailable: 'Für diese Ausgabe lässt sich die Aussicht derzeit nicht berechnen.',
    close: 'Aussicht schließen',
  },
  en: {
    hint: 'Ever been right to the top?',
    title: 'View from the Ferris wheel',
    distance: 'From the top cabin you can see up to {km} km away — {destination}.',
    highPoints: 'Distant high points in view',
    places: 'Places in view',
    municipalities: '{shown} of {count} visible municipal centres',
    noMunicipalities: 'No visible municipal centres',
    highlighted: 'Mint-green tiles are visible from the cabin in the model.',
    methodTitle: 'About the visibility model',
    method:
      'Simplified model using mean and available maximum heights per 5 km tile. Town centres are at mean terrain height. Distant high points are marked at tile centres. No buildings. Limited to the map.',
    unavailable: 'The view is currently unavailable for this edition.',
    close: 'Close the view',
  },
};

const terrainNames: Record<string, { name: Label; destination: Label }> = {
  mountains: {
    name: { de: 'Bergland', en: 'mountains' },
    destination: { de: 'ins Bergland', en: 'the mountains' },
  },
  hills: {
    name: { de: 'Hügelland', en: 'hills' },
    destination: { de: 'ins Hügelland', en: 'the hills' },
  },
  valley: {
    name: { de: 'Tal', en: 'valley' },
    destination: { de: 'ins Tal', en: 'the valley' },
  },
  plains: {
    name: { de: 'Ebene', en: 'plain' },
    destination: { de: 'in die Ebene', en: 'the plain' },
  },
  grassland: {
    name: { de: 'Grasland', en: 'grassland' },
    destination: { de: 'ins Grasland', en: 'the grassland' },
  },
  glacier: {
    name: { de: 'Gletscher', en: 'glacier' },
    destination: { de: 'zum Gletscher', en: 'the glacier' },
  },
  water: {
    name: { de: 'Wasserfläche', en: 'water' },
    destination: { de: 'zur Wasserfläche', en: 'the water' },
  },
};

export function horizonPlace(tile: VisibleTerrain, language: Language, headline = false): string {
  if (tile.landmark) {
    const name = tile.landmark[language];
    if (!headline) return name;
    return language === 'de' ? `bis in die Gegend um ${name}` : `as far as the area around ${name}`;
  }
  const terrain = terrainNames[tile.terrain ?? ''];
  const name = headline
    ? (terrain?.destination[language] ?? (language === 'de' ? 'ins Gelände' : 'the terrain'))
    : (terrain?.name[language] ?? (language === 'de' ? 'Gelände' : 'terrain'));
  const municipality = tile.municipality?.[language];
  const near = municipality ? ` ${language === 'de' ? 'bei' : 'near'} ${municipality}` : '';
  if (!headline) return name + near;
  return (language === 'de' ? 'bis ' : 'as far as ') + name + near;
}

export function horizonHeadline(tile: VisibleTerrain, language: Language, km: string): string {
  return riesenradCopy[language].distance
    .replace('{km}', km)
    .replace('{destination}', horizonPlace(tile, language, true));
}
