package dev.atlas4x.cli.countries.at;

import dev.atlas4x.cli.stage.CsvLoader;
import dev.atlas4x.cli.stage.SourceReport;
import dev.atlas4x.cli.stage.SourceStager;
import dev.atlas4x.cli.stage.StageContext;
import java.nio.charset.StandardCharsets;

/** The 2024 AEST observations and their denominator-weighted components on the 2026 municipal partition. */
public final class AestMunicipalStager implements SourceStager {

    public static final String SOURCE = "statat-aest-municipal";
    public static final String PERIOD = "2024-10-31";
    static final String MUNICIPALITY_KEY = """
            CASE WHEN gkz ~ '^9(0[1-9]|1[0-9]|2[0-3])01$' THEN '90001'
                 WHEN gkz IN ('62252', '62267') THEN '62280'
                 ELSE gkz END
            """;

    @Override
    public String source() {
        return SOURCE;
    }

    @Override
    public void stage(StageContext ctx, SourceReport report) throws Exception {
        String s = report.schema();
        var db = ctx.db();
        CsvLoader.load(db, ctx.rawFiles(SOURCE, "ogd-csv").getFirst(), StandardCharsets.UTF_8, ';', s, "raw");
        db.exec("""
                CREATE TABLE %1$s.labour_force (
                    gkz text PRIMARY KEY CHECK (gkz ~ '^[1-9][0-9]{4}$'),
                    persons integer NOT NULL CHECK (persons > 0));
                CREATE TABLE %1$s.source_row (
                    gkz text PRIMARY KEY CHECK (gkz ~ '^[1-9][0-9]{4}$'),
                    workers integer NOT NULL CHECK (workers >= 0),
                    residents integer NOT NULL CHECK (residents > 0),
                    under15 numeric NOT NULL CHECK (under15 BETWEEN 0 AND 1),
                    secondary numeric NOT NULL CHECK (secondary BETWEEN 0 AND 1),
                    tertiary numeric NOT NULL CHECK (tertiary BETWEEN 0 AND 1),
                    unemployment numeric NOT NULL CHECK (unemployment BETWEEN 0 AND 1),
                    CHECK (secondary + tertiary <= 1));
                INSERT INTO %1$s.source_row
                SELECT gcd, besch_ast::integer, bev_absolut::integer, replace(bev_unter15, ',', '.')::numeric / 100,
                       replace(edu_15_sek, ',', '.')::numeric / 100, replace(edu_15_ter, ',', '.')::numeric / 100,
                       replace(alq_15plus, ',', '.')::numeric / 100
                FROM %1$s.raw WHERE jahr = '2024';
                DROP TABLE %1$s.raw;
                """.formatted(s));

        CsvLoader.load(db, ctx.rawFiles(SOURCE, "labour-force-2024").getFirst(), StandardCharsets.UTF_8,
                ',', s, "activity_raw");
        db.exec("""
                INSERT INTO %1$s.labour_force SELECT id, v1_abs::integer FROM %1$s.activity_raw;
                DROP TABLE %1$s.activity_raw;
                """.formatted(s));
        if (db.count("""
                SELECT count(*) FROM %1$s.source_row a FULL JOIN %1$s.labour_force l USING (gkz)
                WHERE a.gkz IS NULL OR l.gkz IS NULL OR l.persons > a.residents
                """.formatted(s)) != 0) {
            throw new IllegalStateException("AEST CSV and STATatlas labour force have incompatible geography or counts");
        }

        // BEV_UNTER15 is published to 0.1 percentage points. Preserve that precision without rounding
        // the modelled persons before summing the components of Vienna and Fürstenfeld.
        db.exec("""
                CREATE TABLE %1$s.municipality AS
                WITH parts AS (
                    SELECT %2$s AS municipality, gkz, workers, residents * (1 - under15) AS residents15,
                           secondary, tertiary, unemployment, l.persons AS labour_force
                    FROM %1$s.source_row JOIN %1$s.labour_force l USING (gkz)
                )
                SELECT municipality AS gkz, array_agg(gkz ORDER BY gkz) AS source_gkz,
                       sum(workers) AS workers, sum(residents15) AS residents15,
                       sum(residents15 * secondary) AS secondary_estimate,
                       sum(residents15 * tertiary) AS tertiary_estimate,
                       sum(labour_force) AS labour_force,
                       sum(labour_force * unemployment) AS unemployed_estimate
                FROM parts GROUP BY municipality;
                ALTER TABLE %1$s.municipality ADD PRIMARY KEY (gkz);
                """.formatted(s, MUNICIPALITY_KEY));

        var national = db.one("""
                SELECT count(*) AS municipalities, sum(workers)::bigint AS workers,
                       sum(labour_force)::bigint AS labour_force,
                       round(sum(residents15)) AS residents15_estimate,
                       round(100 * sum(secondary_estimate) / sum(residents15), 1) AS secondary_pct,
                       round(100 * sum(tertiary_estimate) / sum(residents15), 1) AS tertiary_pct,
                       round(100 * sum(unemployed_estimate) / sum(labour_force), 1) AS unemployment_pct
                FROM %s.municipality
                """.formatted(s));
        if (!Long.valueOf(2092).equals(national.get("municipalities"))
                || !Long.valueOf(4_884_763).equals(national.get("workers"))
                || !Long.valueOf(4_862_042).equals(national.get("labour_force"))) {
            throw new IllegalStateException("Unexpected totals for the pinned 2024 AEST cut: " + national);
        }
        report.check("national", national);
        report.check("merged", db.query("SELECT * FROM " + s + ".municipality WHERE gkz IN ('90001', '62280') ORDER BY gkz"));
    }
}
