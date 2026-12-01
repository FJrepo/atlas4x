package dev.atlas4x.cli.countries.at;

import dev.atlas4x.cli.reconcile.ReconcileContext;
import dev.atlas4x.cli.reconcile.EnviRaster;
import dev.atlas4x.cli.facts.EnvironmentMetrics;
import java.io.StringReader;
import java.lang.foreign.Arena;
import java.util.Map;
import java.util.Objects;

/** Austrian tile and municipality measurements on the same equal-area grid. */
final class EnvironmentalFacts {

    private static final double MIN_VALID_SHARE = 0.5;
    // UBA's national Europaschutzgebiete figure (2026 table for 2025). The compilation and BEV use different outlines.
    private static final double UBA_NATURA_KM2 = 12_896.97;
    private static final double NATURA_AREA_TOLERANCE = 0.001;

    private EnvironmentalFacts() {
    }

    static void run(ReconcileContext ctx, boolean parks, boolean natura, boolean climate) throws Exception {
        ctx.db().exec(ctx.sql("""
                CREATE TABLE {s}.environment_unit_metric (
                    unit_id text NOT NULL, metric_id text NOT NULL, value double precision,
                    PRIMARY KEY (unit_id, metric_id)
                );
                CREATE UNLOGGED TABLE {s}.environment_zone AS
                WITH tile_zone AS (
                    SELECT tile_idx, ST_Union(geom ORDER BY unit_id COLLATE "C") AS geom
                    FROM {s}.fragment WHERE iso = 'AT' GROUP BY tile_idx
                ), zone AS (
                    SELECT tile_idx::text AS id, tile_idx, geom FROM tile_zone
                    UNION ALL
                    SELECT u.id, NULL, u.geom FROM {s}.admin_unit u
                    WHERE u.iso = 'AT' AND u.level = 'municipality'
                      AND EXISTS (SELECT 1 FROM {s}.fragment f WHERE f.unit_id = u.id)
                )
                SELECT *, ST_Area(geom)::numeric AS area FROM zone;
                ALTER TABLE {s}.environment_zone ADD PRIMARY KEY (id);
                CREATE UNLOGGED TABLE {s}.environment_piece AS
                SELECT z.id, ST_Subdivide(p.geom, 256) AS geom
                FROM {s}.environment_zone z CROSS JOIN LATERAL ST_Dump(z.geom) p;
                CREATE INDEX ON {s}.environment_piece USING gist (geom);
                ANALYZE {s}.environment_piece;
                """));
        if (parks) {
            ctx.check("nationalParks", protectedShare(ctx, EnvironmentMetrics.PARKS, "stg_at_national_parks.park_cover"));
        }
        if (natura) {
            var coverage = protectedShare(ctx, EnvironmentMetrics.NATURA_2000, Natura2000Stager.SCHEMA + ".natura_cover");
            double km2 = ((Number) coverage.get("covered_km2")).doubleValue();
            double deviation = Math.abs(km2 - UBA_NATURA_KM2) / UBA_NATURA_KM2;
            ctx.check("natura2000", Map.of("coverage", coverage, "referenceKm2", UBA_NATURA_KM2,
                    "relativeDeviation", deviation, "relativeTolerance", NATURA_AREA_TOLERANCE));
            if (ctx.world().id().equals("at") && deviation > NATURA_AREA_TOLERANCE) {
                throw new IllegalStateException("Austrian Natura 2000 area %.3f km² differs from the UBA figure %.2f km² "
                        .formatted(km2, UBA_NATURA_KM2) + "by more than 0.1%");
            }
        }
        if (climate) {
            climate(ctx);
        }
        ctx.db().exec(ctx.sql("DROP TABLE {s}.environment_piece, {s}.environment_zone"));
    }

