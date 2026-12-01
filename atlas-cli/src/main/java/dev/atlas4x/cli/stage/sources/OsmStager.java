package dev.atlas4x.cli.stage.sources;

import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.stage.SourceReport;
import dev.atlas4x.cli.stage.SourceStager;
import dev.atlas4x.cli.stage.StageContext;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import tools.jackson.databind.JsonNode;

/**
 * OpenStreetMap: each cached Geofabrik extract is clipped with {@code osmium extract -s smart} to the WGS84 halo
 * envelope (complete ways, complete multipolygon relations), the clips are merged ({@code osmium merge}: one copy
 * per type+id+version) and reduced to one version per type+id ({@code osmium time-filter}, latest version), then
 * filtered by the tags consumed by the OGR thematic layers. GDAL assembles the retained relations and ways
 * into disposable raw layers, from which the durable thematic tables are clipped to bbox + halo in EPSG:3035.
 */
public final class OsmStager implements SourceStager {

    /** Shared selection for osmium and OGR. A tag with no values accepts every class of that tag. */
    private record Tag(String types, String key, List<String> values) {
        Tag(String types, String key, String... values) {
            this(types, key, List.of(values));
        }

        String osmium() {
            return types + "/" + key + (values.isEmpty() ? "" : "=" + String.join(",", values));
        }

        String where() {
            String column = "\"" + key + "\"";
            return values.isEmpty() ? column + " IS NOT NULL" : column + " IN ('" + String.join("', '", values) + "')";
        }
    }

    // Retain every highway class in staging, including tertiary for pass-road crossings.
    private static final Tag HIGHWAY = new Tag("w", "highway");
    private static final Tag RAILWAY = new Tag("w", "railway");
    private static final Tag WATERWAY = new Tag("w", "waterway");
    private static final Tag NATURAL_WATER = new Tag("wr", "natural", "water");
    private static final Tag WATER = new Tag("wr", "water");
    private static final Tag GLACIER = new Tag("wr", "natural", "glacier");
    private static final Tag WOOD = new Tag("wr", "natural", "wood");
    private static final Tag FOREST = new Tag("wr", "landuse", "forest");
    private static final Tag PLACE = new Tag("n", "place", "city", "town", "village");
    private static final List<Tag> LINES = List.of(HIGHWAY, RAILWAY, WATERWAY);
    private static final List<Tag> POLYGONS = List.of(NATURAL_WATER, WATER, GLACIER, WOOD, FOREST);

    public static List<String> filterExpressions() {
        List<String> filters = new ArrayList<>(LINES.stream().map(Tag::osmium).toList());
        POLYGONS.stream().map(Tag::osmium).forEach(filters::add);
        filters.add(PLACE.osmium());
        // OGR can inherit tags from a relation's outer way and suppress the standalone polygon for its member.
        // Keep these parent relations as well as the references that osmium includes by default.
        filters.add("r/type=multipolygon,boundary");
        return List.copyOf(filters);
    }

    private static String where(List<Tag> tags) {
        return tags.stream().map(Tag::where).collect(java.util.stream.Collectors.joining(" OR ", "(", ")"));
    }

    @Override
    public String source() {
        return "osm";
    }

