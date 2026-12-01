package dev.atlas4x.cli.countries.ch;

import dev.atlas4x.cli.stage.SourceReport;
import dev.atlas4x.cli.stage.SourceStager;
import dev.atlas4x.cli.stage.StageContext;
import java.nio.file.Path;
import java.util.List;

/**
 * swissBOUNDARIES3D (CH + LI, EPSG:2056 with LN02 heights). Z is dropped, geometries go to EPSG:3035 via
 * "CH1903+ to ETRS89 (1)" (0.1 m). Units intersecting bbox + halo are kept complete. Municipality-level
 * "hoheitsgebiet" also holds special units ({@code kind} = Kantonsgebiet for cantonal lake areas such as
 * "Bodensee (SG)", Kommunanz for condominiums); they are kept and flagged, not dropped.
 */
public final class SwissBoundariesStager implements SourceStager {

    @Override
    public String source() {
        return "swissboundaries3d";
    }

    @Override
    public void stage(StageContext ctx, SourceReport report) throws Exception {
        String s = report.schema();
        Path zip = ctx.rawFiles(source(), "gpkg-2026").getFirst();
        String gpkg = "/vsizip/" + zip + "/swissBOUNDARIES3D_1_5_LV95_LN02.gpkg";
        List<String> common = List.of("-dim", "XY", "-nlt", "PROMOTE_TO_MULTI");
        load(ctx, gpkg, "tlm_hoheitsgebiet", s, "municipality_raw",
                "bfs_nummer,name,objektart,icc,kantonsnummer,bezirksnummer,einwohnerzahl,gem_flaeche,see_flaeche", common);
        load(ctx, gpkg, "tlm_bezirksgebiet", s, "district_raw", "bezirksnummer,name,kantonsnummer,icc,einwohnerzahl", common);
        load(ctx, gpkg, "tlm_kantonsgebiet", s, "canton_raw", "kantonsnummer,name,icc,einwohnerzahl", common);
        load(ctx, gpkg, "tlm_landesgebiet", s, "country_raw", "name,icc,einwohnerzahl", common);
        String env = ctx.stagingEnvelopeSql();
        String core = ctx.coreEnvelopeSql();
        ctx.db().exec("""
                CREATE TABLE %1$s.municipality AS
                SELECT bfs_nummer::text AS code, name, objektart AS kind, icc AS country, kantonsnummer::text AS canton_code,
                       bezirksnummer::text AS district_code, einwohnerzahl AS population_swisstopo,
                       ST_Multi(ST_CollectionExtract(ST_MakeValid(geom), 3))::geometry(MultiPolygon, 3035) AS geom
                FROM %1$s.municipality_raw WHERE icc IN ('CH', 'LI');
                CREATE TABLE %1$s.district AS
                SELECT bezirksnummer::text AS code, name, kantonsnummer::text AS canton_code, icc AS country,
                       ST_Multi(ST_CollectionExtract(ST_MakeValid(geom), 3))::geometry(MultiPolygon, 3035) AS geom
                FROM %1$s.district_raw WHERE icc IN ('CH', 'LI');
                CREATE TABLE %1$s.canton AS
                SELECT kantonsnummer::text AS code, name, icc AS country,
                       ST_Multi(ST_CollectionExtract(ST_MakeValid(geom), 3))::geometry(MultiPolygon, 3035) AS geom
                FROM %1$s.canton_raw WHERE icc = 'CH';
                CREATE TABLE %1$s.country AS
                SELECT icc AS code, name,
                       ST_Multi(ST_CollectionExtract(ST_MakeValid(geom), 3))::geometry(MultiPolygon, 3035) AS geom
                FROM %1$s.country_raw WHERE icc IN ('CH', 'LI');
                DROP TABLE %1$s.municipality_raw, %1$s.district_raw, %1$s.canton_raw, %1$s.country_raw;
                """.formatted(s));
        for (String t : List.of("municipality", "district", "canton", "country")) {
            ctx.db().exec("""
                    DELETE FROM %1$s.%2$s WHERE NOT ST_Intersects(geom, %3$s);
                    ALTER TABLE %1$s.%2$s ADD COLUMN in_core boolean, ADD COLUMN area_m2 double precision;
                    UPDATE %1$s.%2$s SET in_core = ST_Intersects(geom, %4$s), area_m2 = ST_Area(geom);
                    CREATE INDEX ON %1$s.%2$s USING gist (geom);
                    """.formatted(s, t, env, core));
        }
        ctx.db().exec("ALTER TABLE " + s + ".municipality ADD PRIMARY KEY (code)");
        report.check("municipalityUnitsByCountryAndKind", ctx.db().query("SELECT country, kind, count(*) AS n, "
                + "count(*) FILTER (WHERE in_core) AS in_core FROM " + s + ".municipality GROUP BY 1, 2 ORDER BY 1, 2"));
        report.check("liMunicipalitiesInCoreBbox", ctx.db().count("SELECT count(*) FROM " + s
                + ".municipality WHERE country = 'LI' AND kind = 'Gemeindegebiet' AND in_core"));
        report.check("specialUnitsInStagingBbox", ctx.db().query("SELECT code, name, kind FROM " + s
                + ".municipality WHERE kind <> 'Gemeindegebiet' ORDER BY code"));
        report.check("transformation", "EPSG:2056 -> EPSG:3035 via PROJ 'CH1903+ to ETRS89 (1)', 0.1 m; Z dropped");
    }

    private static void load(StageContext ctx, String gpkg, String layer, String schema, String table, String fields,
            List<String> common) throws Exception {
        List<String> extra = new java.util.ArrayList<>(common);
        extra.addAll(List.of("-select", fields));
        extra.addAll(ctx.spatialFilterArgs());
        ctx.ogrToPostgis(gpkg, layer, schema, table, extra);
    }
}
