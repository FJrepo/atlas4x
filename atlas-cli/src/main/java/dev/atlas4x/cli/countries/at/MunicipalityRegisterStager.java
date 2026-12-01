package dev.atlas4x.cli.countries.at;

import dev.atlas4x.cli.stage.SourceReport;
import dev.atlas4x.cli.stage.SourceStager;
import dev.atlas4x.cli.stage.StageContext;
import dev.atlas4x.cli.world.World;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

/**
 * Statistik Austria Gemeindeverzeichnis 2026 (ODS, sheet "Gemeinden"). Read headerless as text; rows with a
 * five-digit GKZ are municipalities ({@code kind} = municipality) or, for GKZ 90101–92301, Vienna's districts
 * ({@code kind} = vienna_district). Codes are normalised to text (GKZ 5 digits, district 3 digits, state 1 digit).
 * Rows without a state code are court-district splits of a municipality (Linz, Graz) and are skipped.
 * Complete national table (2,000-odd rows); joins to the staged BEV municipalities are checked and reported.
 */
public final class MunicipalityRegisterStager implements SourceStager {

    // Official counts from the pinned 2026 workbook's Gemeinden sheet (Wien counted once).
    private static final Map<String, Long> STATUS_COUNTS = Map.of("", 1117L, "M", 770L, "ST", 190L, "SR", 15L);

    @Override
    public String source() {
        return "statat-municipality-register-2026";
    }

    @Override
    public List<String> upstreamSources(World world) {
        return List.of("bev-boundaries");
    }

    @Override
    public void stage(StageContext ctx, SourceReport report) throws Exception {
        String s = report.schema();
        Path ods = ctx.rawFiles(source(), "workbook").getFirst();
        ctx.ogrTableToPostgis(ods.toString(), "Gemeinden", s, "gemeinden_raw",
                List.of("-oo", "HEADERS=DISABLE", "-oo", "FIELD_TYPES=STRING"));
        String header = (String) ctx.db().scalar("SELECT field18 FROM " + s + ".gemeinden_raw WHERE field9 = 'Gemeinde kennziffer'");
        if (header == null || !header.startsWith("Bevölkerungszahl 01.01.2026")) {
            throw new IllegalStateException("Unexpected register layout: column 18 header is '" + header + "'");
        }
        String statusHeader = (String) ctx.db().scalar("SELECT field11 FROM " + s
                + ".gemeinden_raw WHERE field9 = 'Gemeinde kennziffer'");
        if (!"Status".equals(statusHeader)) {
            throw new IllegalStateException("Unexpected register layout: column 11 header is '" + statusHeader + "'");
        }
        ctx.db().exec("""
                CREATE TABLE %1$s.municipality AS
                SELECT trim(field9) AS gkz,
                       trim(field10) AS name,
                       CASE WHEN trim(field9)::int BETWEEN 90101 AND 92399 THEN 'vienna_district' ELSE 'municipality' END AS kind,
                       nullif(trim(field11), '') AS status,
                       lpad(trim(field5), 3, '0') AS district_code,
                       trim(field6) AS district_name,
                       trim(field1) AS state_code,
                       trim(field2) AS state_name,
                       trim(field3) AS nuts3,
                       trim(field4) AS nuts3_name,
                       nullif(trim(field7), '') AS court_district_code,
                       nullif(trim(field8), '') AS court_district_name,
                       nullif(trim(field12), '') AS postcode,
                       nullif(trim(field13), '')::numeric AS area_ha,
                       nullif(trim(field16), '')::int AS population_2011,
                       nullif(trim(field17), '')::int AS population_2021,
                       nullif(trim(field18), '')::int AS population_2026
                FROM %1$s.gemeinden_raw
                WHERE trim(field9) ~ '^[0-9]{5}$' AND nullif(trim(field1), '') IS NOT NULL
                ORDER BY 1;
                ALTER TABLE %1$s.municipality ADD PRIMARY KEY (gkz);
                CREATE TABLE %1$s.district_nuts3 AS
                SELECT district_code, min(district_name) AS district_name, nuts3, min(nuts3_name) AS nuts3_name,
                       count(*)::int AS municipality_count
                FROM %1$s.municipality WHERE kind = 'municipality' OR gkz = '90001'
                GROUP BY district_code, nuts3 ORDER BY 1, 3;
                DROP TABLE %1$s.gemeinden_raw;
                """.formatted(s));
        report.check("rowsByKind", ctx.db().query("SELECT kind, count(*) AS n, sum(population_2026) AS population_2026 FROM "
                + s + ".municipality GROUP BY 1 ORDER BY 1"));
        Map<String, Long> statusCounts = new TreeMap<>();
        for (var row : ctx.db().query("SELECT coalesce(status, '') AS status, count(*) AS n FROM " + s
                + ".municipality WHERE kind = 'municipality' GROUP BY 1 ORDER BY 1")) {
            statusCounts.put((String) row.get("status"), ((Number) row.get("n")).longValue());
        }
        if (!STATUS_COUNTS.equals(statusCounts)) {
            throw new IllegalStateException("Unexpected 2026 municipality register status counts: " + statusCounts);
        }
        report.check("statusCodes", statusCounts);
        report.check("districtsInSeveralNuts3", ctx.db().query("SELECT district_code, array_agg(nuts3 ORDER BY nuts3) AS nuts3 FROM "
                + s + ".district_nuts3 GROUP BY 1 HAVING count(*) > 1 ORDER BY 1"));
        joinToBoundaries(ctx, report, s);
    }

    /** Reports GKZ and name parity with stg_bev_boundaries.municipality (if staged). */
    static void joinToBoundaries(StageContext ctx, SourceReport report, String s) throws Exception {
        String bev = StageContext.schemaFor("bev-boundaries");
        if (!ctx.hasUpstreamTable("bev-boundaries", "municipality")) {
            report.warn("bev-boundaries not staged: join check skipped");
            return;
        }
        report.check("boundaryMunicipalitiesWithoutRegisterRow", ctx.db().query("SELECT b.gkz, b.name FROM " + bev
                + ".municipality b LEFT JOIN " + s + ".municipality r USING (gkz) WHERE r.gkz IS NULL ORDER BY 1"));
        report.check("boundaryNameMismatches", ctx.db().query("SELECT b.gkz, b.name AS boundary_name, r.name AS register_name FROM "
                + bev + ".municipality b JOIN " + s + ".municipality r USING (gkz) WHERE b.name <> r.name ORDER BY 1"));
        report.check("fixtureNuts3", ctx.db().query("SELECT r.nuts3, min(r.nuts3_name) AS name, count(*) AS municipalities_in_core FROM "
                + bev + ".municipality b JOIN " + s + ".municipality r USING (gkz) WHERE b.in_core GROUP BY 1 ORDER BY 1"));
    }
}
