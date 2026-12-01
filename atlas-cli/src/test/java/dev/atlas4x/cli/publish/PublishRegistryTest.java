package dev.atlas4x.cli.publish;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.common.InputLineage;
import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.common.Workspace;
import dev.atlas4x.cli.facts.MetricCatalog;
import dev.atlas4x.cli.release.Model.ReferenceArea;
import dev.atlas4x.cli.release.ReleaseReader;
import dev.atlas4x.cli.release.SyntheticRelease;
import dev.atlas4x.cli.stage.Db;
import dev.atlas4x.cli.verify.Verifier;
import dev.atlas4x.cli.world.RegistryAndWorldTest;
import dev.atlas4x.core.grid.Hex;
import java.io.IOException;
import java.lang.management.ManagementFactory;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.time.Duration;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import java.util.stream.Stream;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.postgresql.ds.PGSimpleDataSource;
import tools.jackson.databind.node.ObjectNode;

/**
 * {@code atlas publish} against the facts registry, with a real (tiny) facts schema: the decision depends only on the
 * committed registry and the digest, never on the releases already in the destination.
 */
class PublishRegistryTest {

    static final String SCHEMA = "w_publish_registry_test";
    static final String ID = "fixture-9999.1";
    static Db db;
    static Workspace ws;

    @TempDir
    Path tmp;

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
        ws = Workspace.load(RegistryAndWorldTest.ROOT, "fixture");
        createSchema(100.0);
    }

    @AfterAll
    static void dropSchema() throws Exception {
        if (db != null) {
            db.exec("DROP SCHEMA IF EXISTS " + SCHEMA + " CASCADE");
        }
    }

    static String env(String name, String fallback) {
        String v = System.getenv(name);
        return v == null || v.isBlank() ? fallback : v;
    }

    static String dotEnv(String key, String fallback) {
        Path f = RegistryAndWorldTest.ROOT.resolve(".env");
        try {
            for (String line : Files.readAllLines(f)) {
                if (line.startsWith(key + "=")) {
                    return line.substring(key.length() + 1).trim();
                }
            }
        } catch (IOException e) {
            return fallback;
        }
        return fallback;
    }

    /** Two Austrian tiles around Bregenz with one municipality; {@code pop} persons on each tile. */
    static void createSchema(double pop) throws Exception {
        Hex a = SyntheticRelease.CENTER;
        Hex b = new Hex(a.q() + 1, a.r());
        String s = SCHEMA;
        StringBuilder metrics = new StringBuilder();
        Map<String, List<InputLineage.Input>> layers = new TreeMap<>();
        var osm = new InputLineage.Input("osm", "extract", "fixture.osm.pbf", "a".repeat(64));
        for (MetricCatalog.MetricDef m : MetricCatalog.METRICS) {
            layers.put("tiles/" + m.id() + ".json", List.of(osm));
            String v = m.id().equals("pop.total") ? Double.toString(pop) : "1";
            if (m.id().equals("gdp.total")) {
                metrics.append(String.format("('%s', 0, NULL, 'not_reported'), ('%s', 1, NULL, 'not_reported'), ",
                        m.id(), m.id()));
            } else {
                metrics.append(String.format("('%s', 0, %s, NULL), ('%s', 1, %s, NULL), ", m.id(), v, m.id(), v));
            }
        }
        for (String column : List.of("pop.total", "pop.density", "area.km2", "gdp.total", "built.share", "elev.mean")) {
            layers.put("explorer/municipality/" + column + ".json", List.of(osm));
        }
        db.exec("DROP SCHEMA IF EXISTS " + s + " CASCADE; CREATE SCHEMA " + s);
        db.exec("""
                CREATE TABLE S.run (inputs jsonb, access_dates jsonb, toolchain jsonb, stage_snapshots jsonb);
                INSERT INTO S.run VALUES (%s, '{}', '{"java": "25"}', '{}');
                CREATE TABLE S.tile (idx int, q int, r int);
                INSERT INTO S.tile VALUES (0, %d, %d), (1, %d, %d);
                CREATE TABLE S.tile_country_share (tile_idx int, iso text, share double precision);
                INSERT INTO S.tile_country_share VALUES (0, 'AT', 1), (1, 'AT', 1);
                CREATE TABLE S.tile_metric (metric_id text, tile_idx int, value double precision, status text);
                INSERT INTO S.tile_metric VALUES %s;
                CREATE TABLE S.fragment (tile_idx int, unit_id text, iso text, area_share double precision,
                                         area_m2 double precision);
                INSERT INTO S.fragment VALUES (0, 'AT:gem:2026:80207', 'AT', 1, 2000000),
                                              (1, 'AT:gem:2026:80207', 'AT', 1, 2000000);
                CREATE TABLE S.observation (metric_id text, zone_id text, value double precision, status text, period text);
                INSERT INTO S.observation VALUES ('pop.total', 'AT:gem:2026:80207', 2 * %s, NULL, '2026-01-01');
                CREATE TABLE S.allocation (metric_id text, unit_id text, zone_id text, tile_idx int,
                                           value double precision);
                INSERT INTO S.allocation VALUES ('pop.total', 'AT:gem:2026:80207', 'AT:gem:2026:80207', 0, %s),
                                                ('pop.total', 'AT:gem:2026:80207', 'AT:gem:2026:80207', 1, %s);
                CREATE TABLE S.admin_unit (id text, iso text, level text, code text, name text, parents text[],
                                           geom geometry(MultiPolygon, 3035));
                INSERT INTO S.admin_unit VALUES
                    ('AT', 'AT', 'country', 'AT', 'Österreich', '{}', %s),
                    ('AT:gem:2026:80207', 'AT', 'municipality', '80207', 'Bregenz', '{AT}', %s);
                CREATE TABLE S.line_feature (layer text, name text, class int, geom geometry(LineString, 3035));
                CREATE TABLE S.edge_crossing (tile_idx int, dir text, road text, rail boolean, tunnel boolean,
                                              bridge boolean, count int);
                """.replace("S.", s + ".").formatted(Db.lit(Mappers.toJson(new InputLineage(layers))), a.q(), a.r(), b.q(), b.r(),
                metrics.substring(0, metrics.length() - 2), pop, pop, pop, box(a), box(a)));
    }

    static String box(Hex h) {
        var c = SyntheticRelease.GRID.center(h);
        return String.format(java.util.Locale.ROOT, "ST_Multi(ST_MakeEnvelope(%f, %f, %f, %f, 3035))",
                c.x() - 1000, c.y() - 1000, c.x() + 1000, c.y() + 1000);
    }

    Publisher publisher(List<String> log) {
        return new Publisher(ws, db, SCHEMA, null, LicenceGate.LOCAL, log::add).factsId(ID)
                .releaseRevision(java.math.BigInteger.ONE);
    }

    Path publish(Path releases, Path registry, boolean register) throws Exception {
        return publisher(new ArrayList<>()).publish(releases, new Publisher.Registration(registry, register, "test"));
    }

    /** A destination that already holds older releases (another facts id and this facts id with other data). */
    Path destinationWithOldReleases() throws IOException {
        Path releases = tmp.resolve("upgrade");
        for (String old : List.of(ID + "+rules-0.1.0", "fixture-2026.0+facts")) {
            Path dir = SyntheticRelease.write(releases.resolve(old),
                    new SyntheticRelease.Variant(old, false, false, java.util.Map.of()));
            ObjectNode m = SyntheticRelease.readObject(dir.resolve("manifest.json"));
            m.put("facts", old.substring(0, old.indexOf('+')));
            SyntheticRelease.writeJson(dir.resolve("manifest.json"), m);
        }
        return releases;
    }

    static int count(Path releases) throws IOException {
        if (!Files.isDirectory(releases)) {
            return 0;
        }
        try (Stream<Path> s = Files.list(releases)) {
            return (int) s.filter(p -> Files.isRegularFile(p.resolve("manifest.json"))).count();
        }
    }

    @Test
    void failedIndexWritePreservesThePreviousRegistryOrItsAbsence() throws Exception {
        Path releases = tmp.resolve("releases");
        Path registry = tmp.resolve("worlds/facts-registry.json");
        var registration = new Publisher.Registration(registry, true, "test");
        String original = "{ \"schemaVersion\": 1, \"entries\": [] }\n";
        for (boolean existingRegistry : List.of(false, true)) {
            if (existingRegistry) {
                Files.writeString(registry, original);
            }
            var failure = assertThrows(IOException.class, () -> publisher(new ArrayList<>()).publish(releases,
                    registration, stage -> {
                        if ("installed".equals(stage)) {
                            Files.createDirectories(releases.resolve(ReleaseIndex.FILE));
                        }
                    }));
            assertTrue(failure.getMessage().contains("was removed again"), failure.getMessage());
            assertEquals(0, count(releases));
            assertEquals(existingRegistry, Files.exists(registry));
            if (existingRegistry) {
                assertEquals(original, Files.readString(registry));
            }
        }
    }

    @Test
    void failedRegistrationRemovesTheNewReleaseAndIndex() throws Exception {
        Path releases = tmp.resolve("releases");
        Path registry = tmp.resolve("worlds/facts-registry.json");
        var registration = new Publisher.Registration(registry, true, "test");
        var failure = assertThrows(IOException.class, () -> publisher(new ArrayList<>()).publish(releases,
                registration, stage -> {
                    if ("installed".equals(stage)) {
                        Files.createDirectory(registry);
                    }
                }));
        assertTrue(failure.getMessage().contains("was removed again"), failure.getMessage());
        assertEquals(0, count(releases));
        assertFalse(Files.exists(releases.resolve(ReleaseIndex.FILE)));
        assertTrue(Files.isDirectory(registry));
    }

    @Test
    void releaseVsFactsReportsWhichTileMetricsWereCompared() throws Exception {
        Path release = publish(tmp.resolve("releases"), tmp.resolve("facts-registry.json"), true);
        var verifier = new Verifier(c -> { });
        verifier.verifyFacts(ReleaseReader.read(release), db, SCHEMA);
        var result = verifier.checks().stream().filter(c -> c.name().equals("release vs facts")).findFirst().orElseThrow();
        assertTrue(result.ok(), result.detail());
        assertTrue(result.detail().contains("gdp.total, pop.density, pop.total values"), result.detail());
    }

    @Test
    void freshAndUpgradeDestinationsMakeTheSameDecision() throws Exception {
        Path registry = tmp.resolve("facts-registry.json");
        Path fresh = tmp.resolve("fresh");
        Path upgrade = destinationWithOldReleases();
        int before = count(upgrade);

        // unregistered: refused in both, nothing installed, registry untouched
        for (Path dest : List.of(fresh, upgrade)) {
            FactsRegistry.Refused e = assertThrows(FactsRegistry.Refused.class, () -> publish(dest, registry, false));
            assertEquals(FactsRegistry.Decision.UNREGISTERED, e.decision());
            assertTrue(e.getMessage().contains("--register"), e.getMessage());
        }
        assertEquals(0, count(fresh));
        assertEquals(before, count(upgrade));
        assertFalse(Files.exists(registry));

        // --register in the fresh destination: registered, installed
        Path a = publish(fresh, registry, true);
        assertEquals(ID + "+facts", a.getFileName().toString());
        var population = ReleaseReader.read(a).metric("pop.total");
        assertEquals("full AT 2026-01-01", population.referencePeriod());
        assertEquals(List.of(new ReferenceArea("full", "AT", LocalDate.of(2026, 1, 1))),
                population.referencePeriodByArea());
        String digest = FactsDigest.recorded(a);
        FactsRegistry.Entry e = FactsRegistry.load(registry).get(ID).orElseThrow();
        assertEquals(new FactsRegistry.Entry(ID, "fixture", digest, FactsRegistry.ACTIVE, "test"), e);
        assertEquals(digest, FactsDigest.of(a, ws.registry()), "verify computes the recorded digest");
        String text = Files.readString(registry);

        // registered with the same digest: OK in a fresh destination and next to old releases; --register is a no-op
        Path again = publish(tmp.resolve("fresh2"), registry, false);
        assertEquals(ID + "+facts", again.getFileName().toString());
        assertEquals(digest, FactsDigest.recorded(again));
        publish(tmp.resolve("fresh3"), registry, true);
        assertEquals(text, Files.readString(registry), "--register on a registered id changes nothing");
        // the upgrade destination holds this facts id with other data in another view (the removed FactsRevisions
        // would have refused or chosen -r2 there); the registry decides: the same id, the same bytes
        Path b = publish(upgrade, registry, false);
        assertEquals(ID + "+facts", b.getFileName().toString());
        assertEquals(Files.readString(a.resolve("manifest.json")), Files.readString(b.resolve("manifest.json")));
        assertEquals(before + 1, count(upgrade));
    }

    @Test
    void concurrentRegistrationsInDifferentDestinationsPreserveBothIds() throws Exception {
        Path registry = tmp.resolve("worlds/facts-registry.json");
        var registration = new Publisher.Registration(registry, true, "concurrent");
        String secondId = "fixture-9999.2";
        var firstValidated = new CountDownLatch(1);
        var releaseFirst = new CountDownLatch(1);
        var secondFinished = new CountDownLatch(1);
        var first = new FutureTask<>(() -> publisher(new ArrayList<>()).publish(tmp.resolve("first"), registration,
                stage -> {
                    if ("validated".equals(stage)) {
                        firstValidated.countDown();
                        try {
                            assertTrue(releaseFirst.await(60, TimeUnit.SECONDS), "first publish was never released");
                        } catch (InterruptedException e) {
                            Thread.currentThread().interrupt();
                            throw new IOException("Interrupted awaiting the second publish", e);
                        }
                    }
                }));
        var second = new FutureTask<>(() -> {
            assertTrue(firstValidated.await(30, TimeUnit.SECONDS), "first publish never reached validation");
            return publisher(new ArrayList<>()).factsId(secondId).publish(tmp.resolve("second"), registration);
        });
        Thread firstThread = Thread.ofPlatform().start(first);
        Thread secondThread = Thread.ofPlatform().start(() -> {
            try {
                second.run();
            } finally {
                secondFinished.countDown();
            }
        });
        try {
            assertTrue(firstValidated.await(30, TimeUnit.SECONDS), "first publish never reached validation");
            // Let the second publish reach contention while the first has read but not saved the registry.
            var threads = ManagementFactory.getThreadMXBean();
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(30);
            do {
                var state = threads.getThreadInfo(secondThread.threadId());
                if (state != null && state.getLockOwnerId() == firstThread.threadId()) {
                    break;
                }
                assertFalse(secondFinished.await(10, TimeUnit.MILLISECONDS),
                        "the second publish finished before the first saved the registry");
                assertTrue(System.nanoTime() < deadline, "the second publish never reached the registry lock");
            } while (true);
        } finally {
            releaseFirst.countDown();
            assertTrue(firstThread.join(Duration.ofSeconds(30)), "first publish did not finish");
            assertTrue(secondThread.join(Duration.ofSeconds(30)), "second publish did not finish");
        }
        Path firstRelease = first.get();
        Path secondRelease = second.get();
        FactsRegistry saved = FactsRegistry.load(registry);
        assertEquals(List.of(ID, secondId), saved.entries().stream().map(FactsRegistry.Entry::factsId).toList());
        assertEquals(FactsDigest.recorded(firstRelease), saved.get(ID).orElseThrow().digest());
        assertEquals(FactsDigest.recorded(secondRelease), saved.get(secondId).orElseThrow().digest());
    }

    @Test
    void retiredOtherDigestAndOtherWorldAreRefusedEverywhere() throws Exception {
        Path retired = tmp.resolve("retired.json");
        FactsRegistry.empty().with(new FactsRegistry.Entry(ID, "fixture", null, FactsRegistry.RETIRED,
                "pre-hardening measurements (Phase 0 review); never reuse")).save(retired);
        Path other = tmp.resolve("other.json");
        FactsRegistry.empty().with(new FactsRegistry.Entry(ID, "fixture", "sha256:" + "0".repeat(64),
                FactsRegistry.ACTIVE, null)).save(other);
        Path fresh = tmp.resolve("fresh");
        Path upgrade = destinationWithOldReleases();
        int before = count(upgrade);
        for (Path dest : List.of(fresh, upgrade)) {
            for (boolean register : List.of(false, true)) {
                FactsRegistry.Refused r = assertThrows(FactsRegistry.Refused.class,
                        () -> publish(dest, retired, register));
                assertEquals(FactsRegistry.Decision.RETIRED, r.decision());
                assertTrue(r.getMessage().contains("never reuse") && r.getMessage().contains("worlds/fixture.yaml"),
                        r.getMessage());
                r = assertThrows(FactsRegistry.Refused.class, () -> publish(dest, other, register));
                assertEquals(FactsRegistry.Decision.OTHER_DIGEST, r.decision());
                assertTrue(r.getMessage().contains("sha256:" + "0".repeat(64)), r.getMessage());
            }
        }
        // the same digest registered for another world
        Path a = publish(tmp.resolve("x"), tmp.resolve("x.json"), true);
        Path otherWorld = tmp.resolve("other-world.json");
        FactsRegistry.empty().with(new FactsRegistry.Entry(ID, "fixture-at", FactsDigest.recorded(a),
                FactsRegistry.ACTIVE, null)).save(otherWorld);
        assertEquals(FactsRegistry.Decision.OTHER_WORLD, assertThrows(FactsRegistry.Refused.class,
                () -> publish(fresh, otherWorld, true)).decision());
        assertEquals(0, count(fresh));
        assertEquals(before, count(upgrade));
        assertTrue(Files.readString(retired).contains("\"retired\""), "a refused publish never edits the registry");
    }
}
