package dev.atlas4x.cli.countries.at;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import dev.atlas4x.cli.common.AtlasPaths;
import dev.atlas4x.cli.facts.LabourMetrics;
import dev.atlas4x.cli.reconcile.ReconcileContext;
import dev.atlas4x.cli.stage.Db;
import dev.atlas4x.cli.world.World;
import java.nio.file.Files;
import java.util.List;
import java.util.Properties;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.postgresql.ds.PGSimpleDataSource;

class AustrianAllocationTest {
    private ReconcileContext ctx;

    @BeforeEach
    void connect() throws Exception {
        String url = System.getenv("ATLAS_JDBC_URL");
        assumeTrue(url != null && !url.isBlank(), "ATLAS_JDBC_URL is unset");
        var paths = AtlasPaths.resolve(null);
        var env = new Properties();
        var envFile = paths.root().resolve(".env");
        if (Files.isRegularFile(envFile)) {
            try (var input = Files.newInputStream(envFile)) {
                env.load(input);
            }
        }
        var source = new PGSimpleDataSource();
        source.setURL(url);
        source.setUser(System.getenv().getOrDefault("ATLAS_DB_USER", env.getProperty("POSTGRES_USER", "atlas")));
        source.setPassword(System.getenv().getOrDefault("ATLAS_DB_PASSWORD", env.getProperty("POSTGRES_PASSWORD", "")));
        var db = new Db(source);
        var world = World.load(paths.worldFile("fixture"));
        String schema = "w_at_allocation_" + UUID.randomUUID().toString().replace("-", "");
        ctx = new ReconcileContext(world, paths, db, null, schema, msg -> { });
        db.exec(ctx.sql("CREATE SCHEMA {s}"));
    }

    @AfterEach
    void clean() throws Exception {
        if (ctx != null) {
            ctx.db().exec(ctx.sql("DROP SCHEMA IF EXISTS {s} CASCADE"));
        }
    }

    @Test
    void tourismKeepsTheBuiltAreaBeyondRasterInTheOffMapRemainder() throws Exception {
        ctx.db().exec(ctx.sql("""
                CREATE TABLE {s}.admin_unit (id text, code text, iso text, level text, geom geometry);
                INSERT INTO {s}.admin_unit VALUES ('partial', '12345', 'AT', 'municipality',
                    ST_MakeEnvelope(4260900, 2670000, 4261100, 2670100, 3035));
                CREATE TABLE {s}.observation (zone_id text, metric_id text, value double precision);
                INSERT INTO {s}.observation VALUES ('partial', 'tourism.summer.nights', 100);
                CREATE TABLE {s}.unit_raster (unit_id text, built_in_raster double precision, cells int);
                INSERT INTO {s}.unit_raster VALUES ('partial', 1000, 1);
                CREATE TABLE {s}.fragment (unit_id text, tile_idx int, built_weight double precision,
                    area_m2 double precision, geom geometry);
                INSERT INTO {s}.fragment VALUES ('partial', 0, 1000, 10000,
                    ST_MakeEnvelope(4261000, 2670000, 4261100, 2670100, 3035));
                CREATE TABLE {s}.tourism_unbuilt_water (unit_id text, geom geometry);
                CREATE TABLE {s}.allocation (metric_id text, zone_id text, unit_id text, tile_idx int, method text,
                    weight double precision, value double precision);
                """));
        TourismFacts.prepareZones(ctx);
        TourismFacts.allocate(ctx, TourismStager.SEASONS.getFirst());
        assertEquals(2000.0, ctx.db().scalar(ctx.sql("SELECT built FROM {s}.tourism_zone")));
        assertEquals(50.0, ctx.db().scalar(ctx.sql("SELECT value FROM {s}.allocation WHERE tile_idx IS NULL")));
        assertEquals(50.0, ctx.db().scalar(ctx.sql("SELECT value FROM {s}.allocation WHERE tile_idx = 0")));
    }

    @Test
    void croppedObertauernStillHasOneObservationPerSeason() throws Exception {
        ctx.db().exec(ctx.sql("""
                CREATE TABLE {s}.admin_unit (id text, code text, iso text, level text, geom geometry);
                INSERT INTO {s}.admin_unit VALUES ('AT:gem:2026:50422', '50422', 'AT', 'municipality',
                    ST_MakeEnvelope(4261000, 2670000, 4261100, 2670100, 3035));
                CREATE TABLE {s}.observation (zone_id text, metric_id text, value float8, status text,
                    source text, period text);
                CREATE TABLE {s}.unit_raster (unit_id text, built_in_raster float8, cells int);
                INSERT INTO {s}.unit_raster VALUES ('AT:gem:2026:50422', 1000, 1);
                CREATE TABLE {s}.season (asset text, gkz text, nights int);
                """));
        TourismFacts.prepareZones(ctx);
        for (var season : TourismStager.SEASONS) {
            ctx.db().update(ctx.sql("""
                    INSERT INTO {s}.season VALUES (?, '50422', 100), (?, '50512', 100)
                    """), season.asset(), season.asset());
            TourismFacts.insertObservations(ctx, season, ctx.sql("{s}.season"));
            var rows = ctx.db().query(ctx.sql("SELECT zone_id, value FROM {s}.observation WHERE metric_id = ?"),
                    season.nights());
            assertEquals(1, rows.size());
            assertEquals(TourismStager.OBERTAUERN_ZONE, rows.getFirst().get("zone_id"));
            assertEquals(100.0, rows.getFirst().get("value"));
        }
    }

    @Test
    void undeterminedOnlyIsOutsideForLabourAndEducation() throws Exception {
        ctx.db().exec(ctx.sql("""
                CREATE TABLE {s}.tile (idx int);
                INSERT INTO {s}.tile VALUES (0), (1), (2);
                CREATE TABLE {s}.allocation (metric_id text, tile_idx int, zone_id text, value double precision);
                CREATE TABLE {s}.fragment (tile_idx int, unit_id text, iso text, area_m2 double precision);
                INSERT INTO {s}.fragment VALUES (2, 'municipality', 'AT', 1000);
                CREATE TABLE {s}.tile_country_share (tile_idx int, iso text);
                INSERT INTO {s}.tile_country_share VALUES (0, 'undetermined'), (1, 'CH'), (2, 'AT');
                CREATE TABLE {s}.tile_metric (tile_idx int, metric_id text, value double precision, status text);
                """));
        for (String metric : List.of(LabourMetrics.WORKERS, LabourMetrics.TERTIARY, LabourMetrics.AMS_COUNT)) {
            LabourAllocations.tileMetric(ctx, metric, metric, null);
            assertEquals(List.of("outside", "not_reported", "missing"), ctx.db().query(ctx.sql("""
                    SELECT status FROM {s}.tile_metric WHERE metric_id = ? ORDER BY tile_idx
                    """), metric).stream().map(row -> row.get("status")).toList());
        }
    }
}
