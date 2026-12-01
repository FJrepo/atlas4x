package dev.atlas4x.cli.countries.at;

import dev.atlas4x.cli.country.MunicipalProfile;
import dev.atlas4x.cli.country.MunicipalProfile.Band;
import dev.atlas4x.cli.country.MunicipalProfile.Median;
import dev.atlas4x.cli.country.MunicipalProfile.Topic;
import dev.atlas4x.cli.country.MunicipalProfile.Trend;
import dev.atlas4x.cli.reconcile.FactInputs;
import dev.atlas4x.cli.reconcile.ReconcileContext;
import dev.atlas4x.cli.stage.StageContext;
import java.util.List;

/** Municipal distributions and comparison populations for the Austrian profile. */
final class MunicipalStructure {
    static final String COUNTRY = "AT";
    static final String UNIT_PREFIX = "AT:gem:2026:";
    static final String AGE_SOURCE = "statat-population-2026";
    static final String TREND_SOURCE = "statat-population-trend";
    static final String TREND_FILE = "explorer/municipality/population-trend.json";
    static final String MEDIAN = "age.median";
    static final String AEST_PERIOD = "2024-10-31";
    static final String POPULATION_PERIOD = "2026-01-01";
    static final List<Integer> YEARS = List.of(2020, 2021, 2022, 2023, 2024, 2025, 2026);
    static final int MUNICIPALITIES = 2092;

    static final List<Topic> TOPICS = List.of(
            new Topic("age", AGE_SOURCE, POPULATION_PERIOD,
                    "Hauptwohnsitzbevölkerung nach vollendetem Alter am 1. Jänner 2026.",
                    "Main-residence population by completed age on 1 January 2026.",
                    List.of(new Band("0to17", "0 bis 17 Jahre", "Aged 0–17"),
                            new Band("18to34", "18 bis 34 Jahre", "Aged 18–34"),
                            new Band("35to64", "35 bis 64 Jahre", "Aged 35–64"),
                            new Band("65plus", "65 Jahre und älter", "Aged 65+")), true),
            new Topic("sector", AestStructureStager.SOURCE, AEST_PERIOD,
                    "Erwerbstätige am Wohnort nach ÖNACE 2008. Gruppen A, B–E, F, G–H, I, J–N, O–Q und R–U/XX.",
                    "Employed residents by ÖNACE 2008. Groups A, B–E, F, G–H, I, J–N, O–Q and R–U/XX.",
                    List.of(new Band("agriculture", "Land- und Forstwirtschaft", "Agriculture and forestry"),
                            new Band("industry", "Industrie und Energie", "Industry and energy"),
                            new Band("construction", "Bau", "Construction"),
                            new Band("trade", "Handel und Verkehr", "Trade and transport"),
                            new Band("hospitality", "Beherbergung und Gastronomie", "Hospitality"),
                            new Band("business", "Unternehmensdienste und Finanzen", "Business and finance"),
                            new Band("publicservices", "Verwaltung, Bildung und Gesundheit",
                                    "Public administration, education and health"),
                            new Band("other", "Sonstige Wirtschaftszweige", "Other sectors")), false),
            new Topic("commute", AestStructureStager.SOURCE, AEST_PERIOD,
                    "Arbeitsort der aktiv Erwerbstätigen am Wohnort. Innerhalb der Gemeinde umfasst Nichtpendelnde.",
                    "Workplace destination of actively employed residents. Within municipality includes residents "
                            + "who do not commute.",
                    List.of(new Band("within", "Innerhalb der Gemeinde", "Within municipality"),
                            new Band("district", "Andere Gemeinde im Bezirk", "Other municipality in district"),
                            new Band("state", "Anderer Bezirk im Bundesland", "Other district in state"),
                            new Band("otherstate", "Anderes Bundesland", "Other state"),
                            new Band("abroad", "Im Ausland", "Abroad")), false),
            new Topic("attainment", AestStructureStager.SOURCE, AEST_PERIOD,
                    "Höchste abgeschlossene Bildung ab 15 Jahren. Tertiär umfasst Kolleg, Akademie und Hochschule.",
                    "Highest educational attainment among residents aged 15+. Tertiary includes colleges, academies "
                            + "and universities.",
                    List.of(new Band("compulsory", "Höchstens Pflichtschule", "At most compulsory schooling"),
                            new Band("apprenticeship", "Lehrabschluss", "Apprenticeship"),
                            new Band("bms", "Berufsbildende mittlere Schule", "Intermediate vocational school"),
                            new Band("ahsbhs", "AHS- oder BHS-Abschluss", "Upper secondary school"),
                            new Band("tertiary", "Tertiärer Abschluss", "Tertiary education")), false),
            new Topic("birthplace", MunicipalPopulationWorkbook.BIRTHPLACE.source(), POPULATION_PERIOD,
                    "Geburtsland laut Bevölkerungsstatistik. EU/EFTA umfasst auch das Vereinigte Königreich und "
                            + "assoziierte europäische Gebiete. Sonstiges Europa umfasst die Türkei.",
                    "Country of birth in the population register. EU/EFTA also includes the United Kingdom and "
                            + "associated European territories. Other Europe includes Türkiye.",
                    List.of(new Band("austria", "In Österreich geboren", "Born in Austria"),
                            new Band("euefta", "EU/EFTA inkl. UK und assoziierter Gebiete",
                                    "EU/EFTA incl. UK and associated territories"),
                            new Band("othereurope", "Sonstiges Europa", "Other Europe"),
                            new Band("outsideeurope", "Außerhalb Europas", "Outside Europe"),
                            new Band("unknown", "Unbekanntes Geburtsland", "Unknown birthplace")), true));

