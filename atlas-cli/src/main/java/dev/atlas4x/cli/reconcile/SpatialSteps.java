package dev.atlas4x.cli.reconcile;

import dev.atlas4x.cli.country.CountryModule;
import dev.atlas4x.cli.country.CountryModules;
import dev.atlas4x.cli.stage.Db;
import dev.atlas4x.cli.stage.sources.CountryFootprintStager;
import dev.atlas4x.cli.world.World;
import dev.atlas4x.core.grid.Direction;
import dev.atlas4x.core.grid.Edge;
import dev.atlas4x.core.grid.Hex;
import dev.atlas4x.core.grid.HexGrid;
import dev.atlas4x.core.grid.Point;
import java.io.StringReader;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Vector steps of {@code atlas reconcile} (PostGIS): tiles and canonical edges, admin units, fragments and country
 * shares, OSM land-cover shares, edge crossings and the line layers. Table layout: docs/pipeline.md.
 */
final class SpatialSteps {

    /** Fragments smaller than this are slivers of the boundary transformations (BEV: 1.5 m) and are dropped. */
    static final double SLIVER_M2 = 1000;

    private SpatialSteps() {
    }

    // ------------------------------------------------------------------------------------------------ tiles

    /** Release tiles: every hex intersecting the world bbox, in grid order (r ascending, then q). */
    static List<Hex> releaseHexes(ReconcileContext ctx) {
        double[] b = ctx.bbox();
        return ctx.grid().hexesIntersecting(b[0], b[1], b[2], b[3]);
    }

    static void tiles(ReconcileContext ctx) throws Exception {
        Db db = ctx.db();
        HexGrid grid = ctx.grid();
        List<Hex> hexes = releaseHexes(ctx);
        db.exec(ctx.sql("""
                CREATE TABLE {s}.tile (idx int PRIMARY KEY, q int NOT NULL, r int NOT NULL, cx double precision NOT NULL,
                    cy double precision NOT NULL, area_m2 double precision, geom geometry(Polygon, 3035) NOT NULL,
                    UNIQUE (q, r));
                CREATE TABLE {s}.edge (tile_idx int NOT NULL, dir text NOT NULL, nb_idx int NOT NULL,
                    geom geometry(LineString, 3035) NOT NULL, PRIMARY KEY (tile_idx, dir));
                """));
        Map<Hex, Integer> index = new HashMap<>();
        StringBuilder rows = new StringBuilder();
        for (int i = 0; i < hexes.size(); i++) {
            Hex h = hexes.get(i);
            index.put(h, i);
            Point c = grid.center(h);
            StringBuilder wkt = new StringBuilder("SRID=3035;POLYGON((");
            List<Point> vs = grid.vertices(h);
            for (int k = 0; k <= vs.size(); k++) {
                Point p = vs.get(k % vs.size());
                wkt.append(k == 0 ? "" : ",").append(mm(p.x())).append(' ').append(mm(p.y()));
            }
            wkt.append("))");
            rows.append(i).append('\t').append(h.q()).append('\t').append(h.r()).append('\t').append(c.x()).append('\t')
                    .append(c.y()).append('\t').append(wkt).append('\n');
        }
        db.copyIn(ctx.schema() + ".tile (idx, q, r, cx, cy, geom)", "(FORMAT text)", new StringReader(rows.toString()));
        StringBuilder edges = new StringBuilder();
        for (int i = 0; i < hexes.size(); i++) {
            Hex h = hexes.get(i);
            for (Direction d : List.of(Direction.E, Direction.NE, Direction.NW)) {
                Integer nb = index.get(h.neighbour(d));
                if (nb == null) {
                    continue;
                }
                List<Point> ends = grid.edgeEndpoints(new Edge(h, d));
                edges.append(i).append('\t').append(d.name()).append('\t').append(nb).append('\t')
                        .append("SRID=3035;LINESTRING(").append(mm(ends.get(0).x())).append(' ')
                        .append(mm(ends.get(0).y())).append(',').append(mm(ends.get(1).x())).append(' ')
                        .append(mm(ends.get(1).y())).append(")\n");
            }
        }
        db.copyIn(ctx.schema() + ".edge (tile_idx, dir, nb_idx, geom)", "(FORMAT text)",
                new StringReader(edges.toString()));
        db.exec(ctx.sql("""
                UPDATE {s}.tile SET geom = ST_SnapToGrid(geom, 0.001);
                UPDATE {s}.tile SET area_m2 = ST_Area(geom);
                UPDATE {s}.edge SET geom = ST_SnapToGrid(geom, 0.001);
                CREATE INDEX ON {s}.tile USING gist (geom);
                CREATE INDEX ON {s}.edge USING gist (geom);
                """));
        Map<String, Object> c = db.one(ctx.sql("""
                SELECT count(*) AS tiles, (SELECT count(*) FROM {s}.edge) AS edges,
                       round(sum(area_m2)::numeric, 3) AS sum_area_m2,
                       round(ST_Area(ST_Union(geom))::numeric, 3) AS union_area_m2,
                       round(min(area_m2)::numeric, 3) AS min_area_m2, round(max(area_m2)::numeric, 3) AS max_area_m2,
                       (SELECT count(*) FROM {s}.edge e JOIN {s}.tile a ON a.idx = e.tile_idx JOIN {s}.tile b
                          ON b.idx = e.nb_idx
                        WHERE NOT ST_Equals(ST_Intersection(a.geom, b.geom), e.geom)) AS edges_not_shared
                FROM {s}.tile
                """));
        ctx.check("tiles", c);
        if (((Number) c.get("edges_not_shared")).longValue() != 0) {
            throw new IllegalStateException("Neighbouring tiles do not share their snapped edges exactly: " + c);
        }
        ctx.log(String.format(Locale.ROOT, "  %s tiles, %s canonical edges; Σ area %s m², union %s m²", c.get("tiles"),
                c.get("edges"), c.get("sum_area_m2"), c.get("union_area_m2")));
    }

