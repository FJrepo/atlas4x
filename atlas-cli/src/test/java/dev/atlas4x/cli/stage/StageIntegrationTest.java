package dev.atlas4x.cli.stage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.common.AtlasPaths;
import dev.atlas4x.cli.world.RegistryAndWorldTest;
import dev.atlas4x.cli.world.World;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.postgresql.ds.PGSimpleDataSource;

/**
 * Stages a tiny synthetic GeoJSON (WGS84) and CSV through the production path (Flyway meta schema, StageRunner,
 * ogr2ogr via scripts/gdal.sh, CsvLoader, table statistics, meta.source_snapshot) into this worktree's database.
 * Skipped unless ATLAS_JDBC_URL is set (source &lt;(scripts/worktree-env.sh)) and the database is reachable.
 */
class StageIntegrationTest {

    static final Path ROOT = RegistryAndWorldTest.ROOT;
    static final String SOURCE = "test-synthetic";
    static final String WORLD = "stage-it";
    static Db db;
    static Path dataDir;

    @BeforeEach
    void connectForTest() throws Exception {
        connect();
    }

    static void connect() throws Exception {
        if (db != null) {
            return;
        }
        String url = System.getenv("ATLAS_JDBC_URL");
        Assumptions.assumeTrue(url != null && !url.isBlank(), "ATLAS_JDBC_URL not set: run source <(scripts/worktree-env.sh)");
        PGSimpleDataSource ds = new PGSimpleDataSource();
        ds.setURL(url);
        ds.setUser(env("ATLAS_DB_USER", dotEnv("POSTGRES_USER", "atlas")));
        ds.setPassword(env("ATLAS_DB_PASSWORD", dotEnv("POSTGRES_PASSWORD", "")));
        try (Connection c = ds.getConnection()) {
            Assumptions.assumeTrue(c.isValid(5), "database not reachable");
        } catch (java.sql.SQLException e) {
            Assumptions.abort("database not reachable: " + e.getMessage());
        }
        Flyway.configure().dataSource(ds).schemas("meta").createSchemas(true).load().migrate();
        db = new Db(ds);
        dataDir = ROOT.resolve("data");
    }

    @AfterAll
    static void cleanUp() throws Exception {
        if (db != null) {
            cleanMeta(db, SOURCE, WORLD);
        }
        if (dataDir != null && Files.exists(dataDir.resolve("staging").resolve(WORLD))) {
            try (Stream<Path> s = Files.walk(dataDir.resolve("staging").resolve(WORLD))) {
                s.sorted(Comparator.reverseOrder()).forEach(p -> p.toFile().delete());
            }
        }
    }

