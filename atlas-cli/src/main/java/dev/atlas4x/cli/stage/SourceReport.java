package dev.atlas4x.cli.stage;

import java.sql.SQLException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Report of one staged source: table statistics (rows, extent, CRS, NULL/invalid geometries), rasters (size,
 * resolution, sums) and source-specific checks. Serialised into data/staging/&lt;world&gt;/stage-report.json and
 * meta.source_snapshot.report.
 */
public final class SourceReport {

    private final String source;
    private final String schema;
    private String status = "ok";
    private double seconds;
    private final List<Map<String, Object>> tables = new ArrayList<>();
    private final List<Map<String, Object>> rasters = new ArrayList<>();
    private final Map<String, Object> checks = new LinkedHashMap<>();
    private final List<String> warnings = new ArrayList<>();
    private String error;

    public SourceReport(String source, String schema) {
        this.source = source;
        this.schema = schema;
    }

    public String source() {
        return source;
    }

    public String schema() {
        return schema;
    }

    public void check(String key, Object value) {
        checks.put(key, value);
    }

    public Map<String, Object> checks() {
        return checks;
    }

    public void warn(String message) {
        warnings.add(message);
    }

    public List<String> warnings() {
        return warnings;
    }

    public void raster(Map<String, Object> r) {
        rasters.add(r);
    }

    public List<Map<String, Object>> tables() {
        return tables;
    }

    public List<Map<String, Object>> rasters() {
        return rasters;
    }

    public void fail(String message) {
        status = "failed";
        error = message;
    }

    public String status() {
        return status;
    }

    public void seconds(double s) {
        seconds = s;
    }

    /** Collects statistics for every table of the schema (sorted by name). */
    public void collectTables(StageContext ctx) throws SQLException {
        tables.clear();
        Db db = ctx.db();
        List<Map<String, Object>> names = db.query("SELECT table_name FROM information_schema.tables "
                + "WHERE table_schema = ? AND table_type = 'BASE TABLE' ORDER BY table_name", schema);
        for (Map<String, Object> n : names) {
            String table = (String) n.get("table_name");
            Map<String, Object> t = new LinkedHashMap<>();
            t.put("name", table);
            String qualified = Db.ident(schema) + "." + Db.ident(table);
            t.put("rows", db.count("SELECT count(*) FROM " + qualified));
            List<Map<String, Object>> geomCols = db.query("SELECT f_geometry_column AS col, srid, type "
                    + "FROM geometry_columns WHERE f_table_schema = ? AND f_table_name = ? ORDER BY 1", schema, table);
            List<Map<String, Object>> geoms = new ArrayList<>();
            for (Map<String, Object> gc : geomCols) {
                String col = Db.ident((String) gc.get("col"));
                Map<String, Object> s = db.one("SELECT count(*) FILTER (WHERE " + col + " IS NULL) AS nulls, "
                        + "count(*) FILTER (WHERE " + col + " IS NOT NULL AND NOT ST_IsValid(" + col + ")) AS invalid, "
                        + "count(*) FILTER (WHERE " + col + " IS NOT NULL AND ST_IsEmpty(" + col + ")) AS empty, "
                        + "count(DISTINCT ST_SRID(" + col + ")) AS srids, min(ST_SRID(" + col + ")) AS srid, "
                        + "count(*) FILTER (WHERE " + col + " IS NOT NULL AND NOT ST_Intersects(" + col + ", "
                        + ctx.stagingEnvelopeSql() + ")) AS outside, "
                        + "ST_XMin(ST_Extent(" + col + ")) AS xmin, ST_YMin(ST_Extent(" + col + ")) AS ymin, "
                        + "ST_XMax(ST_Extent(" + col + ")) AS xmax, ST_YMax(ST_Extent(" + col + ")) AS ymax, "
                        + "string_agg(DISTINCT GeometryType(" + col + "), ',') AS types FROM " + qualified);
                Map<String, Object> g = new LinkedHashMap<>();
                g.put("column", gc.get("col"));
                g.put("declaredSrid", gc.get("srid"));
                g.put("declaredType", gc.get("type"));
                g.put("types", s.get("types"));
                int srid = s.get("srid") == null ? 0 : ((Number) s.get("srid")).intValue();
                boolean crsOk = ((Number) gc.get("srid")).intValue() == StageContext.SRID
                        && (s.get("srid") == null || srid == StageContext.SRID && ((Number) s.get("srids")).intValue() == 1);
                g.put("crsOk", crsOk);
                g.put("nullGeoms", s.get("nulls"));
                g.put("emptyGeoms", s.get("empty"));
                g.put("invalidGeoms", s.get("invalid"));
                g.put("outsideStagingBbox", s.get("outside"));
                if (s.get("xmin") != null) {
                    g.put("extent", List.of(round(s.get("xmin")), round(s.get("ymin")), round(s.get("xmax")),
                            round(s.get("ymax"))));
                }
                if (!crsOk) {
                    warn(table + "." + gc.get("col") + ": CRS is not EPSG:3035");
                }
                if (((Number) s.get("invalid")).longValue() > 0) {
                    warn(table + "." + gc.get("col") + ": " + s.get("invalid") + " invalid geometries");
                }
                geoms.add(g);
            }
            if (!geoms.isEmpty()) {
                t.put("geometry", geoms.size() == 1 ? geoms.getFirst() : geoms);
            }
            tables.add(t);
        }
    }

    private static double round(Object v) {
        return Math.round(((Number) v).doubleValue() * 10) / 10.0;
    }

    public Map<String, Object> toMap() {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("source", source);
        m.put("schema", schema);
        m.put("status", status);
        m.put("seconds", Math.round(seconds * 10) / 10.0);
        if (error != null) {
            m.put("error", error);
        }
        m.put("tables", tables);
        if (!rasters.isEmpty()) {
            m.put("rasters", rasters);
        }
        m.put("checks", checks);
        m.put("warnings", warnings);
        return m;
    }
}