    static final String MEDIAN_DE = "Median des vollendeten Alters, aus den Einjahresklassen berechnet. "
            + "Bei gerader Personenzahl Mittelwert der beiden mittleren Alterswerte.";
    static final String MEDIAN_EN = "Median completed age calculated from single-year age counts. "
            + "For even populations, the mean of the two middle ages.";

    static final MunicipalProfile PROFILE = new MunicipalProfile(COUNTRY, UNIT_PREFIX, "at-2026.15", MUNICIPALITIES,
            TOPICS, new Median(MEDIAN, AGE_SOURCE, POPULATION_PERIOD, MEDIAN_DE, MEDIAN_EN),
            new Trend(TREND_FILE, TREND_SOURCE, YEARS));

    private MunicipalStructure() {
    }

    static void contributeLineage(FactInputs inputs) {
        var trend = inputs.source(TREND_SOURCE);
        if (trend.isEmpty()) {
            return;
        }
        String prefix = "explorer/municipality/";
        inputs.layer(trend, TREND_FILE);
        inputs.layer(inputs.source(AGE_SOURCE), prefix + MEDIAN + ".json");
        for (var topic : TOPICS) {
            for (var band : topic.bands()) {
                inputs.layer(inputs.source(topic.source()), prefix + topic.column(band, "count") + ".json",
                        prefix + topic.column(band, "share") + ".json");
            }
        }
    }