    @Test
    void stagesSyntheticGeoJsonAndCsv() throws Exception {
        World world = new World(1, WORLD, "integration test", "eu3035-hex5k-v1",
                new World.Bbox(List.of(4271000.0, 2631000.0, 4352000.0, 2724000.0), List.of(9.35, 46.80, 10.40, 47.62),
                        List.of(9.20, 46.69, 10.55, 47.72)), 10000, List.of(), List.of());
        AtlasPaths paths = new AtlasPaths(ROOT, ROOT.resolve("data/staging/" + WORLD + "/cache"), dataDir);
        Tools tools = new Tools(ROOT, Tools.dbNameOf(System.getenv("ATLAS_JDBC_URL")), l -> { });
        StageContext ctx = new StageContext(world, paths, Map.of(), db, tools, l -> { });
        Path in = ctx.tmpDir("input");
        Path geojson = in.resolve("places.geojson");
        // Feldkirch (inside the fixture), Bregenz (inside), and a point far outside (Vienna) that must be filtered.
        Files.writeString(geojson, """
                {"type":"FeatureCollection","features":[
                 {"type":"Feature","properties":{"name":"Feldkirch","gkz":"80404"},"geometry":{"type":"Point","coordinates":[9.6,47.24]}},
                 {"type":"Feature","properties":{"name":"Bregenz","gkz":"80207"},"geometry":{"type":"Point","coordinates":[9.75,47.505]}},
                 {"type":"Feature","properties":{"name":"Wien","gkz":"90001"},"geometry":{"type":"Point","coordinates":[16.37,48.21]}}]}
                """);
        Path csv = in.resolve("values.csv");
        Files.writeString(csv, "GKZ;Name;Wert\n80404;Feldkirch;35000\n80207;Bregenz;30000\n", StandardCharsets.UTF_8);

        SourceStager synthetic = new SourceStager() {
            @Override
            public String source() {
                return SOURCE;
            }

            @Override
            public void stage(StageContext c, SourceReport report) throws Exception {
                List<String> extra = new java.util.ArrayList<>(List.of("-s_srs", "EPSG:4326"));
                extra.addAll(c.spatialFilterArgs());
                c.ogrToPostgis(geojson.toString(), null, report.schema(), "places", extra);
                long rows = CsvLoader.load(c.db(), csv, StandardCharsets.UTF_8, ';', report.schema(), "values_raw");
                report.check("csvRows", rows);
            }
        };
        Map<String, SourceReport> reports = new StageRunner(ctx).run(List.of(synthetic));
        SourceReport r = reports.get(SOURCE);
        assertEquals("ok", r.status(), String.valueOf(r.toMap().get("error")));
        assertEquals(2L, r.checks().get("csvRows"));

        Map<String, Object> places = r.tables().stream().filter(t -> t.get("name").equals("places")).findFirst().orElseThrow();
        assertEquals(2L, places.get("rows"), "the point outside bbox + halo is filtered");
        @SuppressWarnings("unchecked")
        Map<String, Object> geom = (Map<String, Object>) places.get("geometry");
        assertEquals(true, geom.get("crsOk"));
        assertEquals(0L, geom.get("nullGeoms"));
        assertEquals(0L, geom.get("invalidGeoms"));
        assertEquals(0L, geom.get("outsideStagingBbox"));

        // Axis order: GDAL output (x = easting) equals PostGIS' own transform of lon/lat.
        double diff = ((Number) db.scalar("SELECT ST_Distance(p.geom, ST_Transform(ST_SetSRID(ST_MakePoint(9.6, 47.24), 4326), 3035)) "
                + "FROM stg_test_synthetic.places p WHERE name = 'Feldkirch'")).doubleValue();
        assertTrue(diff < 0.01, "GDAL and PostGIS transforms differ by " + diff + " m");
        double x = ((Number) db.scalar("SELECT ST_X(geom) FROM stg_test_synthetic.places WHERE name = 'Feldkirch'")).doubleValue();
        assertTrue(x > 4271000 && x < 4352000, "easting expected, got " + x);

        Map<String, SourceReport> again = new StageRunner(ctx).run(List.of(synthetic));
        assertEquals("ok", again.get(SOURCE).status(), "re-staging resets the schema");
        assertEquals(2L, db.count("SELECT count(*) FROM stg_test_synthetic.values_raw"));
        assertEquals(30000L, db.count("SELECT wert::bigint FROM stg_test_synthetic.values_raw WHERE gkz = '80207'"));
        assertEquals(2L, db.count("SELECT count(*) FROM meta.source_snapshot WHERE world = ? AND source_id = ? AND status = 'ok'",
                WORLD, SOURCE));
        assertEquals(1L, db.count("SELECT count(*) FROM meta.current_source_snapshot WHERE world = ?", WORLD));

        // generations: stg_test_synthetic shows the second one (views), the first was dropped as superseded
        long current = db.count("SELECT generation_id FROM meta.current_source_snapshot WHERE world = ?", WORLD);
        assertEquals(current, db.count("SELECT generation_id FROM meta.active_generation WHERE source_id = ?", SOURCE));
        assertEquals(List.of("stg_test_synthetic__g" + current), db.query("SELECT nspname FROM pg_namespace WHERE "
                + "nspname LIKE 'stg\\_test\\_synthetic\\_\\_g%'").stream().map(m -> m.get("nspname")).toList());
        assertEquals(2L, db.count("SELECT count(*) FROM information_schema.views WHERE table_schema = "
                + "'stg_test_synthetic'"));
        assertEquals("dropped", db.scalar("SELECT status FROM meta.staging_generation WHERE source_id = ? AND id < ? "
                + "ORDER BY id DESC LIMIT 1", SOURCE, current));

        // a failing restage drops its own generation and leaves the active one (and its data) untouched
        SourceStager broken = new SourceStager() {
            @Override
            public String source() {
                return SOURCE;
            }

            @Override
            public void stage(StageContext c, SourceReport report) throws Exception {
                db.exec("CREATE TABLE " + report.schema() + ".values_raw AS SELECT 'half'::text AS gkz");
                throw new IllegalStateException("simulated failure halfway");
            }
        };
        Map<String, SourceReport> bad = new StageRunner(ctx).run(List.of(broken));
        assertEquals("failed", bad.get(SOURCE).status());
        assertEquals(current, db.count("SELECT generation_id FROM meta.active_generation WHERE source_id = ?", SOURCE));
        assertEquals(current, db.count("SELECT generation_id FROM meta.current_source_snapshot WHERE world = ?", WORLD));
        assertEquals(2L, db.count("SELECT count(*) FROM stg_test_synthetic.values_raw"));
        assertEquals(1L, db.count("SELECT count(*) FROM pg_namespace WHERE nspname LIKE 'stg\\_test\\_synthetic\\_\\_g%'"));
    }

