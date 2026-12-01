package dev.atlas4x.cli.reconcile;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.common.AtlasPaths;
import dev.atlas4x.cli.common.Workspace;
import dev.atlas4x.cli.publish.Publisher;
import dev.atlas4x.cli.stage.Db;
import dev.atlas4x.cli.stage.Tools;
import dev.atlas4x.cli.world.RegistryAndWorldTest;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.Test;
import org.postgresql.ds.PGSimpleDataSource;

/**
 * The lake rule in {@link Allocations#popMetrics} (scratch schema of this worktree's database; skipped without
 * ATLAS_JDBC_URL), the publisher's apportioned fragment populations, and the cross-check tolerance.
 *
 * <pre>
 * t0: AT 1.0                       → value
 * t1: AT 0.30, undetermined 0.55   → majority lake: outside, AT fragment keeps its 12.34 persons in the fragments
 * t2: AT 0.40, CH 0.20, und 0.35   → known 0.60 &gt; 0.35: value
 * t3: no country                   → outside
 * </pre>
 */
class LakeAndCrossCheckTest {

    static final String SCHEMA = "w_lake_test";
    static Db db;

    static Db connect() throws Exception {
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
        return new Db(ds);
    }

    @AfterAll
    static void dropSchema() throws Exception {
        if (db != null) {
            db.exec("DROP SCHEMA IF EXISTS " + SCHEMA + " CASCADE");
        }
    }

    @Test
    void majorityLakeTilesAreOutsideAndKeepTheirContributions() throws Exception {
        db = connect();
        Path root = RegistryAndWorldTest.ROOT;
        Workspace ws = Workspace.load(root, "fixture");
        ReconcileContext ctx = new ReconcileContext(ws.world(), new AtlasPaths(root, root, root.resolve("data")), db,
                new Tools(root, "unused", l -> { }), SCHEMA, l -> { });
        db.exec("DROP SCHEMA IF EXISTS " + SCHEMA + " CASCADE; CREATE SCHEMA " + SCHEMA);
        db.exec(ctx.sql("""
                CREATE TABLE {s}.tile (idx int PRIMARY KEY, area_m2 double precision NOT NULL);
                INSERT INTO {s}.tile VALUES (0, 1e6), (1, 1e6), (2, 1e6), (3, 1e6);
                CREATE TABLE {s}.tile_country_share (tile_idx int, iso text, share double precision);
                INSERT INTO {s}.tile_country_share VALUES (0, 'AT', 1), (1, 'AT', 0.30), (1, 'undetermined', 0.55),
                    (2, 'AT', 0.40), (2, 'CH', 0.20), (2, 'undetermined', 0.35);
                CREATE TABLE {s}.fragment (tile_idx int, unit_id text, iso text, area_share double precision);
                INSERT INTO {s}.fragment VALUES (0, 'AT:gem:2026:1', 'AT', 1), (1, 'AT:gem:2026:1', 'AT', 0.3),
                    (2, 'AT:gem:2026:1', 'AT', 0.4), (2, 'CH:gem:2026:2', 'CH', 0.2);
                """));
        Allocations.createTables(ctx);
        TileMetrics.create(ctx);
        db.exec(ctx.sql("""
                INSERT INTO {s}.observation VALUES
                    ('pop.total', 'AT:gem:2026:1', 112.38, NULL, 'statat-population-2026', '2026-01-01'),
                    ('pop.total', 'census:c', 5.06, NULL, 'eurostat-geostat-2021', '2021-01-01');
                INSERT INTO {s}.allocation VALUES
                    ('pop.total', 'AT:gem:2026:1', 'AT:gem:2026:1', 0, 'ghsl-pop', 1, 90),
                    ('pop.total', 'AT:gem:2026:1', 'AT:gem:2026:1', 1, 'ghsl-pop', 1, 12.34),
                    ('pop.total', 'AT:gem:2026:1', 'AT:gem:2026:1', 2, 'ghsl-pop', 1, 10.04),
                    ('pop.total', 'census:c', 'CH:gem:2026:2', 2, 'census-area', 1, 5.06);
                """));
        Allocations.popMetrics(ctx, 4);
        List<Map<String, Object>> rows = db.query(ctx.sql(
                "SELECT tile_idx, value, status FROM {s}.tile_metric WHERE metric_id = 'pop.total' ORDER BY tile_idx"));
        assertEquals(90.0, ((Number) rows.get(0).get("value")).doubleValue(), 1e-9);
        assertNull(rows.get(1).get("value"));
        assertEquals("outside", rows.get(1).get("status"));
        assertEquals(15.1, ((Number) rows.get(2).get("value")).doubleValue(), 1e-9);
        assertNull(rows.get(2).get("status"));
        assertEquals("outside", rows.get(3).get("status"));
        assertEquals("outside", db.scalar(ctx.sql(
                "SELECT status FROM {s}.tile_metric WHERE metric_id = 'pop.density' AND tile_idx = 1")));

        // fragments: the lake tile keeps the AT contribution, the mixed tile's fragments sum to its published 15.1
        // (AT first: 10.0 as in an AT-only world, CH takes the rest: 5.1), no weights on the lake tile
        db.exec(ctx.sql("INSERT INTO {s}.tile_metric VALUES (0, 'gdp.total', NULL, 'missing'), "
                + "(1, 'gdp.total', NULL, 'outside'), (2, 'gdp.total', NULL, 'missing'), (3, 'gdp.total', NULL, 'outside')"));
        Map<String, Object> f = new Publisher(ws, db, SCHEMA, l -> { }).fragments();
        assertEquals("[90, 12.3, 10, 5.1]", plain((List<?>) f.get("pop")));
        assertEquals("[1, 0, 0.6649, 0.3351]", plain((List<?>) f.get("popWeight")));
        assertEquals("[null, null, null, null]", plain((List<?>) f.get("gdp")));
    }

    @Test
    void crossCheckToleranceIsRelativeAndRejectsOneSidedValues() {
        assertEquals(0, RasterFacts.centreDiff(0, 0.0));
        assertEquals(0, RasterFacts.centreDiff(Double.NaN, Double.NaN));
        assertTrue(RasterFacts.centreDiff(10536.236, 10536.236 * (1 + 1e-12)) <= RasterFacts.CENTRE_TOLERANCE);
        assertTrue(RasterFacts.centreDiff(10536.236, 10549.683) > RasterFacts.CENTRE_TOLERANCE,
                "the fractional-pixel difference would fail the centre check");
        assertTrue(Double.isNaN(RasterFacts.centreDiff(5.0, null)));
        assertTrue(!(RasterFacts.centreDiff(5.0, Double.NaN) <= RasterFacts.CENTRE_TOLERANCE));
    }

    private static String plain(List<?> l) {
        return l.stream().map(v -> v == null ? "null" : ((java.math.BigDecimal) v).stripTrailingZeros().toPlainString())
                .toList().toString();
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
