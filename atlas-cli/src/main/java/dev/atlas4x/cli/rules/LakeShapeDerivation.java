package dev.atlas4x.cli.rules;

/** Presentation geometry for the same named lake components as the connected-area rule. */
final class LakeShapeDerivation {
    private LakeShapeDerivation() {
    }

    static void append(StringBuilder sql, String schema, String rulesetId) {
        // Retain the water-classified fragments of each selected lake as well as its land features.
        // Snap to centimetres before dissolving to close seams between separately intersected hexes.
        sql.append("""
                , selected AS (
                    SELECT DISTINCT a.name, a.component
                    FROM lake_areas a JOIN land_features l USING (name, tile_idx)
                ), lakes AS (
                    SELECT a.name, sum(a.area_km2::numeric) AS area,
                           coalesce(array_agg(a.tile_idx ORDER BY a.tile_idx) FILTER (WHERE t.code = 'water'),
                               ARRAY[]::int[]) AS water_tiles,
                           ST_Union(ST_ReducePrecision(a.geom, 0.01), 0.01 ORDER BY a.tile_idx) AS geom
                    FROM lake_areas a JOIN selected s USING (name, component)
                    JOIN %1$s.derived_tile_metric t ON t.tile_idx = a.tile_idx AND t.ruleset_id = %2$s
                        AND t.metric_id = 'terrain.class'
                    GROUP BY a.name
                ), lods AS (
                    SELECT name, area, water_tiles,
                           ST_Multi(ST_Normalize(ST_ReducePrecision(
                               ST_SimplifyPreserveTopology(geom, 150), 0.01))) AS overview,
                           ST_Multi(ST_Normalize(ST_ReducePrecision(
                               ST_SimplifyPreserveTopology(geom, 20), 0.01))) AS detail
                    FROM lakes
                )
                INSERT INTO %1$s.derived_lake_shape (ruleset_id, name, area_km2, label, water_tiles, overview, detail)
                SELECT %2$s, name, round(area, 3), ST_PointOnSurface(main.geom), water_tiles, overview, detail
                FROM lods CROSS JOIN LATERAL (
                    SELECT geom FROM ST_Dump(detail) ORDER BY ST_Area(geom) DESC, path LIMIT 1
                ) main;
                """.formatted(schema, rulesetId));
    }
}