    @Test
    void aRawFileWhoseSha256DiffersFromTheLockIsNotStaged() throws Exception {
        String source = "test-sha";
        String world = "stage-it-sha";
        Path cache = dataDir.resolve("staging").resolve(world).resolve("cache");
        AtlasPaths paths = new AtlasPaths(ROOT, cache, dataDir);
        Path raw = paths.rawFile(source, "a", "f.csv");
        Files.createDirectories(raw.getParent());
        Files.writeString(raw, "GKZ;Wert\n80404;1\n");
        // same size, different bytes than pinned
        String pinned = dev.atlas4x.cli.common.Files2.sha256("GKZ;Wert\n80404;2\n");
        dev.atlas4x.cli.fetch.LockFile.Entry e = new dev.atlas4x.cli.fetch.LockFile.Entry(source, "a", "f.csv",
                "https://example.org/f.csv", null, null, Files.size(raw), pinned);
        World w = new World(1, world, "sha test", "eu3035-hex5k-v1",
                new World.Bbox(List.of(4271000.0, 2631000.0, 4352000.0, 2724000.0), List.of(9.35, 46.80, 10.40, 47.62),
                        List.of(9.20, 46.69, 10.55, 47.72)), 10000, List.of(), List.of());
        Tools tools = new Tools(ROOT, Tools.dbNameOf(System.getenv("ATLAS_JDBC_URL")), l -> { });
        StageContext ctx = new StageContext(w, paths, Map.of(e.key(), e), db, tools, l -> { });
        boolean[] ran = {false};
        SourceStager s = new SourceStager() {
            @Override
            public String source() {
                return source;
            }

            @Override
            public void stage(StageContext c, SourceReport report) {
                ran[0] = true;
            }
        };
        try {
            Map<String, SourceReport> r = new StageRunner(ctx).run(List.of(s));
            assertEquals("failed", r.get(source).status());
            assertTrue(String.valueOf(r.get(source).toMap().get("error")).contains("SHA-256"),
                    String.valueOf(r.get(source).toMap().get("error")));
            assertEquals(false, ran[0], "the stager must not run on unverified input");
            assertEquals(0L, db.count("SELECT count(*) FROM meta.staging_generation WHERE source_id = ?", source));
        } finally {
            cleanMeta(db, source, world);
            try (Stream<Path> st = Files.walk(dataDir.resolve("staging").resolve(world))) {
                st.sorted(Comparator.reverseOrder()).forEach(p -> p.toFile().delete());
            }
        }
    }

    /** Removes a test source's staging generations, alias schema and meta rows of a test world. */
    static void cleanMeta(Db db, String source, String world) throws Exception {
        for (Map<String, Object> r : db.query("SELECT nspname FROM pg_namespace WHERE nspname = ? OR nspname LIKE ?",
                StageContext.schemaFor(source), StageContext.schemaFor(source) + "\\_\\_g%")) {
            db.exec("DROP SCHEMA IF EXISTS " + r.get("nspname") + " CASCADE");
        }
        db.update("DELETE FROM meta.active_generation WHERE source_id = ?", source);
        db.update("DELETE FROM meta.stage_run WHERE world = ?", world);
        db.update("DELETE FROM meta.source_snapshot WHERE source_id = ?", source);
        db.update("DELETE FROM meta.staging_generation WHERE source_id = ?", source);
    }

    static String env(String name, String fallback) {
        String v = System.getenv(name);
        return v == null || v.isBlank() ? fallback : v;
    }

    static String dotEnv(String key, String fallback) {
        try {
            for (String line : Files.readAllLines(ROOT.resolve(".env"))) {
                if (line.startsWith(key + "=")) {
                    return line.substring(key.length() + 1).replaceAll("^\"|\"$", "");
                }
            }
        } catch (java.io.IOException e) {
            // no .env: fall through
        }
        return fallback;
    }
}