    @Override
    public void stage(StageContext ctx, SourceReport report) throws Exception {
        String s = report.schema();
        Path dir = ctx.stagingDir().resolve("osm");
        Files.createDirectories(dir);
        List<Double> w = ctx.world().bbox().wgs84WithHalo();
        String bbox = w.get(0) + "," + w.get(1) + "," + w.get(2) + "," + w.get(3);

        List<Path> clips = new ArrayList<>();
        Map<String, Object> perExtract = new LinkedHashMap<>();
        List<Path> pbfs = new ArrayList<>();
        for (String asset : ctx.lockEntries(source()).stream().map(e -> e.asset()).distinct().toList()) {
            pbfs.addAll(ctx.rawFiles(source(), asset));
        }
        for (Path pbf : pbfs) {
            String name = pbf.getFileName().toString().replace("-latest.osm.pbf", "");
            Path clip = dir.resolve("clip-" + name + ".osm.pbf");
            ctx.tools().osmium("extract", "-b", bbox, "-s", "smart", "--set-bounds", "--overwrite", "-o", clip.toString(),
                    pbf.toString());
            clips.add(clip);
            perExtract.put(name, counts(ctx, clip));
        }
        report.check("clippedExtracts", perExtract);
        Path merged = dir.resolve("merged-all-versions.osm.pbf");
        List<String> mergeArgs = new ArrayList<>(List.of("merge", "--with-history", "--overwrite", "-o", merged.toString()));
        clips.forEach(c -> mergeArgs.add(c.toString()));
        ctx.tools().osmium(mergeArgs);
        Map<String, Object> mergedInfo = counts(ctx, merged);
        report.check("mergedAllVersions", mergedInfo);
        Path deduplicated = dir.resolve("deduplicated.osm.pbf");
        ctx.tools().osmium("time-filter", "--overwrite", "-o", deduplicated.toString(), merged.toString());
        Map<String, Object> finalInfo = counts(ctx, deduplicated);
        report.check("deduplicated", finalInfo);
        if (Boolean.TRUE.equals(finalInfo.get("multipleVersions"))) {
            throw new IllegalStateException("Deduplicated OSM file still has multiple versions per object");
        }
        Files.deleteIfExists(merged);
        for (Path c : clips) {
            Files.deleteIfExists(c);
        }
        Path filtered = dir.resolve(ctx.world().id() + ".osm.pbf");
        List<String> filters = filterExpressions();
        List<String> filterArgs = new ArrayList<>(List.of("tags-filter", "--overwrite", "-o", filtered.toString(),
                deduplicated.toString()));
        filterArgs.addAll(filters);
        ctx.tools().osmium(filterArgs);
        report.check("tagFilter", filters);
        report.check("filteredBytes", Files.size(filtered));
        Files.delete(deduplicated);

        Path conf = dir.resolve("osmconf.ini");
        try (InputStream in = OsmStager.class.getResourceAsStream("/stage/osmconf.ini")) {
            Files2.writeAtomic(conf, new String(in.readAllBytes(), StandardCharsets.UTF_8));
        }
        List<String> cfg = List.of("--config", "OSM_CONFIG_FILE", conf.toString(), "--config", "OSM_USE_CUSTOM_INDEXING",
                "YES", "-s_srs", "EPSG:4326");
        load(ctx, filtered, "lines", s, "lines_raw", where(LINES), "PROMOTE_TO_MULTI", cfg);
        load(ctx, filtered, "multipolygons", s, "multipolygons_raw", where(POLYGONS), "PROMOTE_TO_MULTI", cfg);
        load(ctx, filtered, "points", s, "places_raw", PLACE.where(), "POINT", cfg);

        String env = ctx.stagingEnvelopeSql();
        ctx.db().exec(derive(s, env));
        report.check("duplicateIds", ctx.db().one("SELECT (SELECT count(*) - count(DISTINCT osm_id) FROM " + s
                + ".lines_raw) AS lines, (SELECT count(*) - count(DISTINCT coalesce(osm_id, 'w' || osm_way_id)) FROM " + s
                + ".multipolygons_raw) AS multipolygons, (SELECT count(*) - count(DISTINCT osm_id) FROM " + s
                + ".places_raw) AS places"));
        report.check("roadsByClass", ctx.db().query("SELECT highway AS class, count(*) AS n, round(sum(ST_Length(geom)) / 1000) "
                + "AS km FROM " + s + ".roads GROUP BY 1 ORDER BY 3 DESC LIMIT 15"));
        report.check("placesByType", ctx.db().query("SELECT place, count(*) AS n, count(population) AS with_population FROM "
                + s + ".places GROUP BY 1 ORDER BY 1"));
        ctx.db().exec("DROP TABLE " + s + ".lines_raw, " + s + ".multipolygons_raw, " + s + ".places_raw");
    }

    private static void load(StageContext ctx, Path pbf, String layer, String schema, String table, String where,
            String nlt, List<String> cfg) throws Exception {
        List<String> extra = new ArrayList<>(cfg);
        extra.addAll(List.of("-where", where, "-nlt", nlt));
        ctx.ogrScratchToPostgis(pbf.toString(), layer, schema, table, extra);
    }

    private static Map<String, Object> counts(StageContext ctx, Path pbf) throws Exception {
        JsonNode j = Mappers.JSON.readTree(ctx.tools().osmium("fileinfo", "-e", "-j", pbf.toString()));
        JsonNode d = j.path("data");
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("nodes", d.path("count").path("nodes").asLong());
        m.put("ways", d.path("count").path("ways").asLong());
        m.put("relations", d.path("count").path("relations").asLong());
        m.put("multipleVersions", d.path("multiple_versions").asBoolean());
        m.put("timestampLast", d.path("timestamp").path("last").asString(null));
        m.put("bytes", Files.size(pbf));
        return m;
    }

