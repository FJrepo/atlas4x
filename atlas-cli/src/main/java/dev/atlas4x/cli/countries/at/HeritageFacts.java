package dev.atlas4x.cli.countries.at;

import dev.atlas4x.cli.reconcile.ReconcileContext;
import dev.atlas4x.cli.reconcile.TileIndex;
import dev.atlas4x.cli.reconcile.Allocations;
import dev.atlas4x.cli.facts.VisitorMetrics;
import java.io.StringReader;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

final class HeritageFacts {

    private HeritageFacts() {
    }

    static void monuments(ReconcileContext ctx, TileIndex tiles) throws Exception {
        var db = ctx.db();
        // The two cross-Land listings repeat one object in multiple files. Each object contributes
        // once to the national tile count and once to each municipality explicitly listed for it.
        db.exec(ctx.sql("""
                CREATE TABLE {s}.monument_municipality AS
                SELECT DISTINCT b.heris, k.gkz
                FROM stg_bda_monuments_2026.listing b
                CROSS JOIN LATERAL regexp_matches(b.cadastral, '(?:^|, *)[ ]*([0-9]{5}) ', 'g') code
                JOIN stg_bev_boundaries.cadastral_community k ON k.kg_nr = code[1]
                WHERE b.municipality <> ''
                UNION
                SELECT DISTINCT b.heris, m.gkz FROM stg_bda_monuments_2026.listing b
                JOIN stg_bev_boundaries.municipality m ON m.name = b.municipality
                WHERE m.state_name = CASE b.land WHEN 'burgenland' THEN 'Burgenland' WHEN 'kaernten' THEN 'Kärnten'
                    WHEN 'niederoesterreich' THEN 'Niederösterreich' WHEN 'oberoesterreich' THEN 'Oberösterreich'
                    WHEN 'salzburg' THEN 'Salzburg' WHEN 'steiermark' THEN 'Steiermark' WHEN 'tirol' THEN 'Tirol'
                    WHEN 'vorarlberg' THEN 'Vorarlberg' WHEN 'wien' THEN 'Wien' END;
                CREATE INDEX ON {s}.monument_municipality (heris);
                CREATE TABLE {s}.monument_match AS
                WITH candidates AS (
                    SELECT id, count(*) AS n, (array_agg(geom))[1] AS geom
                    FROM stg_wikidata_heritage_at.heris GROUP BY id
                ), verified AS (
                    SELECT DISTINCT m.heris
                    FROM {s}.monument_municipality m
                    JOIN candidates c ON c.id = m.heris AND c.n = 1
                    JOIN stg_bev_boundaries.municipality u USING (gkz)
                    WHERE ST_Covers(u.geom, c.geom)
                )
                SELECT b.heris, CASE WHEN v.heris IS NOT NULL THEN c.geom END AS geom,
                       CASE WHEN c.id IS NULL THEN 'no_point'
                            WHEN c.n <> 1 THEN 'ambiguous'
                            WHEN v.heris IS NULL THEN 'municipality_mismatch'
                            ELSE 'matched' END AS outcome
                FROM (SELECT DISTINCT heris FROM stg_bda_monuments_2026.listing) b
                LEFT JOIN candidates c ON c.id = b.heris LEFT JOIN verified v ON v.heris = b.heris;
                CREATE UNIQUE INDEX ON {s}.monument_match (heris);
                CREATE TABLE {s}.heritage_unit_metric AS
                SELECT u.id AS unit_id, 'heritage.monuments' AS metric_id, count(m.heris) AS value
                FROM {s}.admin_unit u LEFT JOIN {s}.monument_municipality m ON m.gkz = u.code
                WHERE u.iso = 'AT' AND u.level = 'municipality' GROUP BY u.id;
                """));
        Map<Integer, Integer> counts = new HashMap<>();
        for (var row : db.query(ctx.sql("""
                SELECT heris, ST_X(geom) AS x, ST_Y(geom) AS y FROM {s}.monument_match WHERE geom IS NOT NULL
                """))) {
            int tile = tiles.indexAt(number(row, "x"), number(row, "y"));
            if (tile < 0) {
                throw new IllegalStateException("Verified Austrian monument outside the release: " + row.get("heris"));
            }
            counts.merge(tile, 1, Integer::sum);
        }
        StringBuilder copy = new StringBuilder();
        Set<Integer> austria = new HashSet<>();
        for (var row : db.query(ctx.sql("SELECT DISTINCT tile_idx FROM {s}.fragment WHERE iso = 'AT'"))) {
            austria.add(((Number) row.get("tile_idx")).intValue());
        }
        for (int i = 0; i < tiles.size(); i++) {
            boolean covered = austria.contains(i) || counts.containsKey(i);
            copy.append(Allocations.row(i, VisitorMetrics.MONUMENTS, covered ? counts.getOrDefault(i, 0) : null,
                    covered ? null : "outside"));
        }
        db.copyIn(ctx.schema() + ".tile_metric (tile_idx, metric_id, value, status)",
                "(FORMAT text)", new StringReader(copy.toString()));
        ctx.check("bdaMatches", db.query(ctx.sql("""
                WITH totals AS (
                    SELECT land, heris FROM stg_bda_monuments_2026.listing
                    UNION ALL SELECT 'unique-national', heris FROM {s}.monument_match
                )
                SELECT b.land, count(*) AS listed,
                       count(*) FILTER (WHERE m.outcome = 'matched') AS matched,
                       count(*) FILTER (WHERE m.outcome = 'no_point') AS no_point,
                       count(*) FILTER (WHERE m.outcome = 'ambiguous') AS ambiguous,
                       count(*) FILTER (WHERE m.outcome = 'municipality_mismatch') AS municipality_mismatch,
                       count(*) FILTER (WHERE m.geom IS NULL AND located.heris IS NOT NULL) AS municipality_only,
                       count(*) FILTER (WHERE located.heris IS NULL) AS unlocated
                FROM totals b JOIN {s}.monument_match m USING (heris)
                LEFT JOIN (SELECT DISTINCT heris FROM {s}.monument_municipality) located USING (heris)
                GROUP BY b.land ORDER BY b.land COLLATE "C"
                """)));
    }

