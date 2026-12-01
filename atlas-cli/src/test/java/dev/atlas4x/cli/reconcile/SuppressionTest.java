package dev.atlas4x.cli.reconcile;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.common.AtlasPaths;
import dev.atlas4x.cli.common.Workspace;
import dev.atlas4x.cli.facts.MetricCatalog;
import dev.atlas4x.cli.publish.JsonText;
import dev.atlas4x.cli.publish.Publisher;
import dev.atlas4x.cli.stage.Db;
import dev.atlas4x.cli.stage.Tools;
import dev.atlas4x.cli.world.RegistryAndWorldTest;
import dev.atlas4x.core.stats.ClassBreaks;
import java.math.BigDecimal;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.postgresql.ds.PGSimpleDataSource;

/**
 * Tests suppression during reconciliation (docs/pipeline.md#reconcile). A synthetic world in a scratch schema runs the
 * production code path for CH population (census grid → observation → allocation → tile value, {@link Allocations})
 * and the publisher's metric and fragment files. Skipped unless ATLAS_JDBC_URL is set and the database is reachable.
 *
 * <pre>
 * x (m):  0 ──── 1000 ──── 2000 ── 2500 ── 3000 ──── 4000
 * tile:   │  t0      │  t1      │  t2 (CH | AT)  │  t3      │
 * unit:   CH:gem:2026:9001 (0–2500)        AT:gem:2026:99001 (2500–4000)
 * census: c0 = 120 │ c1 = -9999 │ c2 = -8888 (CNTR_ID AT-CH)
 * AT municipality: 1000 persons, 200 on t2 and 800 on t3
 * </pre>
 */
class SuppressionTest {

    static final String SCHEMA = "w_suppression_test";
    static Db db;

    @BeforeEach
    void connect() throws Exception {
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
        db = new Db(ds);
    }

    @AfterAll
    static void dropSchema() throws Exception {
        if (db != null) {
            db.exec("DROP SCHEMA IF EXISTS " + SCHEMA + " CASCADE");
        }
    }

    private static String plain(Object v) {
        return v == null ? "null" : ((BigDecimal) v).stripTrailingZeros().toPlainString();
    }

    @Test
    void crossBorderCensusCellAllocatesOnlyToItsListedFogCountries() throws Exception {
        Path root = RegistryAndWorldTest.ROOT;
        Workspace ws = Workspace.load(root, "at");
        ReconcileContext ctx = new ReconcileContext(ws.world(), ws.paths(), db, new Tools(root, "unused", l -> { }),
                SCHEMA, l -> { });
        db.exec(ctx.sql("""
                DROP SCHEMA IF EXISTS {s} CASCADE;
                CREATE SCHEMA {s};
                CREATE TABLE {s}.frag_src AS
                SELECT unit_id, iso, kind, ST_Multi(ST_MakeEnvelope(x, 0, x + 250, 1000, 3035)) AS geom
                FROM (VALUES ('a', 'AT', 'municipality', 0), ('d', 'DE', 'country', 250),
                             ('l', 'LI', 'municipality', 500), ('s', 'SK', 'country', 750)) v(unit_id, iso, kind, x);
                CREATE TABLE {s}.fragment AS SELECT 0 AS tile_idx, unit_id, iso, geom FROM {s}.frag_src;
                CREATE TABLE {s}.census_src AS
                SELECT 'border' AS grd_id, 120 AS t, 'AT-DE-LI' AS cntr_id, ST_MakeEnvelope(0, 0, 1000, 1000, 3035) AS geom;
                """));
        Allocations.createTables(ctx);

        Allocations.censusFog(ctx, SCHEMA + ".census_src", null);

        assertEquals(750000.0, db.scalar(ctx.sql("SELECT denom_m2 FROM {s}.census_cell")));
        assertEquals(List.of(Map.of("unit_id", "d", "value", 40.0), Map.of("unit_id", "l", "value", 40.0)),
                db.query(ctx.sql("SELECT unit_id, value FROM {s}.allocation ORDER BY unit_id")));
    }

