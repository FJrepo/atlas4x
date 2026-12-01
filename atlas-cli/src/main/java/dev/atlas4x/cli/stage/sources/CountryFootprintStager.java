package dev.atlas4x.cli.stage.sources;

import dev.atlas4x.cli.stage.SourceReport;
import dev.atlas4x.cli.stage.SourceStager;
import dev.atlas4x.cli.stage.StageContext;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.stream.Collectors;

/** Regional cut of a generalized country layer, with whole nearby footprints for the census denominator. */
public record CountryFootprintStager(String source, String asset, String vintage, String isoField, String nameField)
        implements SourceStager {

    public static final CountryFootprintStager GISCO = new CountryFootprintStager(
            "gisco-countries", "countries-2024-01m", "2024", "cntr_id", "name_engl");
    public static final CountryFootprintStager NATURAL_EARTH = new CountryFootprintStager(
            "natural-earth-countries", "countries-5-1-1-10m", "5.1.1", "iso_a2_eh", "admin");
    public static final List<CountryFootprintStager> PROVIDERS = List.of(NATURAL_EARTH, GISCO);

    public static boolean supplies(String source) {
        return PROVIDERS.stream().anyMatch(provider -> provider.source().equals(source));
    }

    public String schema() {
        return StageContext.schemaFor(source);
    }

    @Override
    public void stage(StageContext ctx, SourceReport report) throws Exception {
        String schema = report.schema();
        List<String> countries = ctx.world().countries().stream()
                .filter(c -> source.equals(c.boundarySource()))
                .map(c -> c.code()).sorted().toList();
        String codes = countries.stream().collect(Collectors.joining("','", "'", "'"));
        Path input = ctx.rawFiles(source, asset).getFirst();
        // A census cell can name a country with no fragments in this world. Keep nearby footprints
        // separately and intact so we can intersect them with the entire cell, including across the bbox.
        boolean naturalEarth = NATURAL_EARTH.equals(this);
        String crs = naturalEarth ? "EPSG:4326" : "EPSG:3035";
        List<String> options = new ArrayList<>(List.of("-nlt", "PROMOTE_TO_MULTI", "-s_srs", crs, "-spat"));
        if (naturalEarth) {
            ctx.world().bbox().wgs84WithHalo().stream().map(Object::toString).forEach(options::add);
        } else {
            Arrays.stream(ctx.stagingBbox()).mapToObj(Double::toString).forEach(options::add);
        }
        ctx.ogrToPostgis(naturalEarth ? "/vsizip/" + input : input.toString(), null, schema, "country_raw", options);

        ctx.db().exec("""
                CREATE TABLE %1$s.census_footprint AS
                SELECT %5$s AS iso, %6$s AS name,
                       ST_Multi(ST_CollectionExtract(ST_MakeValid(geom), 3))::geometry(MultiPolygon, 3035) AS geom
                FROM %1$s.country_raw WHERE %5$s ~ '^[A-Z]{2}$';
                ALTER TABLE %1$s.census_footprint ADD PRIMARY KEY (iso);
                CREATE TABLE %1$s.country AS
                SELECT iso, name, ST_Intersects(geom, %3$s) AS in_core,
                       ST_Multi(ST_CollectionExtract(ST_Intersection(geom, %2$s), 3))::geometry(MultiPolygon, 3035)
                           AS geom
                FROM %1$s.census_footprint
                WHERE iso IN (%4$s) AND ST_Intersects(geom, %2$s);
                ALTER TABLE %1$s.country ADD PRIMARY KEY (iso);
                CREATE INDEX ON %1$s.country USING gist (geom);
                DROP TABLE %1$s.country_raw;
                """.formatted(schema, ctx.stagingEnvelopeSql(), ctx.coreEnvelopeSql(), codes, isoField, nameField));
        List<Object> staged = ctx.db().query("SELECT iso FROM " + schema + ".country WHERE NOT ST_IsEmpty(geom) ORDER BY iso")
                .stream().map(row -> row.get("iso")).toList();
        if (!staged.equals(countries)) {
            throw new IllegalStateException(source + " staging requested " + countries + ", staged " + staged);
        }
        report.check("countries", staged);
    }
}
