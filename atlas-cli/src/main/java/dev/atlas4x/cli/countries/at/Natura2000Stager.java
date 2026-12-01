package dev.atlas4x.cli.countries.at;

import dev.atlas4x.cli.stage.SourceReport;
import dev.atlas4x.cli.stage.SourceStager;
import dev.atlas4x.cli.stage.StageContext;
import java.util.List;

/** The Austrian Environment Agency compilation of both Natura 2000 directives, reference date 2025-12-31. */
public final class Natura2000Stager implements SourceStager {

    public static final String SOURCE = "at-natura-2000";
    static final String SCHEMA = StageContext.schemaFor(SOURCE);

    @Override
    public String source() {
        return SOURCE;
    }

    @Override
    public void stage(StageContext ctx, SourceReport report) throws Exception {
        String s = report.schema();
        var archive = ctx.rawFiles(SOURCE, "official-protected-areas").getFirst();
        String gpkg = "/vsizip/" + archive + "/SG_AT_2026_v_April.gpkg";
        var fields = List.of("-select", "BL,SG_NAME,NATURA2000_CODE", "-nlt", "PROMOTE_TO_MULTI");
        ctx.ogrScratchToPostgis(gpkg, "ESG_FFH_AT_2026", s, "habitats_raw", fields);
        ctx.ogrScratchToPostgis(gpkg, "ESG_VSR_AT_2026", s, "birds_raw", fields);
        ctx.db().exec("""
                CREATE TABLE %1$s.site AS
                WITH raw AS (
                    SELECT 'habitats' AS directive, * FROM %1$s.habitats_raw
                    UNION ALL
                    SELECT 'birds' AS directive, * FROM %1$s.birds_raw
                ), checked AS MATERIALIZED (
                    SELECT *, ST_IsValid(geom, 0) AS valid FROM raw
                )
                SELECT directive, ogc_fid AS fid, bl AS state, sg_name AS name,
                       nullif(trim(natura2000_code), '') AS site_code,
                       NOT valid AS repaired, ST_Area(geom) AS raw_area,
                       CASE WHEN valid THEN geom ELSE
                           ST_Multi(ST_UnaryUnion(ST_CollectionExtract(ST_MakeValid(geom), 3)))
                       END::geometry(MultiPolygon, 3035) AS geom
                FROM checked;
                ALTER TABLE %1$s.site ADD PRIMARY KEY (directive, fid);
                DROP TABLE %1$s.habitats_raw, %1$s.birds_raw;
                """.formatted(s));
        var directives = ctx.db().query("""
                SELECT directive, count(*) AS records, count(DISTINCT state) AS states,
                       count(*) FILTER (WHERE repaired) AS repaired,
                       count(*) FILTER (WHERE site_code IS NULL) AS blank_codes,
                       count(*) FILTER (WHERE geom IS NULL OR ST_IsEmpty(geom) OR NOT ST_IsValid(geom, 0)
                           OR ST_Area(geom) <= 0) AS unusable,
                       round(sum((ST_Area(geom) - raw_area)::numeric), 3) AS repair_delta_m2
                FROM %1$s.site GROUP BY directive ORDER BY directive COLLATE "C"
                """.formatted(s));
        report.check("directives", directives);
        if (directives.size() != 2 || directives.stream().anyMatch(row ->
                ((Number) row.get("states")).intValue() != 9 || ((Number) row.get("unusable")).intValue() != 0)) {
            throw new IllegalStateException("Expected usable polygons for both directives in all nine Länder: " + directives);
        }
        ctx.db().exec("""
                CREATE TABLE %1$s.natura_cover AS
                WITH directive_cover AS MATERIALIZED (
                    SELECT directive, ST_Union(geom ORDER BY fid) AS geom FROM %1$s.site GROUP BY directive
                ), total AS (
                    SELECT ST_Union(geom ORDER BY directive COLLATE "C") AS geom FROM directive_cover
                )
                SELECT ST_Subdivide(p.geom, 256)::geometry(Geometry, 3035) AS geom
                FROM total CROSS JOIN LATERAL ST_Dump(total.geom) p;
                CREATE INDEX ON %1$s.natura_cover USING gist (geom);
                ANALYZE %1$s.natura_cover;
                """.formatted(s));
        report.check("unionKm2", ctx.db().scalar("SELECT round(sum(ST_Area(geom)::numeric) / 1e6, 3) FROM "
                + s + ".natura_cover"));
    }
}
