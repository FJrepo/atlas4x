package dev.atlas4x.cli.countries.at;

import dev.atlas4x.cli.stage.SourceReport;
import dev.atlas4x.cli.stage.SourceStager;
import dev.atlas4x.cli.stage.StageContext;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

/**
 * BEV Verwaltungsgrenzen (VGD) nationally or per state. The shapefiles hold cadastral communities (KG, EPSG:31287) with the
 * municipality (GKZ/PG), political district (BKZ/PB) and state (BL_KZ/BL) of each; municipalities, districts and
 * states are dissolved from them. Units intersecting bbox + halo are kept <em>complete</em> (not cut), so later
 * steps have full allocation denominators; {@code in_core} marks units intersecting the release bbox.
 * MGI → ETRS89 uses PROJ's "MGI to ETRS89 (1)" (1.5 m) because PROJ_NETWORK=OFF and the BEV grid is not bundled.
 */
public final class BevBoundariesStager implements SourceStager {

    @Override
    public String source() {
        return "bev-boundaries";
    }

    @Override
    public void stage(StageContext ctx, SourceReport report) throws Exception {
        String s = report.schema();
        boolean national = ctx.lockEntries(source()).stream().anyMatch(e -> e.asset().equals("national"));
        List<Path> zips = ctx.rawFiles(source(), national ? "national" : "states");
        boolean append = false;
        for (Path zip : zips) {
            ctx.ogrToPostgis("/vsizip/" + zip, null, s, "kg_raw", append, List.of("-nlt", "PROMOTE_TO_MULTI",
                    "-s_srs", "EPSG:31287"));
            append = true;
        }
        String env = ctx.stagingEnvelopeSql();
        String core = ctx.coreEnvelopeSql();
        ctx.db().exec("""
                UPDATE %1$s.kg_raw SET geom = ST_Multi(ST_CollectionExtract(ST_MakeValid(geom), 3)) WHERE NOT ST_IsValid(geom);

                -- unions in a fixed input order (cadastral community number, then load order), so the vertex order
                -- of the dissolved geometries never depends on the physical row order
                CREATE TABLE %1$s.municipality AS
                SELECT gkz, min(pg) AS name, min(bkz) AS district_code, min(pb) AS district_name,
                       min(bl_kz) AS state_code, min(bl) AS state_name, 'AT'::text AS country,
                       count(*)::int AS kg_count,
                       ST_Multi(ST_Union(geom ORDER BY kg_nr, ogc_fid))::geometry(MultiPolygon, 3035) AS geom
                FROM %1$s.kg_raw GROUP BY gkz;
                CREATE TABLE %1$s.district AS
                SELECT bkz AS district_code, min(pb) AS name, min(bl_kz) AS state_code, 'AT'::text AS country,
                       count(DISTINCT gkz)::int AS municipality_count,
                       ST_Multi(ST_Union(geom ORDER BY kg_nr, ogc_fid))::geometry(MultiPolygon, 3035) AS geom
                FROM %1$s.kg_raw GROUP BY bkz;
                CREATE TABLE %1$s.state AS
                SELECT bl_kz AS state_code, min(bl) AS name, 'AT'::text AS country,
                       count(DISTINCT gkz)::int AS municipality_count,
                       ST_Multi(ST_Union(geom ORDER BY kg_nr, ogc_fid))::geometry(MultiPolygon, 3035) AS geom
                FROM %1$s.kg_raw GROUP BY bl_kz;
                CREATE TABLE %1$s.cadastral_community AS
                SELECT kg_nr, kg AS name, gkz, bkz AS district_code, bl_kz AS state_code, geom
                FROM %1$s.kg_raw;
                """.formatted(s));
        Map<String, Object> loaded = ctx.db().one(("SELECT (SELECT count(*) FROM %1$s.municipality) AS municipalities, "
                + "(SELECT count(*) FROM %1$s.district) AS districts, (SELECT count(*) FROM %1$s.kg_raw) AS kg")
                .formatted(s));
        report.check("loadedStates", zips.stream().map(p -> p.getFileName().toString()).toList());
        report.check("loadedUnits", loaded);
        for (String t : List.of("municipality", "district", "state", "cadastral_community")) {
            ctx.db().exec("""
                    DELETE FROM %1$s.%2$s WHERE NOT ST_Intersects(geom, %3$s);
                    ALTER TABLE %1$s.%2$s ADD COLUMN in_core boolean;
                    UPDATE %1$s.%2$s SET in_core = ST_Intersects(geom, %4$s);
                    ALTER TABLE %1$s.%2$s ADD COLUMN area_m2 double precision;
                    UPDATE %1$s.%2$s SET area_m2 = ST_Area(geom);
                    CREATE INDEX ON %1$s.%2$s USING gist (geom);
                    """.formatted(s, t, env, core));
        }
        ctx.db().exec(("ALTER TABLE %1$s.municipality ADD PRIMARY KEY (gkz); ALTER TABLE %1$s.district "
                + "ADD PRIMARY KEY (district_code); ALTER TABLE %1$s.state ADD PRIMARY KEY (state_code); "
                + "DROP TABLE %1$s.kg_raw").formatted(s));
        report.check("municipalitiesInStagingBbox", ctx.db().count("SELECT count(*) FROM " + s + ".municipality"));
        report.check("municipalitiesInCoreBbox", ctx.db().count("SELECT count(*) FROM " + s + ".municipality WHERE in_core"));
        report.check("municipalitiesInCoreByState", ctx.db().query("SELECT state_name, count(*) AS n FROM " + s
                + ".municipality WHERE in_core GROUP BY 1 ORDER BY 1"));
        report.check("municipalitiesExtendingBeyondStagingBbox", ctx.db().count("SELECT count(*) FROM " + s
                + ".municipality WHERE NOT ST_CoveredBy(geom, " + env + ")"));
        report.check("transformation", "EPSG:31287 -> EPSG:3035 via PROJ 'MGI to ETRS89 (1)', 1.5 m (no BEV grid, PROJ_NETWORK=OFF)");
    }
}
