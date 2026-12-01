package dev.atlas4x.cli.countries.at;

import dev.atlas4x.cli.reconcile.ReconcileContext;
import dev.atlas4x.cli.stage.Db;
import java.sql.SQLException;
import java.util.HashMap;
import java.util.Map;
import dev.atlas4x.cli.countries.at.TourismStager.Season;

final class TourismFacts {

    private TourismFacts() {
    }

    static Map<String, Map<String, String>> municipalInputGaps(Db db, String schema) throws SQLException {
        if (!db.tableExists(schema, "tourism_member")) {
            return Map.of();
        }
        Map<String, Map<String, String>> gaps = new HashMap<>();
        var seasons = TourismStager.SEASONS.stream().map(Season::nights).toArray(String[]::new);
        for (var row : db.query("""
                SELECT m.unit_id, CASE WHEN bool_or(o.status = 'suppressed') THEN 'suppressed' ELSE 'missing' END AS status
                FROM %1$s.tourism_member m LEFT JOIN %1$s.observation o
                  ON o.zone_id = m.zone_id AND o.metric_id = ANY (?::text[])
                GROUP BY m.unit_id HAVING count(o.value) = 0
                """.formatted(schema), (Object) seasons)) {
            Map<String, String> byMetric = new HashMap<>();
            for (String season : seasons) {
                byMetric.put(season, (String) row.get("status"));
            }
            gaps.put((String) row.get("unit_id"), byMetric);
        }
        return gaps;
    }

    static void prepareZones(ReconcileContext ctx) throws SQLException {
        ctx.db().exec(ctx.sql("""
                CREATE TABLE {s}.tourism_unit_metric (unit_id text, metric_id text, value double precision,
                    PRIMARY KEY (unit_id, metric_id));
                CREATE TABLE {s}.tourism_member AS
                SELECT code AS gkz, id AS unit_id,
                       CASE WHEN code IN (%s) THEN '%s' ELSE id END AS zone_id,
                       ST_Area(geom) AS area
                FROM {s}.admin_unit WHERE iso = 'AT' AND level = 'municipality';
                ALTER TABLE {s}.tourism_member ADD PRIMARY KEY (unit_id);
                CREATE TABLE {s}.tourism_zone AS
                SELECT m.zone_id, sum(m.area ORDER BY m.unit_id) AS area,
                       sum(r.built_in_raster + coalesce(r.built_in_raster / nullif(r.cells * 10000.0, 0)
                           * greatest(m.area - ST_Area(ST_Intersection(u.geom, {env})), 0), 0)
                           ORDER BY m.unit_id) AS built,
                       CASE WHEN count(p.value) = count(*)
                            THEN sum(p.value ORDER BY m.unit_id) END AS residents
                FROM {s}.tourism_member m LEFT JOIN {s}.observation p
                    ON p.zone_id = m.unit_id AND p.metric_id = 'pop.total'
                JOIN {s}.unit_raster r USING (unit_id)
                JOIN {s}.admin_unit u ON u.id = m.unit_id
                GROUP BY m.zone_id;
                ALTER TABLE {s}.tourism_zone ADD PRIMARY KEY (zone_id);
                """.formatted(TourismStager.OBERTAUERN_MEMBERS, TourismStager.OBERTAUERN_ZONE)
                .replace("{env}", ctx.stagingEnvelopeSql())));
    }

    static void run(ReconcileContext ctx) throws Exception {
        var db = ctx.db();
        prepareZones(ctx);
        db.exec(ctx.sql("""
                CREATE TABLE {s}.tourism_unbuilt_water AS
                SELECT m.unit_id, m.zone_id,
                       ST_Union(ST_Intersection(u.geom, w.geom) ORDER BY w.osm_key) AS geom
                FROM {s}.tourism_zone z JOIN {s}.tourism_member m USING (zone_id)
                JOIN {s}.admin_unit u ON u.id = m.unit_id
                JOIN stg_osm.water w ON ST_Intersects(u.geom, w.geom)
                WHERE z.built = 0 GROUP BY m.unit_id, m.zone_id;
                ALTER TABLE {s}.tourism_unbuilt_water ADD PRIMARY KEY (unit_id);
                UPDATE {s}.tourism_zone z SET area = greatest(0, z.area - w.area)
                FROM (SELECT zone_id, sum(ST_Area(geom) ORDER BY unit_id) AS area
                      FROM {s}.tourism_unbuilt_water GROUP BY zone_id) w WHERE w.zone_id = z.zone_id;
                """));
        for (Season season : TourismStager.SEASONS) {
            insertObservations(ctx, season, "stg_statat_tourism_municipal.season");
            db.update(ctx.sql("""
                    INSERT INTO {s}.tourism_unit_metric (unit_id, metric_id, value)
                    SELECT n.zone_id, v.metric, v.value
                    FROM {s}.observation n JOIN {s}.tourism_member m ON m.unit_id = n.zone_id
                    LEFT JOIN {s}.observation p
                      ON p.zone_id = n.zone_id AND p.metric_id = 'pop.total'
                    CROSS JOIN LATERAL (VALUES (?::text, n.value),
                                               (?::text, n.value / nullif(p.value, 0))) v(metric, value)
                    WHERE n.metric_id = ?
                    """), season.nights(), season.intensity(), season.nights());
            allocate(ctx, season);
            tiles(ctx, season);
            var conservation = db.one(ctx.sql("""
                    SELECT count(*) FILTER (WHERE o.value IS NOT NULL) AS reporting,
                           count(*) FILTER (WHERE o.value IS NULL) AS missing,
                           sum(o.value::numeric) AS nights,
                           count(*) FILTER (WHERE o.value IS NOT NULL AND (a.total IS NULL
                               OR abs(a.total - o.value) > 1e-9 * greatest(1, o.value))) AS mismatches
                    FROM {s}.observation o LEFT JOIN LATERAL (
                        SELECT sum(value ORDER BY tile_idx, unit_id) AS total FROM {s}.allocation
                        WHERE metric_id = o.metric_id AND zone_id = o.zone_id
                    ) a ON true WHERE o.metric_id = ?
                    """), season.nights());
            if (((Number) conservation.get("mismatches")).longValue() != 0) {
                throw new IllegalStateException("Tourism allocations do not conserve " + season.nights() + ": "
                        + conservation);
            }
            ctx.check(season.nights(), conservation);
        }
    }

