/** Match both plain vowels and German digraphs, with case and accents folded. */
export function placeNameForms(name: string): readonly string[] {
  const normalized = name.trim().toLowerCase().normalize('NFC').replaceAll('ß', 'ss');
  const plain = foldAccents(normalized);
  const german = foldAccents(
    normalized.replaceAll('ä', 'ae').replaceAll('ö', 'oe').replaceAll('ü', 'ue'),
  );
  return plain === german ? [plain] : [plain, german];
}

function foldAccents(name: string): string {
  return name.normalize('NFKD').replace(/\p{M}/gu, '');
}

export interface PlaceNames {
  name: string;
  englishName?: string;
  germanName?: string;
}

const literalName = (name: string) => name.trim().toLowerCase().normalize('NFC');

export function indexPlaceName({ name, englishName, germanName }: PlaceNames) {
  const forms = [name, englishName, germanName].flatMap((spelling) =>
    spelling?.trim() ? placeNameForms(spelling) : [],
  );
  return { literal: literalName(name), forms };
}

export function placeNameMatcher(query: string) {
  const forms = placeNameForms(query);
  if (!forms[0]) return null;
  const literal = literalName(query);
  return (name: ReturnType<typeof indexPlaceName>) =>
    name.literal === literal ? 0 : placeNameRank(name.forms, forms);
}

/** Exact, prefix and substring matches share the same spelling rules. */
export function placeNameRank(name: readonly string[], query: readonly string[]): number {
  if (name.some((form) => query.includes(form))) return 1;
  if (name.some((form) => query.some((text) => form.startsWith(text)))) return 2;
  if (name.some((form) => query.some((text) => form.includes(text)))) return 3;
  return 4;
}