    /** SQL deriving the thematic tables from the raw layers, clipped to the staging envelope. */
    static String derive(String s, String env) {
        String clipLine = "ST_Multi(ST_CollectionExtract(CASE WHEN ST_CoveredBy(geom, %2$s) THEN geom "
                + "ELSE ST_Intersection(geom, %2$s) END, 2))::geometry(MultiLineString, 3035)";
        String clipPoly = "ST_Multi(ST_CollectionExtract(CASE WHEN ST_CoveredBy(geom, %2$s) THEN ST_MakeValid(geom) "
                + "ELSE ST_Intersection(ST_MakeValid(geom), %2$s) END, 3))::geometry(MultiPolygon, 3035)";
        String sql = """
                CREATE TABLE %1$s.roads AS
                SELECT osm_id::bigint AS osm_id, highway, ref, int_ref, name, bridge, tunnel, layer, maxspeed, oneway,
                       motorroad, toll, access, wikidata, CLIPLINE AS geom
                FROM %1$s.lines_raw WHERE HIGHWAY_TAG AND ST_Intersects(geom, %2$s);
                CREATE TABLE %1$s.rail AS
                SELECT osm_id::bigint AS osm_id, railway, usage, service, name, ref, bridge, tunnel, layer, electrified,
                       gauge, wikidata, CLIPLINE AS geom
                FROM %1$s.lines_raw WHERE RAILWAY_TAG AND ST_Intersects(geom, %2$s);
                CREATE TABLE %1$s.waterways AS
                SELECT osm_id::bigint AS osm_id, waterway, name, intermittent, tunnel, layer, wikidata, CLIPLINE AS geom
                FROM %1$s.lines_raw WHERE WATERWAY_TAG AND ST_Intersects(geom, %2$s);
                CREATE TABLE %1$s.water AS
                SELECT CASE WHEN osm_id IS NOT NULL THEN 'r' || osm_id ELSE 'w' || osm_way_id END AS osm_key,
                       "natural", water, name, intermittent, wikidata, CLIPPOLY AS geom
                FROM %1$s.multipolygons_raw WHERE WATER_TAGS AND ST_Intersects(geom, %2$s);
                CREATE TABLE %1$s.glaciers AS
                SELECT CASE WHEN osm_id IS NOT NULL THEN 'r' || osm_id ELSE 'w' || osm_way_id END AS osm_key,
                       name, wikidata, CLIPPOLY AS geom
                FROM %1$s.multipolygons_raw WHERE GLACIER_TAG AND ST_Intersects(geom, %2$s);
                CREATE TABLE %1$s.forest AS
                SELECT CASE WHEN osm_id IS NOT NULL THEN 'r' || osm_id ELSE 'w' || osm_way_id END AS osm_key,
                       landuse, "natural", name, CLIPPOLY AS geom
                FROM %1$s.multipolygons_raw WHERE FOREST_TAGS AND ST_Intersects(geom, %2$s);
                CREATE TABLE %1$s.places AS
                SELECT osm_id::bigint AS osm_id, place, name, name_de, name_en,
                       CASE WHEN replace(population, ' ', '') ~ '^[0-9]+$' THEN replace(population, ' ', '')::int END AS population,
                       population AS population_tag, ele, wikidata, geom::geometry(Point, 3035) AS geom
                FROM %1$s.places_raw WHERE ST_Intersects(geom, %2$s);
                """.replace("CLIPLINE", clipLine).replace("CLIPPOLY", clipPoly)
                .replace("HIGHWAY_TAG", HIGHWAY.where()).replace("RAILWAY_TAG", RAILWAY.where())
                .replace("WATERWAY_TAG", WATERWAY.where()).replace("WATER_TAGS", where(List.of(NATURAL_WATER, WATER)))
                .replace("GLACIER_TAG", GLACIER.where()).replace("FOREST_TAGS", where(List.of(FOREST, WOOD)));
        StringBuilder b = new StringBuilder(sql.formatted(s, env));
        for (String t : List.of("roads", "rail", "waterways", "water", "glaciers", "forest", "places")) {
            b.append("DELETE FROM ").append(s).append('.').append(t).append(" WHERE geom IS NULL OR ST_IsEmpty(geom);\n");
        }
        // Only these thematic tables participate in spatial joins at reconcile time.
        for (String t : List.of("roads", "rail", "water", "glaciers", "forest")) {
            b.append("CREATE INDEX ON ").append(s).append('.').append(t).append(" USING gist (geom);\n");
        }
        return b.toString();
    }
}