    static void insertObservations(ReconcileContext ctx, Season season, String sourceTable) throws SQLException {
        ctx.db().update(ctx.sql("""
                INSERT INTO {s}.observation (metric_id, zone_id, value, status, source, period)
                SELECT ?, CASE WHEN s.gkz IN (%s) THEN '%s'
                               ELSE coalesce(m.zone_id, 'AT:gem:2026:' || s.gkz) END, max(s.nights),
                       CASE WHEN max(s.nights) IS NULL THEN 'missing' END, ?, ?
                FROM %s s LEFT JOIN {s}.tourism_member m USING (gkz)
                WHERE asset = ? GROUP BY 2
                """.formatted(TourismStager.OBERTAUERN_MEMBERS, TourismStager.OBERTAUERN_ZONE, sourceTable)),
                season.nights(), TourismStager.SOURCE, season.period(), season.asset());
    }

    static void allocate(ReconcileContext ctx, Season season) throws SQLException {
        ctx.db().update(ctx.sql("""
                INSERT INTO {s}.allocation (metric_id, zone_id, unit_id, tile_idx, method, weight, value)
                WITH fragments AS (
                    SELECT m.zone_id, f.unit_id, f.tile_idx, f.built_weight AS built,
                           f.area_m2 * greatest(0, 1 - coalesce(
                               ST_Area(ST_Intersection(f.geom, w.geom)) / ST_Area(f.geom), 0)) AS land
                    FROM {s}.fragment f JOIN {s}.tourism_member m ON m.unit_id = f.unit_id
                    LEFT JOIN {s}.tourism_unbuilt_water w ON w.unit_id = f.unit_id
                ), on_map AS (
                    SELECT zone_id, sum(land ORDER BY unit_id, tile_idx) AS area,
                           sum(built ORDER BY unit_id, tile_idx) AS built
                    FROM fragments GROUP BY zone_id
                ), totals AS (
                    SELECT z.zone_id, greatest(z.built, a.built) > 0 AS by_built,
                           greatest(z.built, a.built) AS built_total, greatest(z.area, a.area) AS area_total,
                           coalesce(a.built, 0) AS built_on_map, coalesce(a.area, 0) AS area_on_map
                    FROM {s}.tourism_zone z LEFT JOIN on_map a USING (zone_id)
                ), weights AS (
                    SELECT o.zone_id, f.unit_id, f.tile_idx, o.value,
                           CASE WHEN t.by_built THEN f.built / t.built_total
                                WHEN t.area_total > 0 THEN f.land / t.area_total
                                ELSE 0 END AS share, t.by_built
                    FROM {s}.observation o JOIN fragments f ON f.zone_id = o.zone_id
                    JOIN totals t ON t.zone_id = o.zone_id
                    WHERE o.metric_id = ? AND o.value IS NOT NULL
                    UNION ALL
                    SELECT o.zone_id, o.zone_id, NULL, o.value,
                           CASE WHEN t.by_built THEN 1 - t.built_on_map / t.built_total
                                WHEN t.area_total > 0 THEN 1 - t.area_on_map / t.area_total
                                ELSE 1.0 END, t.by_built
                    FROM {s}.observation o LEFT JOIN totals t ON t.zone_id = o.zone_id
                    WHERE o.metric_id = ? AND o.value IS NOT NULL
                )
                SELECT ?, zone_id, unit_id, tile_idx,
                       CASE WHEN by_built THEN 'reporting-zone-built' ELSE 'reporting-zone-area' END,
                       share, value * share
                FROM weights
                """), season.nights(), season.nights(), season.nights());
    }

    private static void tiles(ReconcileContext ctx, Season season) throws Exception {
        ctx.db().update(ctx.sql("""
                INSERT INTO {s}.tile_metric (tile_idx, metric_id, value, status)
                WITH amounts AS (
                    SELECT a.tile_idx, sum(a.value ORDER BY a.zone_id, a.unit_id) AS nights,
                           CASE WHEN count(*) FILTER (WHERE z.residents IS NULL AND a.weight > 0) = 0
                                THEN sum(z.residents * a.weight ORDER BY a.zone_id, a.unit_id) END AS residents
                    FROM {s}.allocation a LEFT JOIN {s}.tourism_zone z ON z.zone_id = a.zone_id
                    WHERE a.metric_id = ? AND a.tile_idx IS NOT NULL GROUP BY a.tile_idx
                )
                SELECT t.idx, v.metric, v.value,
                       CASE WHEN v.value IS NOT NULL THEN NULL
                            WHEN EXISTS (SELECT 1 FROM {s}.fragment f WHERE f.tile_idx = t.idx AND f.iso = 'AT')
                                THEN 'missing'
                            ELSE 'outside' END
                FROM {s}.tile t LEFT JOIN amounts a ON a.tile_idx = t.idx
                CROSS JOIN LATERAL (VALUES (?::text, a.nights),
                                           (?::text, a.nights / nullif(a.residents, 0))) v(metric, value)
                """), season.nights(), season.nights(), season.intensity());
    }
}
