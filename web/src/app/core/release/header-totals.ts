import type { Language } from '../i18n/i18n';
import type { ExplorerTable, ExplorerUnit } from './explorer-data';
import type { Manifest, Release } from './release';

const POPULATION = 'pop.total';
const GDP = 'gdp.total';

export interface HeaderTotals {
  population: number | null;
  populationPartial: boolean;
  gdp: { value: number; unit: string; partial: boolean } | null;
}

export function fullCoverageCountries(countries?: Manifest['countries']): string[] {
  return (countries ?? []).filter(({ role }) => role === 'full').map(({ iso }) => iso);
}

type PublishedRows = ReturnType<typeof publishedRows>;

function publishedRows(
  table: ExplorerTable | undefined,
  id: string,
  isos: ReadonlyMap<string, string>,
) {
  const column = table?.columns.find(
    (col) =>
      col.id === id &&
      col.kind === 'extensive' &&
      (col.aggregation === 'observation' || col.aggregation === 'sum'),
  );
  const byCountry = new Map<string, { unit: ExplorerUnit; value: number | null }[]>();
  if (column && table) {
    for (const [index, unit] of table.units.entries()) {
      const iso = isos.get(unit.id);
      if (!iso) continue;
      const value = column.values[index];
      const row = {
        unit,
        value: typeof value === 'number' && !column.status?.[index] ? value : null,
      };
      const rows = byCountry.get(iso);
      if (rows) rows.push(row);
      else byCountry.set(iso, [row]);
    }
  }
  return { byCountry, unit: column?.unit };
}

function countryTotals(
  countries: readonly string[],
  municipalities: PublishedRows,
  districts: PublishedRows,
  preferDistricts: boolean,
) {
  return countries.map((iso) => {
    const municipal = municipalities.byCountry.get(iso) ?? [];
    const district = districts.byCountry.get(iso) ?? [];
    const districtIds = new Set(district.map(({ unit }) => unit.id));
    const districtComplete = district.length > 0 && district.every(({ value }) => value !== null);
    // Prefer a complete district rollup when it covers every municipality exactly once.
    const useDistricts =
      district.length > 0 &&
      (municipal.length === 0 ||
        (preferDistricts &&
          districtComplete &&
          municipal.every(
            ({ unit }) => unit.parents.filter((parent) => districtIds.has(parent)).length === 1,
          )));
    const rows = useDistricts ? district : municipal;
    const unit = useDistricts ? districts.unit : municipalities.unit;
    const values = rows.flatMap(({ value }) => (value === null ? [] : [value]));
    return {
      unit,
      values,
      complete:
        rows.length > 0 &&
        values.length === rows.length &&
        (!useDistricts || municipal.every(({ value }) => value !== null)),
    };
  });
}

export function headerTotals(
  release: { manifest: Pick<Manifest, 'countries'>; units: readonly Release['units'][number][] },
  municipalities?: ExplorerTable,
  districts?: ExplorerTable,
): HeaderTotals {
  const countries = fullCoverageCountries(release.manifest.countries);
  const isos = new Map(release.units.map(({ id, iso }) => [id, iso]));
  const totalsFor = (id: string, preferDistricts: boolean) =>
    countryTotals(
      countries,
      publishedRows(municipalities, id, isos),
      publishedRows(districts, id, isos),
      preferDistricts,
    );
  const population = totalsFor(POPULATION, false);
  const people = population.flatMap(({ values, unit }) => (unit === 'persons' ? values : []));
  const gdp = totalsFor(GDP, true);
  const publishedGdp = gdp.filter(({ values }) => values.length > 0);
  const gdpUnit = publishedGdp[0]?.unit;
  return {
    population: people.length ? Math.round(people.reduce((sum, value) => sum + value, 0)) : null,
    populationPartial:
      people.length > 0 && population.some(({ complete, unit }) => !complete || unit !== 'persons'),
    // GDP is published to two decimals. Sum in hundredths of the published unit.
    gdp:
      gdpUnit && publishedGdp.every(({ unit }) => unit === gdpUnit)
        ? {
            value:
              publishedGdp
                .flatMap(({ values }) => values)
                .reduce((sum, value) => sum + Math.round(value * 100), 0) / 100,
            unit: gdpUnit,
            partial: gdp.some(({ complete }) => !complete),
          }
        : null,
  };
}

export async function loadHeaderTotals(release: Release): Promise<HeaderTotals | undefined> {
  const explorer = release.explorer;
  if (!explorer || !release.units.length) return undefined;
  const { levels } = await explorer.catalog();
  const columns = [POPULATION, GDP];
  const [municipalities, districts] = await Promise.all([
    levels.some(({ id }) => id === 'municipality')
      ? explorer.level('municipality', columns)
      : undefined,
    levels.some(({ id }) => id === 'district') ? explorer.level('district', columns) : undefined,
  ]);
  return headerTotals(release, municipalities, districts);
}

export function formatHeaderGdp(gdp: NonNullable<HeaderTotals['gdp']>, language: Language) {
  const { value, unit, partial } = gdp;
  if (unit !== 'MIO EUR' && unit !== 'EUR') {
    const exact = `${value.toLocaleString(language, { maximumFractionDigits: 6 })} ${unit}`;
    return { display: exact, exact, partial };
  }
  const euros = unit === 'MIO EUR' ? Math.round(value * 1_000_000) : value;
  const exact = euros.toLocaleString(language, {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
  if (Math.abs(euros) < 1_000_000) return { display: exact, exact, partial };
  const billions = Math.abs(euros) >= 1_000_000_000;
  const amount = (euros / (billions ? 1_000_000_000 : 1_000_000)).toLocaleString(language, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  const display =
    language === 'de'
      ? `${amount} ${billions ? 'Mrd.' : 'Mio.'} €`
      : `€${amount} ${billions ? 'bn' : 'm'}`;
  return { display, exact, partial };
}