    static void unesco(ReconcileContext ctx, TileIndex tiles) throws Exception {
        var db = ctx.db();
        db.exec(ctx.sql("""
                CREATE TABLE {s}.unesco_feature (id text PRIMARY KEY, qid text NOT NULL UNIQUE,
                    tile_idx int NOT NULL, de text NOT NULL, en text NOT NULL,
                    x double precision NOT NULL, y double precision NOT NULL)
                """));
        var rows = db.query("""
                SELECT u.id, u.qid, u.de, u.en, ST_X(u.geom) AS x, ST_Y(u.geom) AS y,
                       EXISTS (SELECT 1 FROM stg_bev_boundaries.state a WHERE ST_Covers(a.geom, u.geom)) AS within_at
                FROM stg_wikidata_heritage_at.unesco u ORDER BY u.id COLLATE "C"
                """);
        var properties = new HashSet<String>();
        for (var row : rows) {
            double x = number(row, "x");
            double y = number(row, "y");
            int tile = tiles.indexAt(x, y);
            String id = (String) row.get("id");
            if (tile < 0 || !Boolean.TRUE.equals(row.get("within_at"))
                    || ((String) row.get("de")).isBlank() || ((String) row.get("en")).isBlank()) {
                throw new IllegalStateException("Invalid Austrian UNESCO component " + row);
            }
            properties.add(id.replaceFirst("[^0-9].*$", ""));
            db.update(ctx.sql("INSERT INTO {s}.unesco_feature VALUES (?, ?, ?, ?, ?, ?, ?)"),
                    id, row.get("qid"), tile, row.get("de"), row.get("en"), x, y);
        }
        if (!properties.equals(Set.of("772", "784", "785", "786", "806", "931", "970", "1033",
                "1133", "1363", "1608", "1613"))) {
            throw new IllegalStateException("UNESCO snapshot must represent the 12 Austrian properties: " + properties);
        }
        ctx.check("unescoComponents", db.query(ctx.sql("""
                SELECT substring(id FROM '^[0-9]+') AS property, count(*) AS components,
                       array_agg(id ORDER BY id COLLATE "C") AS ids
                FROM {s}.unesco_feature GROUP BY 1 ORDER BY 1
                """)));
    }

    private static double number(Map<String, Object> row, String key) {
        return ((Number) row.get(key)).doubleValue();
    }
}
