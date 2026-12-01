package dev.atlas4x.cli.countries.at;

import dev.atlas4x.cli.stage.CsvLoader;
import dev.atlas4x.cli.stage.SourceReport;
import dev.atlas4x.cli.stage.SourceStager;
import dev.atlas4x.cli.stage.StageContext;
import dev.atlas4x.cli.world.World;
import java.nio.charset.Charset;
import java.util.List;

/** AMS month-end AL stocks. Inference of sparse zeros is scoped to the independently reconciled October 2026 cut. */
public final class AmsUnemploymentStager implements SourceStager {

    public static final String SOURCE = "ams-unemployment";
    public static final String PERIOD = "2026-10-31";

    @Override
    public String source() {
        return SOURCE;
    }

    @Override
    public List<String> upstreamSources(World world) {
        return List.of("statat-municipality-register-2026");
    }

    @Override
    public void stage(StageContext ctx, SourceReport report) throws Exception {
        String s = report.schema();
        var db = ctx.db();
        var csv = ctx.rawFiles(SOURCE, "municipal-csv").getFirst();
        CsvLoader.load(db, csv, Charset.forName("windows-1252"), ';', s, "raw");
        db.exec("""
                CREATE TABLE %1$s.reported (
                    gkz text CHECK (gkz ~ '^[1-9][0-9]{4}$'),
                    sex text CHECK (sex IN ('Frauen', 'Männer')),
                    persons integer NOT NULL CHECK (persons >= 0),
                    PRIMARY KEY (gkz, sex));
                INSERT INTO %1$s.reported
                SELECT gkz, geschlecht, bestand::integer
                FROM %1$s.raw WHERE datum = '%2$s' AND status = 'AL';
                DROP TABLE %1$s.raw;
                """.formatted(s, PERIOD));
        var national = db.one("""
                SELECT count(*) AS rows, count(DISTINCT gkz) AS keys,
                       sum(persons) FILTER (WHERE sex = 'Frauen') AS women,
                       sum(persons) FILTER (WHERE sex = 'Männer') AS men_and_alternative_genders,
                       sum(persons) AS persons
                FROM %s.reported
                """.formatted(s));
        // National and disjoint sex totals from the AMS October 2026 political-district workbook.
        // With unique nonnegative cells and a complete GKZ partition, any omitted cell contributes zero.
        if (!Long.valueOf(150_647).equals(national.get("women"))
                || !Long.valueOf(163_852).equals(national.get("men_and_alternative_genders"))) {
            throw new IllegalStateException("AMS October AL stocks do not reconcile to published totals: " + national);
        }
        report.check("national", national);
        String register = ctx.requireUpstreamSchema("statat-municipality-register-2026") + ".municipality";
        db.exec("""
                CREATE TABLE %1$s.source_key AS
                SELECT r.gkz, count(a.sex)::integer AS reported_sex_categories, coalesce(sum(a.persons), 0) AS persons
                FROM %2$s r LEFT JOIN %1$s.reported a USING (gkz)
                WHERE r.gkz <> '90001' GROUP BY r.gkz;
                ALTER TABLE %1$s.source_key ADD PRIMARY KEY (gkz);
                """.formatted(s, register));
        if (db.count("SELECT count(*) FROM " + s + ".reported r WHERE NOT EXISTS (SELECT 1 FROM "
                + s + ".source_key k WHERE k.gkz = r.gkz)") != 0) {
            throw new IllegalStateException("AMS October AL contains keys outside the 2026 municipal partition");
        }
        var absent = db.query("SELECT gkz FROM " + s + ".source_key WHERE reported_sex_categories = 0 ORDER BY gkz")
                .stream().map(row -> row.get("gkz")).toList();
        if (!absent.equals(List.of("70812", "70819", "80403"))) {
            throw new IllegalStateException("Unexpected absent AMS October municipality keys: " + absent);
        }
        report.check("zeroKeysInferredFromNationalTotals", absent);
        report.check("oneSexCategoryInferredZero", db.count("SELECT count(*) FROM " + s
                + ".source_key WHERE reported_sex_categories = 1"));
        db.exec("""
                CREATE TABLE %1$s.municipality AS
                WITH parts AS (
                    SELECT %2$s AS municipality, gkz, persons FROM %1$s.source_key
                )
                SELECT municipality AS gkz, sum(persons)::bigint AS persons, array_agg(gkz ORDER BY gkz) AS source_gkz
                FROM parts GROUP BY municipality;
                ALTER TABLE %1$s.municipality ADD PRIMARY KEY (gkz);
                """.formatted(s, AestMunicipalStager.MUNICIPALITY_KEY));
        report.check("vienna", db.scalar("SELECT persons FROM " + s + ".municipality WHERE gkz = '90001'"));
    }
}
