package dev.atlas4x.cli.reconcile;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.common.AtlasPaths;
import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.common.Workspace;
import dev.atlas4x.cli.fetch.LockFile;
import dev.atlas4x.cli.publish.Publisher;
import dev.atlas4x.cli.registry.Registry;
import dev.atlas4x.cli.release.ReleaseReader;
import dev.atlas4x.cli.rules.Deriver;
import dev.atlas4x.cli.rules.Ruleset;
import dev.atlas4x.cli.stage.Db;
import dev.atlas4x.cli.stage.Rasters;
import dev.atlas4x.cli.stage.SourceReport;
import dev.atlas4x.cli.stage.SourceStager;
import dev.atlas4x.cli.stage.StageContext;
import dev.atlas4x.cli.stage.StageRunner;
import dev.atlas4x.cli.stage.Tools;
import dev.atlas4x.cli.stage.sources.DemStager;
import dev.atlas4x.cli.stage.sources.GhslStager;
import dev.atlas4x.cli.world.RegistryAndWorldTest;
import dev.atlas4x.cli.world.World;
import dev.atlas4x.core.grid.Hex;
import java.io.StringReader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.Test;
import org.postgresql.PGConnection;
import org.postgresql.ds.PGSimpleDataSource;

/** The full production reconcile and publish sequence with tiny sources and isolated staging aliases. */
class AllocationPipelineTest {

    @Test
    void copyTextRoundTripsTabsLineBreaksAndBackslashes() throws Exception {
        String value = "a\\b\tc\nd\re";
        var source = connect();
        try (var connection = source.getConnection(); var statement = connection.createStatement()) {
            statement.execute("CREATE TEMP TABLE escaped_copy (label text, literal text, absent text)");
            var copy = connection.unwrap(PGConnection.class).getCopyAPI();
            assertEquals(1, copy.copyIn("COPY escaped_copy FROM STDIN", new StringReader(
                    Allocations.row(value, "\\N", null))));
            try (var row = statement.executeQuery("SELECT * FROM escaped_copy")) {
                assertTrue(row.next());
                assertEquals(value, row.getString("label"));
                assertEquals("\\N", row.getString("literal"));
                assertNull(row.getString("absent"));
                assertFalse(row.next());
            }
        }
    }

    private static final Path ROOT = RegistryAndWorldTest.ROOT;
    private static final String WORLD = "allocation-it";
    private static final String SCHEMA = "w_allocation_it";
    private static final String VIENNA = "AT:gem:2026:90001";
    private static final double VIENNA_POP = 1200;
    private static final double VIENNA_GDP = 12;

    @Test
    void gappedGhslMosaicPublishesMissingStatusesAndConservesViennaFallbacks() throws Exception {
        PGSimpleDataSource ds = connect();
        Db worktree = new Db(ds);
        String scratch = "atlas_allocation_it_" + UUID.randomUUID().toString().replace("-", "");
        Path data = Files.createTempDirectory(Files.createDirectories(ROOT.resolve("data")), "allocation-it-");
        try {
            worktree.exec("CREATE DATABASE " + scratch + " TEMPLATE template_postgis");
            try {
                PGSimpleDataSource isolated = new PGSimpleDataSource();
                isolated.setURL(ds.getURL());
                isolated.setDatabaseName(scratch);
                isolated.setUser(ds.getUser());
                isolated.setPassword(ds.getPassword());
                Db db = new Db(isolated);
                Flyway.configure().dataSource(isolated).schemas("meta").load().migrate();
                reconcileAndPublish(db, new Tools(ROOT, scratch, s -> { }), data);
            } finally {
                worktree.exec("DROP DATABASE " + scratch);
            }
        } finally {
            try (var paths = Files.walk(data)) {
                for (Path path : paths.sorted(Comparator.reverseOrder()).toList()) {
                    Files.delete(path);
                }
            }
        }
    }

