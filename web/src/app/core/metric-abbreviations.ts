import type { Label } from './release/release';

const ABBREVIATIONS: Record<string, Label> = {
  AEST: { de: 'Abgestimmte Erwerbsstatistik', en: 'Coordinated Labour Market Statistics' },
  AMS: { de: 'Arbeitsmarktservice', en: 'Public Employment Service Austria' },
  BDA: { de: 'Bundesdenkmalamt', en: 'Federal Monuments Authority' },
  BEV: {
    de: 'Bundesamt für Eich- und Vermessungswesen',
    en: 'Federal Office of Metrology and Surveying',
  },
  DEM: { de: 'Digitales Höhenmodell', en: 'Digital elevation model' },
  GHSL: { de: 'Global Human Settlement Layer', en: 'Global Human Settlement Layer' },
  OSM: { de: 'OpenStreetMap', en: 'OpenStreetMap' },
};

const tokens = new RegExp(`\\b(${Object.keys(ABBREVIATIONS).join('|')})\\b`, 'g');

export function abbreviationParts(text: string, language: keyof Label) {
  return text.split(tokens).map((word) => ({ word, title: ABBREVIATIONS[word]?.[language] }));
}

export function metricAbbreviations(text: string, language: keyof Label) {
  return [...new Set(text.match(tokens))].map(
    (word) => `${word} · ${ABBREVIATIONS[word][language]}`,
  );
}