    private static Map<String, Object> protectedShare(ReconcileContext ctx, String metric, String cover)
            throws Exception {
        ctx.db().exec(ctx.sql("""
                CREATE UNLOGGED TABLE {s}.protected_overlap AS
                SELECT z.id, sum(ST_Area(ST_Intersection(z.geom, p.geom))::numeric) AS area
                FROM {s}.environment_piece z JOIN %s p ON ST_Intersects(z.geom, p.geom)
                GROUP BY z.id;
                """.formatted(cover)));
        long impossible = ctx.db().count(ctx.sql("""
                SELECT count(*) FROM {s}.protected_overlap p JOIN {s}.environment_zone z USING (id)
                WHERE p.area > z.area + 0.01
                """));
        if (impossible != 0) {
            throw new IllegalStateException(metric + " union exceeds the area of " + impossible + " zones");
        }
        String values = """
                SELECT z.id, z.tile_idx,
                       CASE WHEN z.area > 0 THEN least(1, coalesce(p.area, 0) / z.area) END AS value
                FROM {s}.environment_zone z LEFT JOIN {s}.protected_overlap p USING (id)
                """;
        write(ctx, metric, values);
        var summary = ctx.db().one(ctx.sql("""
                SELECT count(*) FILTER (WHERE p.area > 0) AS tiles,
                       round(coalesce(sum(p.area), 0) / 1e6, 3) AS covered_km2
                FROM {s}.protected_overlap p JOIN {s}.environment_zone z USING (id) WHERE z.tile_idx IS NOT NULL
                """));
        ctx.db().exec(ctx.sql("DROP TABLE {s}.protected_overlap"));
        return summary;
    }

    private static void climate(ReconcileContext ctx) throws Exception {
        ctx.db().exec(ctx.sql("""
                CREATE UNLOGGED TABLE {s}.climate_pixel_values (x int, y int, tm real, rr real, sa real)
                """));
        loadClimateRasters(ctx);
        ctx.db().exec(ctx.sql("""
                CREATE UNLOGGED TABLE {s}.climate_cell AS
                SELECT tm, rr, sa, ST_MakeEnvelope(x, y, x + 1000, y + 1000, 3035) AS geom
                FROM {s}.climate_pixel_values;
                DROP TABLE {s}.climate_pixel_values;
                CREATE INDEX ON {s}.climate_cell USING gist (geom);
                ANALYZE {s}.climate_cell;
                CREATE UNLOGGED TABLE {s}.climate_overlap AS
                WITH pieces AS MATERIALIZED (
                    SELECT z.id, c.tm, c.rr, c.sa,
                           ST_Area(ST_Intersection(z.geom, c.geom))::numeric AS area
                    FROM {s}.environment_piece z JOIN {s}.climate_cell c ON ST_Intersects(z.geom, c.geom)
                )
                SELECT id, sum(area) FILTER (WHERE tm IS NOT NULL) AS tm_area, sum(area * tm::numeric) AS tm_total,
                           sum(area) FILTER (WHERE rr IS NOT NULL) AS rr_area, sum(area * rr::numeric) AS rr_total,
                           sum(area) FILTER (WHERE sa IS NOT NULL) AS sa_area, sum(area * sa::numeric) AS sa_total
                FROM pieces WHERE area > 0 GROUP BY id;
                DROP TABLE {s}.climate_cell;
                """));
        for (var metric : AustrianEnvironmentMetrics.CLIMATE) {
            String field = metric.variable().field().toLowerCase(java.util.Locale.ROOT);
            String values = """
                    SELECT z.id, z.tile_idx,
                           CASE WHEN p.%1$s_area >= z.area * %2$s
                                THEN p.%1$s_total / nullif(p.%1$s_area, 0) END AS value
                    FROM {s}.environment_zone z LEFT JOIN {s}.climate_overlap p USING (id)
                    """.formatted(field, MIN_VALID_SHARE);
            write(ctx, metric.id(), values);
            ctx.check(metric.id(), ctx.db().one(ctx.sql("""
                    SELECT count(*) FILTER (WHERE m.value IS NOT NULL) AS tiles,
                           round(min(m.value)::numeric, 2) AS min,
                           round(max(m.value)::numeric, 2) AS max,
                           round(sum(p.%1$s_total) / nullif(sum(p.%1$s_area), 0), 2) AS national_mean,
                           round(sum(p.%1$s_area) / sum(z.area) * 100, 3) AS valid_area_percent
                    FROM {s}.environment_zone z LEFT JOIN {s}.climate_overlap p USING (id)
                    JOIN {s}.tile_metric m USING (tile_idx)
                    WHERE m.metric_id = ?
                    """.formatted(field)), metric.id()));
        }
        ctx.db().exec(ctx.sql("DROP TABLE {s}.climate_overlap"));
    }