    static String mm(double v) {
        return String.format(Locale.ROOT, "%.3f", v);
    }

    // ------------------------------------------------------------------------------------------------ units

    static void adminUnits(ReconcileContext ctx) throws Exception {
        var footprints = CountryFootprintStager.PROVIDERS.stream().filter(provider -> ctx.world().countries().stream()
                .anyMatch(country -> provider.source().equals(country.boundarySource()))).toList();
        ctx.db().exec(ctx.sql("""
                CREATE TABLE {s}.admin_unit (id text PRIMARY KEY, iso text NOT NULL, level text NOT NULL,
                    code text NOT NULL, name text NOT NULL, parents text[] NOT NULL, in_core boolean NOT NULL,
                    source text NOT NULL, geom geometry(MultiPolygon, 3035) NOT NULL, status text);
                """));
        var countries = CountryModules.boundaries(ctx.world());
        for (var country : countries) {
            country.loadAdminUnits(ctx);
        }
        ctx.db().exec(ctx.sql("""
                FOOTPRINT_UNITS
                -- Only the countries the world loads (worlds/<id>.yaml: countries with a boundarySource); the
                -- area of the others is "outside".
                DELETE FROM {s}.admin_unit WHERE iso <> ALL(LOADED);
                CREATE INDEX ON {s}.admin_unit USING gist (geom);
                -- Allocation units: municipalities, generalized country polygons and additional national polygons.
                CREATE TABLE {s}.frag_src AS
                SELECT row_number() OVER (ORDER BY unit_id)::int AS uidx, unit_id, iso, kind, geom,
                       ST_Area(geom) AS area_m2
                FROM (SELECT id AS unit_id, iso, 'municipality' AS kind, geom
                      FROM {s}.admin_unit WHERE level = 'municipality'
                      FOOTPRINT_FRAGMENTS
                      COUNTRY_FRAGMENTS) u;
                ALTER TABLE {s}.frag_src ADD PRIMARY KEY (uidx);
                CREATE UNIQUE INDEX ON {s}.frag_src (unit_id);
                CREATE INDEX ON {s}.frag_src USING gist (geom);
                CREATE TABLE {s}.country_area AS
                SELECT iso, ST_Multi(ST_Union(geom ORDER BY uidx))::geometry(MultiPolygon, 3035) AS geom
                FROM {s}.frag_src GROUP BY iso;
                CREATE TABLE {s}.country_area_sub AS
                SELECT iso, ST_Subdivide(geom, 256) AS geom FROM {s}.country_area;
                CREATE INDEX ON {s}.country_area_sub USING gist (geom);
                """.replace("LOADED", ctx.loadedCountriesSql())
                .replace("COUNTRY_FRAGMENTS", countries.stream().flatMap(c -> c.extraFragments().stream())
                        .map(sql -> "UNION ALL " + sql).collect(java.util.stream.Collectors.joining("\n")))
                .replace("FOOTPRINT_UNITS", footprints.stream().map(provider -> footprintUnits(ctx, provider, countries))
                        .collect(java.util.stream.Collectors.joining("\n")))
                .replace("FOOTPRINT_FRAGMENTS", !footprints.isEmpty()
                        ? "UNION ALL SELECT id, iso, 'country', geom FROM {s}.admin_unit WHERE level = 'country'" : "")));
        List<Map<String, Object>> orphans = ctx.db().query(ctx.sql("""
                SELECT u.id, p AS parent FROM {s}.admin_unit u, unnest(u.parents) p
                WHERE NOT EXISTS (SELECT 1 FROM {s}.admin_unit x WHERE x.id = p) ORDER BY 1, 2
                """));
        if (!orphans.isEmpty()) {
            throw new IllegalStateException("Admin units with unknown parents: " + orphans);
        }
        for (var country : countries) {
            country.checkAdminUnits(ctx);
        }
        List<Map<String, Object>> byLevel = ctx.db().query(ctx.sql(
                "SELECT iso, level, count(*) AS n, count(*) FILTER (WHERE in_core) AS in_core FROM {s}.admin_unit "
                        + "GROUP BY 1, 2 ORDER BY 1, 2"));
        ctx.check("adminUnits", byLevel);
        ctx.log("  admin units: " + byLevel);
    }

