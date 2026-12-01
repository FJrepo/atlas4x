package dev.atlas4x.cli.countries.at;

import dev.atlas4x.cli.stage.SourceReport;
import dev.atlas4x.cli.stage.SourceStager;
import dev.atlas4x.cli.stage.StageContext;
import java.util.List;

/** The UBA national park layer includes both whole parks and overlapping zones of those parks. */
public final class NationalParksStager implements SourceStager {

    public static final String SOURCE = "at-national-parks";

    @Override
    public String source() {
        return SOURCE;
    }

    @Override
    public void stage(StageContext ctx, SourceReport report) throws Exception {
        String s = report.schema();
        var archive = ctx.rawFiles(SOURCE, "official-protected-areas").getFirst();
        ctx.ogrScratchToPostgis("/vsizip/" + archive + "/SG_AT_2026_v_April.gpkg",
                "NP_AT_2026", s, "park_raw",
                List.of("-select", "SG_NAME,BL,KAT", "-where", "KAT IN ('NP','NPZ')", "-nlt", "PROMOTE_TO_MULTI"));
        ctx.db().exec("""
                UPDATE %1$s.park_raw SET geom = ST_Multi(ST_CollectionExtract(ST_MakeValid(geom), 3))
                WHERE NOT ST_IsValid(geom);

                CREATE TABLE %1$s.park AS
                SELECT split_part(trim(sg_name), ':', 1) AS name,
                       array_agg(DISTINCT bl ORDER BY bl) AS states,
                       count(*) AS records, sum(ST_Area(geom) ORDER BY ogc_fid) AS raw_area,
                       ST_Union(geom ORDER BY ogc_fid)::geometry(Geometry, 3035) AS geom
                FROM %1$s.park_raw GROUP BY 1;

                CREATE TABLE %1$s.park_cover AS
                SELECT ST_Subdivide(p.geom, 256)::geometry(Geometry, 3035) AS geom
                FROM (SELECT ST_Union(geom ORDER BY name COLLATE "C") AS geom FROM %1$s.park) p;
                CREATE INDEX ON %1$s.park_cover USING gist (geom);
                ANALYZE %1$s.park_cover;
                DROP TABLE %1$s.park_raw;
                """.formatted(s));
        var parks = ctx.db().query("SELECT name, states, records, round((raw_area / 1e6)::numeric, 3) AS raw_km2, "
                + "round((ST_Area(geom) / 1e6)::numeric, 3) AS union_km2 FROM " + s + ".park ORDER BY name COLLATE \"C\"");
        if (!parks.stream().map(row -> row.get("name")).toList().equals(
                List.of("Donau-Auen", "Gesäuse", "Hohe Tauern", "Kalkalpen", "Neusiedler See - Seewinkel", "Thayatal"))
                || parks.stream().anyMatch(row -> ((Number) row.get("union_km2")).doubleValue() <= 0)
                || !List.of("2", "5", "7").equals(parks.get(2).get("states"))) {
            throw new IllegalStateException("Expected six Austrian parks, including all three Länder of Hohe Tauern: "
                    + parks);
        }
        report.check("parks", parks);
        report.check("unionKm2", ctx.db().scalar("SELECT round((sum(ST_Area(geom)) / 1e6)::numeric, 3) FROM "
                + s + ".park_cover"));
    }
}
