package dev.atlas4x.cli.publish;

import dev.atlas4x.cli.facts.FactsSchema;
import dev.atlas4x.cli.stage.Db;

/** The two polygon LODs, serialized in byte order by the OSM name. */
public final class LakeShapeData {
    private LakeShapeData() {
    }

    public static String read(Db db, String schema, String rulesetId) throws Exception {
        FactsSchema.check(schema);
        if (!db.tableExists(schema, "derived_lake_shape")) {
            throw new IllegalStateException("no derived lake shapes in " + schema + ": run atlas derive again");
        }
        return db.scalar("""
                SELECT coalesce(json_agg(json_build_object(
                    'name', name, 'areaKm2', area_km2,
                    'label', ST_AsGeoJSON(label, 8, 0)::json -> 'coordinates',
                    'waterTiles', water_tiles,
                    'overview', ST_AsGeoJSON(overview, 2, 0)::json -> 'coordinates',
                    'detail', ST_AsGeoJSON(detail, 2, 0)::json -> 'coordinates')
                    ORDER BY name COLLATE "C")::text, '[]')
                FROM %s.derived_lake_shape WHERE ruleset_id = ?
                """.formatted(schema), rulesetId) + "\n";
    }
}