    private static String footprintUnits(ReconcileContext ctx, CountryFootprintStager provider,
            List<CountryModule> national) {
        World.Reconcile settings = ctx.world().reconcile();
        List<String> water = settings == null ? List.of() : settings.undeterminedWatersOrEmpty().stream()
                .map(World.UndeterminedWater::osmKey).toList();
        // Generalized polygons must not assign the open water of the Obersee to a country.
        String polygon = "g.geom";
        if (!water.isEmpty()) {
            if (water.stream().anyMatch(key -> !key.matches("[rw][0-9]+"))) {
                throw new IllegalArgumentException("Invalid OSM water keys: " + water);
            }
            String keys = "'" + String.join("','", water) + "'";
            polygon = """
                    ST_Multi(ST_CollectionExtract(coalesce(
                        (SELECT ST_Difference(g.geom, ST_Union(w.geom ORDER BY w.osm_key)) FROM stg_osm.water w
                         WHERE w.osm_key IN (KEYS) AND ST_Intersects(g.geom, w.geom)), g.geom), 3))
                    """.replace("KEYS", keys);
        }
        String countries = ctx.world().countries().stream()
                .filter(c -> provider.source().equals(c.boundarySource()))
                .map(c -> "'" + c.code() + "'").collect(java.util.stream.Collectors.joining(","));
        String polygons = provider.schema() + ".country";
        String prepare = "";
        if (provider.equals(CountryFootprintStager.NATURAL_EARTH)) {
            prepare = naturalEarthBorder(ctx, provider, national);
            polygons = "aligned";
        }
        return """
                INSERT INTO {s}.admin_unit
                PREPARE
                SELECT g.iso || ':country:VINTAGE:' || g.iso, g.iso, 'country', g.iso, g.name, '{}', g.in_core,
                       'SOURCE', POLYGON
                FROM POLYGONS g WHERE g.iso IN (COUNTRIES);
                """.replace("VINTAGE", provider.vintage()).replace("SOURCE", provider.source())
                .replace("POLYGONS", polygons).replace("POLYGON", polygon)
                .replace("PREPARE", prepare).replace("COUNTRIES", countries);
    }

    private static String naturalEarthBorder(ReconcileContext ctx, CountryFootprintStager provider,
            List<CountryModule> national) {
        // Keep the detailed footprints, including the Swiss cantonal waters, as the authoritative mask.
        // Fill the other side of a mismatched Austrian border with the adjacent Natural Earth country.
        // Use the original polygons to classify each gap, counting the longest shared segment first.
        String extra = national.stream().flatMap(country -> country.extraFragments().stream())
                .map(sql -> "UNION ALL " + sql).collect(java.util.stream.Collectors.joining("\n"));
        String anchors = ReconcileContext.countryArraySql(
                CountryModules.full(ctx.world()).stream().map(CountryModule::iso).toList());
        return """
                WITH precise AS MATERIALIZED (
                    SELECT ST_UnaryUnion(ST_Collect(geom ORDER BY unit_id COLLATE "C")) AS geom FROM (
                        SELECT id AS unit_id, iso, 'municipality' AS kind, geom FROM {s}.admin_unit
                        WHERE level = 'municipality' AND iso = ANY(LOADED)
                        EXTRA
                    ) u WHERE iso = ANY(LOADED)
                ), gaps AS MATERIALIZED (
                    SELECT (ST_Dump(ST_CollectionExtract(ST_Difference(
                        ST_Intersection(a.geom, ENVELOPE), p.geom), 3))).geom
                    FROM FOOTPRINTS a CROSS JOIN precise p WHERE a.iso = ANY(ANCHORS) AND p.geom IS NOT NULL
                ), assigned AS (
                    SELECT n.iso, gap.geom FROM gaps gap CROSS JOIN LATERAL (
                        SELECT n.iso FROM FOOTPRINTS n WHERE n.iso = ANY(LOADED) AND n.iso <> ALL(ANCHORS)
                        ORDER BY ST_Distance(gap.geom, n.geom),
                                 ST_Length(ST_Intersection(ST_Boundary(gap.geom), n.geom)) DESC, n.iso
                        LIMIT 1
                    ) n
                ), aligned AS (
                    SELECT c.iso, c.name, c.in_core,
                           ST_Multi(ST_CollectionExtract(ST_UnaryUnion(ST_Collect(
                               ST_Difference(c.geom, coalesce(p.geom, ST_GeomFromText('MULTIPOLYGON EMPTY', 3035))),
                               a.geom)), 3)) AS geom
                    FROM PROVIDER.country c CROSS JOIN precise p LEFT JOIN (
                        SELECT iso, ST_UnaryUnion(ST_Collect(geom ORDER BY ST_AsEWKB(geom))) AS geom
                        FROM assigned GROUP BY iso
                    ) a ON a.iso = c.iso
                )
                """.replace("EXTRA", extra).replace("LOADED", ctx.loadedCountriesSql()).replace("ANCHORS", anchors)
                .replace("ENVELOPE", ctx.stagingEnvelopeSql()).replace("PROVIDER", provider.schema())
                .replace("FOOTPRINTS", provider.schema() + ".census_footprint");
    }