    private static void reconcileAndPublish(Db db, Tools tools, Path data) throws Exception {
        World world = new World(1, WORLD, "Allocation integration test", "eu3035-hex5k-v1",
                new World.Bbox(List.of(4817000.0, 2807000.0, 4838000.0, 2822000.0),
                        List.of(16.1, 48.0, 16.7, 48.4), List.of(16.0, 47.9, 16.8, 48.5)),
                10000, List.of(new World.Country("AT", "full", "bev-boundaries", null)), List.of(),
                new World.Release("allocation-it-2026.1", Map.of("de", "Wien", "en", "Vienna")), null);
        AtlasPaths paths = new AtlasPaths(data, data.resolve("cache"), data);
        LockFile lock = ghslInputs(paths, tools);
        Files.createDirectories(paths.lockFile(WORLD).getParent());
        lock.write(paths.lockFile(WORLD));
        StageContext stage = new StageContext(world, paths, lock.byKey(), db, tools, s -> { });
        Map<String, SourceReport> reports = new StageRunner(stage).run(stagers());
        reports.forEach((source, report) -> assertEquals("ok", report.status(), report.toMap().toString()));
        assertTrue(reports.get("ghsl").warnings().stream().anyMatch(w -> w.contains("cover only")));

        ReconcileContext ctx = new ReconcileContext(world, paths, db, tools, SCHEMA, s -> { });
        new Reconciler(ctx).run();
        assertEquals(3.0, ((Number) db.scalar(ctx.sql("""
                SELECT l.area_km2 FROM {s}.lake_tile_area l JOIN {s}.tile t ON t.idx = l.tile_idx
                WHERE l.name = 'Test Lake' AND t.q = 640 AND t.r = 650
                """))).doubleValue(), 1e-9);
        Ruleset ruleset = Ruleset.load(ROOT.resolve("rulesets/default/ruleset.yaml"));
        new Deriver(db, SCHEMA, ruleset, s -> { }).run();
        assertEquals(1L, db.count(ctx.sql("""
                SELECT count(*) FROM {s}.derived_lake_shape
                WHERE name = 'Test Lake' AND area_km2 = 3
                  AND ST_IsValid(overview) AND ST_Covers(detail, label)
                  AND ST_Equals(detail, ST_MakeEnvelope(4824000, 2813800, 4826000, 2815300, 3035))
                """)));
        assertTrue(db.count(ctx.sql("SELECT ghsl_missing_cells FROM {s}.unit_raster WHERE unit_id = ?"), VIENNA) > 0);
        assertConserved(ctx, "pop.total", VIENNA, "area-ghsl-gap", VIENNA_POP);
        assertConserved(ctx, "gdp.total", "AT:nuts3:2024:AT130", "population-ghsl-gap", VIENNA_GDP);

        Workspace ws = new Workspace(paths, Registry.load(ROOT.resolve("sources.yaml")), world);
        Path releaseDir = new Publisher(ws, db, SCHEMA, s -> { }).publish(data.resolve("releases"),
                new Publisher.Registration(data.resolve("facts-registry.json"), true, null));
        var release = ReleaseReader.read(releaseDir);
        int covered = release.indexOf(new Hex(640, 650)).orElseThrow();
        int gapped = release.indexOf(new Hex(641, 650)).orElseThrow();
        for (String metric : List.of("built.area", "built.nres.area", "built.share", "ghsl.pop")) {
            var values = release.values(metric);
            assertFalse(values.isNull(covered), metric);
            assertTrue(values.number(covered) > 0, metric);
            assertTrue(values.isNull(gapped), metric);
            assertEquals("missing", values.status(gapped), metric);
        }
        assertTrue(release.values("pop.total").number(gapped) > 0, "Vienna fallback reaches the gapped tile");
        assertTrue(release.values("gdp.total").number(gapped) > 0, "GDP fallback reaches the gapped tile");
        var fragments = release.fragments();
        double publishedPop = 0;
        for (int i = 0; i < fragments.unit().length; i++) {
            assertEquals(VIENNA, fragments.unit()[i]);
            publishedPop += fragments.pop()[i];
        }
        assertEquals(VIENNA_POP, publishedPop, 0.1 * fragments.unit().length);
    }

