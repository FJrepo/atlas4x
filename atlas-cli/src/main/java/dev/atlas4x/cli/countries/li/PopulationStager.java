package dev.atlas4x.cli.countries.li;

import dev.atlas4x.cli.stage.SourceReport;
import dev.atlas4x.cli.stage.SourceStager;
import dev.atlas4x.cli.stage.StageContext;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Amt für Statistik Liechtenstein, permanent residents 31 Dec 2025 (XLSX sheet 2.1.1, wide: one column per
 * municipality). The "Total" row is unpivoted to one row per municipality and joined to swissBOUNDARIES3D through
 * the explicit crosswalk below (BFS numbers 7001–7011); the workbook's country total is the source check sum.
 */
public final class PopulationStager implements SourceStager {

    /** Workbook municipality label → swissBOUNDARIES3D bfs_nummer. */
    static final Map<String, String> CROSSWALK = crosswalk();

    private static Map<String, String> crosswalk() {
        Map<String, String> m = new LinkedHashMap<>();
        m.put("Vaduz", "7001");
        m.put("Triesen", "7002");
        m.put("Balzers", "7003");
        m.put("Triesenberg", "7004");
        m.put("Schaan", "7005");
        m.put("Planken", "7006");
        m.put("Eschen", "7007");
        m.put("Mauren", "7008");
        m.put("Gamprin", "7009");
        m.put("Ruggell", "7010");
        m.put("Schellenberg", "7011");
        return m;
    }

    @Override
    public String source() {
        return "li-population";
    }

    @Override
    public void stage(StageContext ctx, SourceReport report) throws Exception {
        String s = report.schema();
        Path xlsx = ctx.rawFiles(source(), "annual-workbook").getFirst();
        ctx.ogrTableToPostgis(xlsx.toString(), "2.1.1", s, "sheet_2_1_1_raw",
                List.of("-oo", "HEADERS=DISABLE", "-oo", "FIELD_TYPES=STRING"));
        StringBuilder cw = new StringBuilder("CREATE TABLE " + s + ".municipality_crosswalk (label text PRIMARY KEY, "
                + "bfs_code text NOT NULL UNIQUE); INSERT INTO " + s + ".municipality_crosswalk VALUES ");
        boolean first = true;
        for (Map.Entry<String, String> e : CROSSWALK.entrySet()) {
            cw.append(first ? "" : ", ").append("('").append(e.getKey()).append("', '").append(e.getValue()).append("')");
            first = false;
        }
        ctx.db().exec(cw.toString());
        // Header row: municipality labels in field5..field15; first "Total" row after it: permanent residents.
        ctx.db().exec("""
                CREATE TABLE %1$s.wide AS
                WITH hdr AS (SELECT * FROM %1$s.sheet_2_1_1_raw WHERE trim(field5) = 'Vaduz' ORDER BY ogc_fid LIMIT 1),
                     tot AS (SELECT t.* FROM %1$s.sheet_2_1_1_raw t, hdr
                             WHERE trim(t.field1) = 'Total' AND t.ogc_fid > hdr.ogc_fid ORDER BY t.ogc_fid LIMIT 1)
                SELECT hdr.field5 h5, hdr.field6 h6, hdr.field7 h7, hdr.field8 h8, hdr.field9 h9, hdr.field10 h10,
                       hdr.field11 h11, hdr.field12 h12, hdr.field13 h13, hdr.field14 h14, hdr.field15 h15,
                       tot.field4 total, tot.field5 v5, tot.field6 v6, tot.field7 v7, tot.field8 v8, tot.field9 v9,
                       tot.field10 v10, tot.field11 v11, tot.field12 v12, tot.field13 v13, tot.field14 v14, tot.field15 v15
                FROM hdr, tot;
                CREATE TABLE %1$s.municipality_population AS
                SELECT c.bfs_code AS code, trim(u.label) AS name, DATE '2025-12-31' AS reference_date,
                       'permanent residents'::text AS definition, trim(u.value)::int AS population
                FROM %1$s.wide w
                CROSS JOIN LATERAL (VALUES (w.h5, w.v5), (w.h6, w.v6), (w.h7, w.v7), (w.h8, w.v8), (w.h9, w.v9),
                    (w.h10, w.v10), (w.h11, w.v11), (w.h12, w.v12), (w.h13, w.v13), (w.h14, w.v14), (w.h15, w.v15))
                    AS u(label, value)
                LEFT JOIN %1$s.municipality_crosswalk c ON c.label = trim(u.label)
                ORDER BY 1;
                """.formatted(s));
        long unmapped = ctx.db().count("SELECT count(*) FROM " + s + ".municipality_population WHERE code IS NULL");
        if (unmapped > 0 || ctx.db().count("SELECT count(*) FROM " + s + ".municipality_population") != CROSSWALK.size()) {
            throw new IllegalStateException("LI workbook layout changed: " + unmapped + " unmapped municipality labels");
        }
        long workbookTotal = ctx.db().count("SELECT trim(total)::bigint FROM " + s + ".wide");
        long staged = ctx.db().count("SELECT sum(population) FROM " + s + ".municipality_population");
        ctx.db().exec("ALTER TABLE " + s + ".municipality_population ADD PRIMARY KEY (code); DROP TABLE " + s + ".wide");
        report.check("workbookTotal", workbookTotal);
        report.check("stagedSum", staged);
        report.check("sumEqualsWorkbookTotal", staged == workbookTotal);
        if (staged != workbookTotal) {
            report.warn("LI municipality sum " + staged + " differs from the workbook total " + workbookTotal);
        }
        String ch = StageContext.schemaFor("swissboundaries3d");
        if (!ctx.db().tableExists(ch, "municipality")) {
            report.warn("swissboundaries3d not staged: join check skipped");
            return;
        }
        report.check("boundaryJoin", ctx.db().query("SELECT p.code, p.name, b.name AS boundary_name, b.in_core, "
                + "p.population, b.population_swisstopo FROM " + s + ".municipality_population p LEFT JOIN " + ch
                + ".municipality b ON b.code = p.code ORDER BY p.code"));
        report.check("unmatchedToBoundaries", ctx.db().count("SELECT count(*) FROM " + s + ".municipality_population p "
                + "LEFT JOIN " + ch + ".municipality b ON b.code = p.code WHERE b.code IS NULL OR b.name <> p.name"));
        Map<String, Object> fx = ctx.db().one("SELECT count(*) AS municipalities, coalesce(sum(p.population), 0) AS staged "
                + "FROM " + s + ".municipality_population p JOIN " + ch + ".municipality b ON b.code = p.code WHERE b.in_core");
        fx.put("workbookTotal", workbookTotal);
        report.check("fixtureLi_core", fx);
    }
}