    // ------------------------------------------------------------------------------------------------ fragments

    static void fragments(ReconcileContext ctx) throws Exception {
        World.Reconcile rc = ctx.world().reconcile();
        List<String> keys = rc == null ? List.of()
                : rc.undeterminedWatersOrEmpty().stream().map(World.UndeterminedWater::osmKey).toList();
        ctx.db().exec(ctx.sql("""
                CREATE UNLOGGED TABLE {s}.frag_src_sub AS
                SELECT f.unit_id, f.iso, f.uidx, p.path, sub.part, sub.geom
                FROM {s}.frag_src f CROSS JOIN LATERAL ST_Dump(f.geom) p
                CROSS JOIN LATERAL ST_Subdivide(p.geom, 256) WITH ORDINALITY AS sub(geom, part);
                CREATE INDEX ON {s}.frag_src_sub USING gist (geom);
                ANALYZE {s}.frag_src_sub;
                CREATE TABLE {s}.frag_piece AS
                WITH pieces AS (
                    SELECT t.idx AS tile_idx, f.unit_id, f.iso, f.uidx,
                           ST_Multi(ST_CollectionExtract(ST_UnaryUnion(ST_Collect(
                               ST_CollectionExtract(ST_Intersection(t.geom, f.geom), 3)
                               ORDER BY f.path, f.part)), 3))::geometry(MultiPolygon, 3035) AS geom
                    FROM {s}.tile t JOIN {s}.frag_src_sub f ON ST_Intersects(t.geom, f.geom)
                    GROUP BY t.idx, f.unit_id, f.iso, f.uidx
                )
                SELECT *, ST_Area(geom) AS area_raw FROM pieces;
                DROP TABLE {s}.frag_src_sub;
                -- Overlaps between countries (boundary transformations, a metre or two) go to the country with
                -- precedence (earlier in the world's country list): later countries lose the area of earlier ones.
                -- Overlaps within a country are removed by scaling its pieces to the area of their union. So the
                -- first country's fragments do not depend on which other countries the world loads.
                CREATE TABLE {s}.fragment AS
                WITH kept AS (SELECT p.*, PREC AS prec FROM {s}.frag_piece p WHERE area_raw >= SLIVER),
                     cu AS (SELECT tile_idx, iso, prec, ST_UnaryUnion(ST_Collect(geom ORDER BY uidx)) AS g
                            FROM kept GROUP BY tile_idx, iso, prec),
                     hi AS (SELECT a.tile_idx, a.iso,
                                   (SELECT ST_UnaryUnion(ST_Collect(b.g ORDER BY b.prec)) FROM cu b
                                    WHERE b.tile_idx = a.tile_idx AND b.prec < a.prec) AS g
                            FROM cu a),
                     own AS (SELECT k.tile_idx, k.unit_id, k.iso, k.uidx, k.area_raw,
                                    CASE WHEN h.g IS NULL THEN k.geom
                                         ELSE ST_Multi(ST_CollectionExtract(ST_Difference(k.geom, h.g), 3)) END
                                      AS geom
                             FROM kept k JOIN hi h USING (tile_idx, iso)),
                     own2 AS (SELECT *, CASE WHEN geom IS NULL OR ST_IsEmpty(geom) THEN 0 ELSE ST_Area(geom) END
                                          AS area_own
                              FROM own),
                     own3 AS (SELECT * FROM own2 WHERE area_own >= SLIVER),
                     cov AS (SELECT tile_idx, iso, ST_Area(ST_UnaryUnion(ST_Collect(geom ORDER BY uidx))) AS covered,
                                    sum(area_own ORDER BY uidx) AS raw
                             FROM own3 GROUP BY tile_idx, iso)
                SELECT k.tile_idx, k.unit_id, k.iso, k.area_raw,
                       k.area_own * c.covered / c.raw AS area_m2,
                       k.area_own * c.covered / c.raw / t.area_m2 AS area_share,
                       0::double precision AS pop_weight, 0::double precision AS job_weight,
                       0::double precision AS built_weight,
                       k.geom::geometry(MultiPolygon, 3035) AS geom
                FROM own3 k JOIN cov c USING (tile_idx, iso) JOIN {s}.tile t ON t.idx = k.tile_idx;
                ALTER TABLE {s}.fragment ADD PRIMARY KEY (tile_idx, unit_id);
                CREATE INDEX ON {s}.fragment USING gist (geom);
                CREATE TABLE {s}.tile_country_share AS
                SELECT f.tile_idx, f.iso, sum(f.area_m2 ORDER BY f.unit_id) / t.area_m2 AS share,
                       sum(f.area_m2 ORDER BY f.unit_id) AS area_m2
                FROM {s}.fragment f JOIN {s}.tile t ON t.idx = f.tile_idx GROUP BY f.tile_idx, f.iso, t.area_m2;
                """.replace("SLIVER", Double.toString(SLIVER_M2)).replace("PREC", ctx.precedenceSql("p.iso"))));
        if (!keys.isEmpty()) {
            long found = ctx.db().count("SELECT count(*) FROM stg_osm.water WHERE osm_key = ANY(?)",
                    (Object) keys.toArray(new String[0]));
            if (found != keys.size()) {
                throw new IllegalStateException("Undetermined waters " + keys + ": only " + found
                        + " found in stg_osm.water");
            }
            try (var c = ctx.db().dataSource().getConnection();
                    var ps = c.prepareStatement(ctx.sql("""
                            INSERT INTO {s}.tile_country_share
                            WITH w AS (SELECT ST_Union(geom ORDER BY osm_key) AS geom FROM stg_osm.water WHERE osm_key = ANY(?)),
                                 cover AS (SELECT tile_idx, ST_UnaryUnion(ST_Collect(geom ORDER BY uidx)) AS geom
                                           FROM {s}.frag_piece GROUP BY tile_idx),
                                 u AS (SELECT t.idx, t.area_m2,
                                              ST_Area(CASE WHEN c.geom IS NULL THEN ST_Intersection(t.geom, w.geom)
                                                      ELSE ST_Difference(ST_Intersection(t.geom, w.geom), c.geom) END)
                                                AS a
                                       FROM {s}.tile t CROSS JOIN w LEFT JOIN cover c ON c.tile_idx = t.idx
                                       WHERE ST_Intersects(t.geom, w.geom))
                            SELECT idx, 'undetermined', a / area_m2, a FROM u WHERE a >= ?
                            """))) {
                ps.setArray(1, c.createArrayOf("text", keys.toArray()));
                ps.setDouble(2, SLIVER_M2);
                ps.executeUpdate();
            }
        }
        ctx.db().exec(ctx.sql("ALTER TABLE {s}.tile_country_share ADD PRIMARY KEY (tile_idx, iso)"));
        Map<String, Object> c = ctx.db().one(ctx.sql("""
                SELECT (SELECT count(*) FROM {s}.frag_piece) AS pieces,
                       (SELECT count(*) FROM {s}.frag_piece WHERE area_raw < SLIVER) AS slivers_dropped,
                       (SELECT round(sum(area_raw)::numeric, 1) FROM {s}.frag_piece WHERE area_raw < SLIVER)
                         AS sliver_area_m2,
                       (SELECT count(*) FROM {s}.fragment) AS fragments,
                       (SELECT round(sum(area_raw - area_m2)::numeric, 1) FROM {s}.fragment) AS overlap_removed_m2,
                       (SELECT max(s) FROM (SELECT sum(share) AS s FROM {s}.tile_country_share GROUP BY tile_idx) x)
                         AS max_share_sum
                """.replace("SLIVER", Double.toString(SLIVER_M2))));
        ctx.check("fragments", c);
        List<Map<String, Object>> totals = ctx.db().query(ctx.sql("""
                SELECT iso, round(sum(area_m2)::numeric / 1e6, 3) AS km2,
                       round((sum(area_m2) / (SELECT sum(area_m2) FROM {s}.tile))::numeric, 5) AS share_of_release
                FROM {s}.tile_country_share GROUP BY iso
                UNION ALL
                SELECT 'outside', round(((SELECT sum(area_m2) FROM {s}.tile) - sum(area_m2))::numeric / 1e6, 3),
                       round((1 - sum(area_m2) / (SELECT sum(area_m2) FROM {s}.tile))::numeric, 5)
                FROM {s}.tile_country_share
                ORDER BY 1
                """));
        ctx.check("areaByCountry", totals);
        ctx.log("  " + c);
        ctx.log("  area by country: " + totals);
    }