    @Test
    void unloadedCountryContributesLandToDenominatorOnly() throws Exception {
        Path root = RegistryAndWorldTest.ROOT;
        Workspace ws = Workspace.load(root, "at");
        ReconcileContext ctx = new ReconcileContext(ws.world(), ws.paths(), db, new Tools(root, "unused", l -> { }),
                SCHEMA, l -> { });
        db.exec(ctx.sql("""
                DROP SCHEMA IF EXISTS {s} CASCADE;
                CREATE SCHEMA {s};
                CREATE TABLE {s}.frag_src AS
                SELECT 'slovenia' AS unit_id, 'SI' AS iso, 'country' AS kind,
                       ST_MakeEnvelope(0, 0, 45, 1000, 3035) AS geom;
                CREATE TABLE {s}.fragment AS SELECT 0 AS tile_idx, unit_id, iso, geom FROM {s}.frag_src;
                CREATE TABLE {s}.census_src AS
                SELECT 'border' AS grd_id, 40 AS t, 'HR-SI' AS cntr_id,
                       ST_MakeEnvelope(0, 0, 1000, 1000, 3035) AS geom;
                CREATE TABLE {s}.footprints AS
                SELECT 'HR' AS iso, ST_MakeEnvelope(45, 0, 1000, 1000, 3035) AS geom;
                """));
        Allocations.createTables(ctx);

        Allocations.censusFog(ctx, SCHEMA + ".census_src", SCHEMA + ".footprints");

        assertEquals(1000000.0, db.scalar(ctx.sql("SELECT denom_m2 FROM {s}.census_cell")));
        var allocations = db.query(ctx.sql("SELECT unit_id, weight, value FROM {s}.allocation"));
        assertEquals(1, allocations.size());
        assertEquals("slovenia", allocations.getFirst().get("unit_id"));
        assertEquals(0.045, ((Number) allocations.getFirst().get("weight")).doubleValue(), 1e-9);
        assertEquals(1.8, ((Number) allocations.getFirst().get("value")).doubleValue(), 1e-9);
    }