    private static void assertConserved(ReconcileContext ctx, String metric, String zone, String method, double total)
            throws SQLException {
        assertEquals(total, ((Number) ctx.db().scalar(ctx.sql("""
                SELECT value FROM {s}.observation WHERE metric_id = ? AND zone_id = ?
                """), metric, zone)).doubleValue(), 1e-9);
        var allocations = ctx.db().one(ctx.sql("""
                SELECT sum(value) AS total, bool_and(method = ?) AS fallback,
                       count(*) FILTER (WHERE tile_idx IS NOT NULL AND value > 0) AS tiles
                FROM {s}.allocation WHERE metric_id = ? AND zone_id = ?
                """), method, metric, zone);
        assertEquals(total, ((Number) allocations.get("total")).doubleValue(), 1e-9);
        assertEquals(true, allocations.get("fallback"));
        assertTrue(((Number) allocations.get("tiles")).longValue() > 1);
    }

    private static LockFile ghslInputs(AtlasPaths paths, Tools tools) throws Exception {
        List<LockFile.Entry> inputs = new ArrayList<>();
        // Two adjacent 100 m source tiles cover the west. The rest of the staging bbox has no source tile.
        for (int i = 0; i < 2; i++) {
            int west = 4807000 + i * 10000;
            int east = i == 0 ? 4817000 : 4827500;
            Path tif = paths.root().resolve("west-" + i + ".tif");
            raster(tools, tif, (east - west) / 100, 350, west, east, 4);
            for (String[] asset : List.of(new String[] {"pop", "GHS_POP"}, new String[] {"built-s", "GHS_BUILT_S"},
                    new String[] {"built-s-nres", "GHS_BUILT_S_NRES"})) {
                String name = asset[1] + "_E2020_GLOBE_R2023A_54009_100_V1_0_R4_C" + (19 + i);
                Path zip = paths.rawFile("ghsl", asset[0], name + ".zip");
                Files.createDirectories(zip.getParent());
                try (var out = new ZipOutputStream(Files.newOutputStream(zip))) {
                    out.putNextEntry(new ZipEntry(name + ".tif"));
                    Files.copy(tif, out);
                    out.closeEntry();
                }
                inputs.add(new LockFile.Entry("ghsl", asset[0], zip.getFileName().toString(), "https://example.invalid",
                        null, null, Files.size(zip), Files2.sha256(zip)));
            }
        }
        return LockFile.of(WORLD, inputs);
    }

    private static void raster(Tools tools, Path target, int cols, int rows, int west, int east, int value)
            throws Exception {
        tools.gdal("gdal_create", "-q", "-of", "GTiff", "-ot", "Float32", "-outsize", Integer.toString(cols),
                Integer.toString(rows), "-burn", Integer.toString(value), "-a_srs", "EPSG:3035", "-a_ullr",
                Integer.toString(west), "2832000", Integer.toString(east), "2797000", "-a_nodata", "-200",
                target.toString());
    }