    // ------------------------------------------------------------------------------------------------ land cover

    static void landCover(ReconcileContext ctx) throws Exception {
        for (String[] lc : List.of(new String[] {"water.share", "water"}, new String[] {"glacier.share", "glaciers"},
                new String[] {"forest.share", "forest"})) {
            ctx.db().exec(ctx.sql("""
                    CREATE UNLOGGED TABLE {s}.land_cover_sub AS
                    SELECT f.osm_key, p.path, sub.part, sub.geom
                    FROM stg_osm.LAND_LAYER f CROSS JOIN LATERAL ST_Dump(f.geom) p
                    CROSS JOIN LATERAL ST_Subdivide(p.geom, 1024) WITH ORDINALITY AS sub(geom, part)
                    WHERE ST_NPoints(f.geom) > 1024;
                    CREATE INDEX ON {s}.land_cover_sub USING gist (geom);
                    ANALYZE {s}.land_cover_sub;
                    INSERT INTO {s}.tile_metric (tile_idx, metric_id, value)
                    WITH clipped AS (
                        -- Smaller features use the staging index. A fully contained feature needs no overlay.
                        SELECT t.idx, p.osm_key, '{}'::int[] AS path, 0::bigint AS part,
                               CASE WHEN ST_CoveredBy(p.geom, t.geom) THEN p.geom
                                    ELSE ST_CollectionExtract(ST_Intersection(t.geom, p.geom), 3) END AS geom
                        FROM {s}.tile t JOIN stg_osm.LAND_LAYER p ON t.geom && p.geom
                        WHERE CASE WHEN ST_NPoints(p.geom) <= 1024 THEN ST_Intersects(t.geom, p.geom) ELSE false END
                        UNION ALL
                        SELECT t.idx, p.osm_key, p.path, p.part,
                               ST_CollectionExtract(ST_Intersection(t.geom, p.geom), 3)
                        FROM {s}.tile t JOIN {s}.land_cover_sub p ON ST_Intersects(t.geom, p.geom)
                    )
                    SELECT t.idx, 'METRIC', coalesce(a.area, 0) / t.area_m2
                    FROM {s}.tile t LEFT JOIN (
                        SELECT idx, ST_Area(ST_UnaryUnion(ST_Collect(geom ORDER BY osm_key, path, part))) AS area
                        FROM clipped GROUP BY idx
                    ) a ON a.idx = t.idx;
                    DROP TABLE {s}.land_cover_sub;
                    """.replace("METRIC", lc[0]).replace("LAND_LAYER", lc[1])));
        }
        ctx.check("landCover", ctx.db().query(ctx.sql("""
                SELECT metric_id, round(avg(value)::numeric, 4) AS mean_share, round(max(value)::numeric, 4) AS max_share
                FROM {s}.tile_metric WHERE metric_id IN ('water.share', 'glacier.share', 'forest.share')
                GROUP BY 1 ORDER BY 1
                """)));
    }