    @Test
    void suppressedAndMissingCellsStaySuppressedThroughTotalsRankingAndExport() throws Exception {
        Path root = RegistryAndWorldTest.ROOT;
        Workspace ws = Workspace.load(root, "fixture");
        ReconcileContext ctx = new ReconcileContext(ws.world(), new AtlasPaths(root, root, root.resolve("data")), db,
                new Tools(root, "unused", l -> { }), SCHEMA, l -> { });
        db.exec("DROP SCHEMA IF EXISTS " + SCHEMA + " CASCADE; CREATE SCHEMA " + SCHEMA);
        db.exec(ctx.sql("""
                CREATE TABLE {s}.tile (idx int PRIMARY KEY, area_m2 double precision NOT NULL);
                INSERT INTO {s}.tile VALUES (0, 1e6), (1, 1e6), (2, 1e6), (3, 1e6);
                CREATE TABLE {s}.frag_src (unit_id text, iso text, kind text, geom geometry(MultiPolygon, 3035));
                INSERT INTO {s}.frag_src VALUES ('CH:gem:2026:9001', 'CH', 'municipality', $0_2500$),
                                                ('AT:gem:2026:99001', 'AT', 'municipality', $2500_4000$);
                CREATE TABLE {s}.fragment (tile_idx int, unit_id text, iso text, area_share double precision,
                                           geom geometry(MultiPolygon, 3035));
                INSERT INTO {s}.fragment VALUES (0, 'CH:gem:2026:9001', 'CH', 1, $0_1000$),
                    (1, 'CH:gem:2026:9001', 'CH', 1, $1000_2000$), (2, 'CH:gem:2026:9001', 'CH', 0.5, $2000_2500$),
                    (2, 'AT:gem:2026:99001', 'AT', 0.5, $2500_3000$), (3, 'AT:gem:2026:99001', 'AT', 1, $3000_4000$);
                CREATE TABLE {s}.tile_country_share (tile_idx int, iso text, share double precision);
                INSERT INTO {s}.tile_country_share VALUES (0, 'CH', 1), (1, 'CH', 1), (2, 'CH', 0.5), (2, 'AT', 0.5),
                    (3, 'AT', 1);
                CREATE TABLE {s}.census_src (grd_id text, t double precision, cntr_id text,
                                             geom geometry(Polygon, 3035));
                INSERT INTO {s}.census_src VALUES
                    ('c0', 120, 'CH', ST_MakeEnvelope(0, 0, 1000, 1000, 3035)),
                    ('c1', -9999, 'CH', ST_MakeEnvelope(1000, 0, 2000, 1000, 3035)),
                    ('c2', -8888, 'AT-CH', ST_MakeEnvelope(2000, 0, 3000, 1000, 3035));
                """.replaceAll("\\$(\\d+)_(\\d+)\\$", "ST_Multi(ST_MakeEnvelope($1, 0, $2, 1000, 3035))")));
        Allocations.createTables(ctx);
        TileMetrics.create(ctx);
        // the AT municipality (allocated as in production by Allocations.population; here given directly)
        db.exec(ctx.sql("""
                INSERT INTO {s}.observation VALUES ('pop.total', 'AT:gem:2026:99001', 1000, NULL, 'statat-population-2026',
                    '2026-01-01');
                INSERT INTO {s}.allocation VALUES
                    ('pop.total', 'AT:gem:2026:99001', 'AT:gem:2026:99001', 2, 'ghsl-pop', 1, 200),
                    ('pop.total', 'AT:gem:2026:99001', 'AT:gem:2026:99001', 3, 'ghsl-pop', 4, 800);
                """));

        Allocations.censusFog(ctx, SCHEMA + ".census_src", null);
        Allocations.popMetrics(ctx, 4);

        // observations keep the source's codes as statuses, without a value
        assertEquals("suppressed", db.scalar(ctx.sql("SELECT status FROM {s}.observation WHERE zone_id = 'census:c2'")));
        assertEquals("missing", db.scalar(ctx.sql("SELECT status FROM {s}.observation WHERE zone_id = 'census:c1'")));
        assertNull(db.scalar(ctx.sql("SELECT value FROM {s}.observation WHERE zone_id = 'census:c2'")));
        assertEquals(0L, db.count(ctx.sql("SELECT count(*) FROM {s}.allocation WHERE zone_id IN ('census:c1', "
                + "'census:c2') AND value IS NOT NULL")), "no allocated amount from a suppressed or missing cell");

        // tile values: t1 missing, t2 suppressed (its known Austrian 200 is not shown either), t0 and t3 normal
        List<Map<String, Object>> rows = db.query(ctx.sql(
                "SELECT tile_idx, value, status FROM {s}.tile_metric WHERE metric_id = 'pop.total' ORDER BY tile_idx"));
        assertEquals(120.0, ((Number) rows.get(0).get("value")).doubleValue(), 1e-9);
        assertNull(rows.get(1).get("value"));
        assertEquals("missing", rows.get(1).get("status"));
        assertNull(rows.get(2).get("value"));
        assertEquals("suppressed", rows.get(2).get("status"));
        assertEquals(800.0, ((Number) rows.get(3).get("value")).doubleValue(), 1e-9);
        assertEquals("suppressed", db.scalar(ctx.sql(
                "SELECT status FROM {s}.tile_metric WHERE metric_id = 'pop.density' AND tile_idx = 2")));

        // export: the published file carries the statuses; the class breaks (ranking) use the present values only
        Publisher.MetricFile f = Publisher.metricFile(MetricCatalog.metric("pop.total"), rows);
        String json = JsonText.write(f.json());
        assertTrue(json.contains("\"values\": [120, null, null, 800]"), json);
        assertTrue(json.contains("\"1\": \"missing\"") && json.contains("\"2\": \"suppressed\""), json);
        assertArrayEquals(ClassBreaks.niceQuantiles(new double[] {120, 800}, 6), f.breaks());

        // totals: Σ of the published values = Σ of the allocations on tiles with a value (what atlas verify and the
        // populationTotal canary compare); neither contains anything of c1/c2 or the suppressed tile
        double published = 0;
        for (Object v : (List<?>) f.json().get("values")) {
            published += v == null ? 0 : ((BigDecimal) v).doubleValue();
        }
        double facts = ((Number) db.scalar(ctx.sql("""
                SELECT sum(a.value) FROM {s}.allocation a WHERE a.metric_id = 'pop.total' AND a.tile_idx IS NOT NULL
                  AND EXISTS (SELECT 1 FROM {s}.tile_metric m WHERE m.metric_id = 'pop.total'
                              AND m.tile_idx = a.tile_idx AND m.value IS NOT NULL)
                """))).doubleValue();
        assertEquals(920.0, published, 1e-9);
        assertEquals(published, facts, 1e-9);
        // municipal conservation is unaffected: the AT municipality's 1000 persons are all allocated
        assertEquals(1000.0, ((Number) db.scalar(ctx.sql("SELECT sum(value) FROM {s}.allocation WHERE zone_id = "
                + "'AT:gem:2026:99001'"))).doubleValue(), 1e-9);

        // fragments: no weights on tiles without pop.total; the fragment fed by a suppressed or missing cell has no
        // value, the complete Austrian fragment keeps its own (it is not the suppressed amount)
        Map<String, Object> frags = new Publisher(ws, db, SCHEMA, l -> { }).fragments();
        List<?> pop = (List<?>) frags.get("pop");
        List<?> weight = (List<?>) frags.get("popWeight");
        List<?> unit = (List<?>) frags.get("unit");
        List<?> tile = (List<?>) frags.get("tile");
        List<String> got = new ArrayList<>();
        for (int i = 0; i < pop.size(); i++) {
            got.add(tile.get(i) + " " + unit.get(i) + " pop=" + plain(pop.get(i)) + " w=" + plain(weight.get(i)));
        }
        assertEquals(List.of("0 CH:gem:2026:9001 pop=120 w=1", "1 CH:gem:2026:9001 pop=null w=0",
                "2 AT:gem:2026:99001 pop=200 w=0", "2 CH:gem:2026:9001 pop=null w=0",
                "3 AT:gem:2026:99001 pop=800 w=1"), got);
    }

    private static String env(String k, String def) {
        String v = System.getenv(k);
        return v == null || v.isBlank() ? def : v;
    }

    private static String dotEnv(String key, String def) {
        try {
            for (String line : Files.readAllLines(RegistryAndWorldTest.ROOT.resolve(".env"))) {
                if (line.startsWith(key + "=")) {
                    return line.substring(key.length() + 1).trim();
                }
            }
        } catch (java.io.IOException e) {
            return def;
        }
        return def;
    }
}