    static void reconcile(ReconcileContext ctx) throws Exception {
        String population = StageContext.schemaFor(AGE_SOURCE);
        String birthplace = StageContext.schemaFor(MunicipalPopulationWorkbook.BIRTHPLACE.source());
        String trend = StageContext.schemaFor(TREND_SOURCE);
        String aest = StageContext.schemaFor(AestStructureStager.SOURCE);
        ctx.db().exec(ctx.sql("""
                CREATE TABLE {s}.municipal_structure (
                    gkz text NOT NULL, topic text NOT NULL, counts bigint[] NOT NULL, PRIMARY KEY (topic, gkz));
                CREATE TABLE {s}.municipal_median_age (gkz text PRIMARY KEY, value numeric NOT NULL);
                CREATE TABLE {s}.municipal_population_trend (gkz text PRIMARY KEY, counts bigint[] NOT NULL);

                CREATE TEMP TABLE age_summary ON COMMIT DROP AS
                WITH age AS (
                    SELECT CASE WHEN gkz BETWEEN '90101' AND '92399' THEN '90001' ELSE gkz END AS municipality,
                           age_years, persons
                    FROM %1$s.population
                    WHERE year = 2026 AND gkz IS NOT NULL
                ), histogram AS (
                    SELECT coalesce(municipality, 'AT') AS gkz, age_years, sum(persons) AS n
                    FROM age GROUP BY GROUPING SETS ((municipality, age_years), (age_years))
                )
                SELECT gkz, age_years, n, sum(n) OVER (PARTITION BY gkz ORDER BY age_years) AS cumulative,
                       sum(n) OVER (PARTITION BY gkz)::bigint AS total
                FROM histogram;

                INSERT INTO {s}.municipal_structure
                SELECT gkz, 'age', ARRAY[
                    coalesce(sum(n) FILTER (WHERE age_years BETWEEN 0 AND 17), 0),
                    coalesce(sum(n) FILTER (WHERE age_years BETWEEN 18 AND 34), 0),
                    coalesce(sum(n) FILTER (WHERE age_years BETWEEN 35 AND 64), 0),
                    coalesce(sum(n) FILTER (WHERE age_years >= 65), 0)]::bigint[]
                FROM age_summary GROUP BY gkz;
                INSERT INTO {s}.municipal_median_age
                SELECT gkz, (min(age_years) FILTER (WHERE cumulative >= (total + 1) / 2)
                           + min(age_years) FILTER (WHERE cumulative >= (total + 2) / 2)) / 2.0
                FROM age_summary GROUP BY gkz;

                INSERT INTO {s}.municipal_population_trend SELECT gkz, counts FROM %2$s.municipality;
                INSERT INTO {s}.municipal_structure SELECT gkz, 'birthplace', counts FROM %3$s.municipality;

                WITH parts AS (
                    SELECT CASE WHEN gkz BETWEEN '90101' AND '92399' THEN '90001' ELSE gkz END AS gkz,
                           topic, index, n
                    FROM %4$s.distribution CROSS JOIN LATERAL unnest(counts) WITH ORDINALITY AS c(n, index)
                ), counts AS (
                    SELECT coalesce(gkz, 'AT') AS gkz, topic, index, sum(n)::bigint AS n
                    FROM parts GROUP BY GROUPING SETS ((gkz, topic, index), (topic, index))
                )
                INSERT INTO {s}.municipal_structure
                    SELECT gkz, topic, array_agg(n ORDER BY index) FROM counts GROUP BY gkz, topic;
                """.formatted(population, trend, birthplace, aest)));
        checkCoverage(ctx);
    }

    private static void checkCoverage(ReconcileContext ctx) throws Exception {
        var coverage = ctx.db().query(ctx.sql("""
                SELECT topic, count(*) FILTER (WHERE gkz <> 'AT') AS municipalities
                FROM {s}.municipal_structure GROUP BY topic ORDER BY topic
                """));
        long mismatches = ctx.db().count(ctx.sql("""
                WITH units AS (
                    SELECT code AS gkz FROM {s}.admin_unit WHERE iso = 'AT' AND level = 'municipality' AND in_core
                    UNION ALL SELECT 'AT'
                ), required AS (
                    SELECT gkz, topic FROM units CROSS JOIN unnest(
                        ARRAY['age', 'sector', 'commute', 'attainment', 'birthplace']) AS a(topic)
                )
                SELECT count(*) FROM required FULL JOIN {s}.municipal_structure m USING (gkz, topic)
                LEFT JOIN {s}.municipal_population_trend t USING (gkz)
                LEFT JOIN {s}.municipal_median_age a USING (gkz)
                WHERE required.gkz IS NULL OR m.gkz IS NULL OR a.gkz IS NULL OR t.gkz IS NULL
                   OR (topic IN ('age', 'birthplace')
                       AND t.counts[7] IS DISTINCT FROM (SELECT sum(n) FROM unnest(m.counts) AS c(n)))
                """));
        if (mismatches != 0 || coverage.size() != TOPICS.size() || coverage.stream()
                .anyMatch(row -> ((Number) row.get("municipalities")).intValue() != MUNICIPALITIES)) {
            throw new IllegalStateException("Austrian municipal structure coverage mismatch: " + mismatches
                    + " missing or inconsistent rows, " + coverage);
        }
        ctx.check("municipalStructureCoverage", coverage);
    }
}