    /** Geometry and area per tile and OSM lake name, with overlapping polygons of the same name dissolved. */
    static void lakeAreas(ReconcileContext ctx) throws Exception {
        ctx.db().exec(ctx.sql("""
                CREATE TABLE {s}.lake_tile_area AS
                WITH clipped AS (
                    SELECT t.idx AS tile_idx, btrim(w.name) AS name, w.osm_key,
                           ST_CollectionExtract(ST_Intersection(t.geom, w.geom), 3) AS geom
                    FROM {s}.tile t JOIN stg_osm.water w ON ST_Intersects(t.geom, w.geom)
                    WHERE w.water = 'lake' AND w.name ~ '[^[:space:]]'
                ), dissolved AS (
                    SELECT tile_idx, name, ST_UnaryUnion(ST_Collect(geom ORDER BY osm_key)) AS geom
                    FROM clipped WHERE NOT ST_IsEmpty(geom) GROUP BY tile_idx, name
                )
                SELECT tile_idx, name, ST_Area(geom) / 1e6 AS area_km2, geom FROM dissolved;
                ALTER TABLE {s}.lake_tile_area ADD PRIMARY KEY (tile_idx, name);
                """));
    }

    // ------------------------------------------------------------------------------------------------ edges

    /** Road classes recorded on edges, most important first. */
    static final List<String> ROAD_CLASSES = List.of("motorway", "trunk", "primary", "secondary", "tertiary");
    static final List<String> LINE_ROAD_CLASSES = List.of("motorway", "trunk", "primary");
    static final List<String> RAIL_CLASSES = List.of("rail", "narrow_gauge");
    static final String RIVER_CLASS = "river";