    private static List<SourceStager> stagers() {
        return List.of(
                sqlStager("bev-boundaries", """
                        CREATE TABLE {s}.state AS SELECT '9' AS state_code, 'Wien' AS name, true AS in_core, G AS geom;
                        CREATE TABLE {s}.district AS SELECT '900' AS district_code, * FROM {s}.state;
                        CREATE TABLE {s}.municipality AS SELECT '90001' AS gkz, * FROM {s}.district;
                        """.replace("G AS geom", "ST_Multi(ST_MakeEnvelope(4823000, 2813000, 4832000, 2816000, 3035)) AS geom")),
                sqlStager("swissboundaries3d", """
                        CREATE TABLE {s}.canton (code text, name text, in_core boolean, geom geometry);
                        CREATE TABLE {s}.municipality (code text, name text, in_core boolean, geom geometry,
                            kind text, country text, canton_code text);
                        """),
                sqlStager("statat-municipality-register-2026", """
                        CREATE TABLE {s}.district_nuts3 (district_code text, nuts3 text);
                        CREATE TABLE {s}.municipality (gkz text, name text, kind text, nuts3 text, nuts3_name text,
                            population_2026 int);
                        INSERT INTO {s}.municipality VALUES ('90001', 'Wien', 'municipality', 'AT130', 'Wien', 1200);
                        """),
                sqlStager("statat-population-2026", """
                        CREATE TABLE {s}.municipality_population (gkz text, year int, population int);
                        INSERT INTO {s}.municipality_population VALUES ('90001', 2026, 1200), ('90001', 2025, 1190);
                        """),
                sqlStager("li-population", "CREATE TABLE {s}.municipality_population (code text, population int)"),
                sqlStager("eurostat-gdp-nuts3", """
                        CREATE TABLE {s}.gdp_nuts3 (geo text, year int, value double precision, unit text);
                        INSERT INTO {s}.gdp_nuts3 VALUES ('AT130', 2024, 12, 'MIO_EUR');
                        """),
                new SourceStager() {
                    @Override
                    public String source() {
                        return DemStager.SOURCE;
                    }

                    @Override
                    public int stageVersion() {
                        return new DemStager().stageVersion();
                    }

                    @Override
                    public void stage(StageContext ctx, SourceReport report) throws Exception {
                        Files.createDirectories(ctx.stagingDir());
                        Path input = ctx.stagingDir().resolve("dem-native.tif");
                        raster(ctx.tools(), input, 41000 / 25, 35000 / 25, 4807000, 4848000, 200);
                        for (int step : List.of(25, 100)) {
                            String name = step == 25 ? "dem_25m.tif" : "dem_max_100m.tif";
                            Path tif = ctx.stagingDir().resolve(name);
                            Map<String, Object> description = Rasters.warpToStagingGrid(ctx, input.toString(),
                                    tif, step, step == 25 ? "bilinear" : "max", "Float32", "-9999");
                            Rasters.register(ctx, report.schema(), description);
                        }
                    }
                },
                new GhslStager(),
                sqlStager("eurostat-geostat-2021",
                        "CREATE TABLE {s}.census_grid (grd_id text, t double precision, cntr_id text, geom geometry)"),
                sqlStager("osm", """
                        CREATE TABLE {s}.water (osm_key text, water text, name text, geom geometry);
                        INSERT INTO {s}.water VALUES
                            ('w1', 'lake', 'Test Lake', ST_MakeEnvelope(4824000, 2813800, 4826000, 2815300, 3035)),
                            ('r1', 'lake', 'Test Lake', ST_MakeEnvelope(4824500, 2814000, 4825500, 2815000, 3035));
                        CREATE TABLE {s}.glaciers (LIKE {s}.water);
                        CREATE TABLE {s}.forest (LIKE {s}.water);
                        CREATE TABLE {s}.roads (osm_id bigint, highway text, tunnel text, bridge text,
                            ref text, name text, geom geometry);
                        CREATE TABLE {s}.rail (osm_id bigint, railway text, tunnel text, bridge text, usage text,
                            service text, name text, geom geometry);
                        CREATE TABLE {s}.waterways (osm_id bigint, waterway text, name text, geom geometry);
                        """));
    }

    private static SourceStager sqlStager(String source, String sql) {
        return new SourceStager() {
            @Override
            public String source() {
                return source;
            }

            @Override
            public void stage(StageContext ctx, SourceReport report) throws SQLException {
                ctx.db().exec(sql.replace("{s}", report.schema()));
            }
        };
    }

    private static PGSimpleDataSource connect() throws Exception {
        String url = System.getenv("ATLAS_JDBC_URL");
        Assumptions.assumeTrue(url != null && !url.isBlank(), "ATLAS_JDBC_URL not set");
        Map<String, String> env = Files.exists(ROOT.resolve(".env")) ? Files.readAllLines(ROOT.resolve(".env")).stream()
                .filter(line -> line.matches("POSTGRES_(USER|PASSWORD)=.*"))
                .map(line -> line.split("=", 2)).collect(java.util.stream.Collectors.toMap(a -> a[0], a -> a[1]))
                : Map.of();
        PGSimpleDataSource ds = new PGSimpleDataSource();
        ds.setURL(url);
        ds.setUser(System.getenv().getOrDefault("ATLAS_DB_USER", env.getOrDefault("POSTGRES_USER", "atlas")));
        ds.setPassword(System.getenv().getOrDefault("ATLAS_DB_PASSWORD", env.getOrDefault("POSTGRES_PASSWORD", "")));
        try (Connection c = ds.getConnection()) {
            Assumptions.assumeTrue(c.isValid(5), "database not reachable");
        } catch (SQLException e) {
            Assumptions.abort("database not reachable: " + e.getMessage());
        }
        return ds;
    }
}