    private static void loadClimateRasters(ReconcileContext ctx) throws Exception {
        var rasters = new EnviRaster[AustrianEnvironmentMetrics.CLIMATE.size()];
        for (int i = 0; i < rasters.length; i++) {
            String name = AustrianEnvironmentMetrics.CLIMATE.get(i).variable().raster();
            Object path = ctx.db().scalar("SELECT path FROM " + SpartacusStager.SCHEMA
                    + ".raster_product WHERE name = ?", name);
            rasters[i] = EnviRaster.export(ctx.tools(), Objects.requireNonNull(path, name).toString(),
                    ctx.workDir().resolve(name + ".bin"), "Float32");
        }
        var grid = rasters[0];
        if (grid.pixelX() != 1000 || grid.pixelY() != -1000 || grid.originX() % 1000 != 0 || grid.originY() % 1000 != 0
                || !grid.sameGrid(rasters[1]) || !grid.sameGrid(rasters[2])) {
            throw new IllegalStateException("SPARTACUS rasters must share the aligned 1 km lattice");
        }
        try (var arena = Arena.ofConfined()) {
            var temperature = rasters[0].window(arena, 0, grid.height());
            var precipitation = rasters[1].window(arena, 0, grid.height());
            var sunshine = rasters[2].window(arena, 0, grid.height());
            var rows = new StringBuilder();
            for (int row = 0; row < grid.height(); row++) {
                int y = (int) (grid.centreY(row) - 500);
                for (int col = 0; col < grid.width(); col++) {
                    double tm = temperature.get(col, row);
                    double rr = precipitation.get(col, row);
                    double sa = sunshine.get(col, row);
                    if (!(Double.isFinite(tm) || Double.isFinite(rr) || Double.isFinite(sa))) {
                        continue;
                    }
                    rows.append((int) (grid.centreX(col) - 500)).append('\t').append(y).append('\t')
                            .append(cell(tm)).append('\t').append(cell(rr)).append('\t').append(cell(sa)).append('\n');
                }
            }
            ctx.db().copyIn(ctx.schema() + ".climate_pixel_values", "(FORMAT text)", new StringReader(rows.toString()));
        }
    }

    private static String cell(double value) {
        return Double.isFinite(value) ? Float.toString((float) value) : "\\N";
    }

    private static void write(ReconcileContext ctx, String id, String values) throws Exception {
        ctx.db().update(ctx.sql("""
                INSERT INTO {s}.tile_metric (tile_idx, metric_id, value, status)
                WITH v AS (VALUES_SQL)
                SELECT t.idx, ?, v.value,
                       CASE WHEN v.id IS NULL THEN 'outside' WHEN v.value IS NULL THEN 'missing' END
                FROM {s}.tile t LEFT JOIN v ON v.tile_idx = t.idx
                """.replace("VALUES_SQL", values)), id);
        ctx.db().update(ctx.sql("""
                INSERT INTO {s}.environment_unit_metric
                SELECT v.id, ?, v.value FROM (VALUES_SQL) v WHERE v.tile_idx IS NULL
                """.replace("VALUES_SQL", values)), id);
    }
}