    private static String tagClasses(List<String> classes) {
        return "'" + String.join("', '", classes) + "'";
    }

    static void edgeCrossings(ReconcileContext ctx) throws Exception {
        ctx.db().exec(ctx.sql("""
                CREATE TABLE {s}.edge_crossing_point AS
                WITH f AS (
                    SELECT 'road' AS kind, osm_id, highway AS class, tunnel, bridge, geom FROM stg_osm.roads
                    WHERE highway IN (ROAD_CLASSES)
                    UNION ALL
                    SELECT 'rail', osm_id, railway, tunnel, bridge, geom FROM stg_osm.rail
                    WHERE railway IN (RAIL_CLASSES) AND usage IN ('main', 'branch') AND service IS NULL),
                x AS (
                    SELECT e.tile_idx, e.dir, f.kind, f.osm_id, f.class,
                           coalesce(f.tunnel, 'no') <> 'no' AS tunnel, coalesce(f.bridge, 'no') <> 'no' AS bridge,
                           (ST_Dump(ST_Intersection(e.geom, f.geom))).geom AS g
                    FROM {s}.edge e JOIN f ON ST_Intersects(e.geom, f.geom))
                SELECT tile_idx, dir, kind, osm_id, class, tunnel, bridge,
                       ST_SnapToGrid(ST_StartPoint(g), 1.0) AS pt
                FROM x WHERE GeometryType(g) = 'LINESTRING'
                UNION ALL
                SELECT tile_idx, dir, kind, osm_id, class, tunnel, bridge, ST_SnapToGrid(g, 1.0)
                FROM x WHERE GeometryType(g) = 'POINT';
                CREATE TABLE {s}.edge_crossing AS
                SELECT c.tile_idx, c.dir,
                       (ARRAY[ROAD_CLASSES])[min(array_position(ARRAY[ROAD_CLASSES], c.class))
                           FILTER (WHERE c.kind = 'road')] AS road,
                       bool_or(c.kind = 'rail') AS rail, bool_or(c.tunnel) AS tunnel, bool_or(c.bridge) AS bridge,
                       count(DISTINCT ST_AsText(c.pt)) AS count
                FROM {s}.edge_crossing_point c
                GROUP BY c.tile_idx, c.dir;
                ALTER TABLE {s}.edge_crossing ADD PRIMARY KEY (tile_idx, dir);
                """.replace("ROAD_CLASSES", tagClasses(ROAD_CLASSES)).replace("RAIL_CLASSES", tagClasses(RAIL_CLASSES))));
        Map<String, Object> c = ctx.db().one(ctx.sql("""
                SELECT (SELECT count(*) FROM {s}.edge) AS edges, count(*) AS edges_crossed,
                       count(*) FILTER (WHERE road = 'motorway') AS motorway, count(*) FILTER (WHERE road = 'trunk') AS trunk,
                       count(*) FILTER (WHERE road = 'primary') AS primary, count(*) FILTER (WHERE road = 'secondary') AS secondary,
                       count(*) FILTER (WHERE road = 'tertiary') AS tertiary,
                       count(*) FILTER (WHERE rail) AS rail, count(*) FILTER (WHERE road IS NOT NULL AND rail) AS road_and_rail,
                       count(*) FILTER (WHERE tunnel) AS tunnel, count(*) FILTER (WHERE bridge) AS bridge,
                       sum(count) AS crossings
                FROM {s}.edge_crossing
                """));
        ctx.check("edgeCrossings", c);
        ctx.log("  " + c);
    }

    // ------------------------------------------------------------------------------------------------ lines

    static void lines(ReconcileContext ctx) throws Exception {
        String extent = "(SELECT ST_Envelope(ST_Collect(geom)) AS e FROM {s}.tile)";
        ctx.db().exec(ctx.sql("""
                CREATE TABLE {s}.line_feature (layer text NOT NULL, name text, class int NOT NULL,
                    geom geometry(LineString, 3035) NOT NULL);
                -- rivers: merged per name; class 1 for rivers with >= 50 km inside the release extent
                INSERT INTO {s}.line_feature
                WITH ext AS EXTENT,
                     m AS (SELECT name, ST_LineMerge(ST_CollectionExtract(ST_Collect(geom ORDER BY osm_id), 2)) AS geom
                           FROM stg_osm.waterways WHERE waterway = 'RIVER_CLASS' GROUP BY name),
                     c AS (SELECT m.name, ST_Intersection(m.geom, ext.e) AS geom FROM m, ext WHERE ST_Intersects(m.geom, ext.e)),
                     l AS (SELECT name, geom, ST_Length(geom) AS len FROM c)
                SELECT 'rivers', name, CASE WHEN name IS NOT NULL AND len >= 50000 THEN 1 ELSE 2 END,
                       (ST_Dump(ST_SimplifyPreserveTopology(ST_LineMerge(ST_CollectionExtract(geom, 2)), 100))).geom
                FROM l;
                -- country borders: outline of the dissolved country areas
                INSERT INTO {s}.line_feature
                WITH ext AS EXTENT
                SELECT 'borders-country', iso, 1,
                       (ST_Dump(ST_SimplifyPreserveTopology(ST_LineMerge(ST_CollectionExtract(
                           ST_Intersection(ST_Boundary(geom), ext.e), 2)), 25))).geom
                FROM {s}.country_area, ext;
                -- municipality borders, each shared boundary once
                INSERT INTO {s}.line_feature
                WITH ext AS EXTENT,
                     b AS (SELECT ST_UnaryUnion(ST_Collect(ST_Boundary(geom) ORDER BY uidx)) AS geom
                           FROM {s}.frag_src WHERE iso = ANY(MUNICIPAL_BORDER_COUNTRIES) AND kind = 'municipality'
                             AND ST_Intersects(geom, (SELECT e FROM ext)))
                SELECT 'borders-municipality', NULL, 1,
                       (ST_Dump(ST_SimplifyPreserveTopology(ST_LineMerge(ST_CollectionExtract(
                           ST_Intersection(b.geom, ext.e), 2)), 25))).geom
                FROM b, ext;
                -- major roads, merged per class and ref/name
                INSERT INTO {s}.line_feature
                WITH ext AS EXTENT,
                     m AS (SELECT highway, coalesce(ref, name) AS name,
                                  ST_LineMerge(ST_CollectionExtract(ST_Collect(ST_Intersection(r.geom, ext.e) ORDER BY osm_id), 2)) AS geom
                           FROM stg_osm.roads r, ext
                           WHERE highway IN (ROAD_CLASSES) AND ST_Intersects(r.geom, ext.e)
                           GROUP BY highway, coalesce(ref, name))
                SELECT 'roads-major', name, CASE highway WHEN 'motorway' THEN 1 WHEN 'trunk' THEN 2 ELSE 3 END,
                       (ST_Dump(ST_SimplifyPreserveTopology(ST_CollectionExtract(geom, 2), 50))).geom
                FROM m;
                -- railways (main/branch lines, standard and narrow gauge)
                INSERT INTO {s}.line_feature
                WITH ext AS EXTENT,
                     m AS (SELECT usage, name,
                                  ST_LineMerge(ST_CollectionExtract(ST_Collect(ST_Intersection(r.geom, ext.e) ORDER BY osm_id), 2)) AS geom
                           FROM stg_osm.rail r, ext
                           WHERE railway IN (RAIL_CLASSES) AND usage IN ('main', 'branch')
                             AND service IS NULL AND ST_Intersects(r.geom, ext.e)
                           GROUP BY usage, name)
                SELECT 'rail', name, CASE usage WHEN 'main' THEN 1 ELSE 2 END,
                       (ST_Dump(ST_SimplifyPreserveTopology(ST_CollectionExtract(geom, 2), 50))).geom
                FROM m;
                DELETE FROM {s}.line_feature WHERE ST_NPoints(geom) < 2 OR ST_Length(geom) = 0;
                """.replace("EXTENT", extent).replace("RIVER_CLASS", RIVER_CLASS)
                .replace("MUNICIPAL_BORDER_COUNTRIES", ReconcileContext.countryArraySql(CountryModules.boundaries(ctx.world())
                        .stream().filter(CountryModule::publishMunicipalityBorders).map(CountryModule::iso).toList()))
                .replace("ROAD_CLASSES", tagClasses(LINE_ROAD_CLASSES)).replace("RAIL_CLASSES", tagClasses(RAIL_CLASSES))));
        List<Map<String, Object>> c = ctx.db().query(ctx.sql("""
                SELECT layer, count(*) AS features, sum(ST_NPoints(geom)) AS points,
                       round(sum(ST_Length(geom))::numeric / 1000, 1) AS km
                FROM {s}.line_feature GROUP BY 1 ORDER BY 1
                """));
        ctx.check("lines", c);
        ctx.log("  " + c);
    }
}
