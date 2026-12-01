package dev.atlas4x.cli.stage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.common.AtlasPaths;
import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.fetch.LockFile;
import dev.atlas4x.cli.publish.Relief;
import dev.atlas4x.cli.stage.sources.DemStager;
import dev.atlas4x.cli.verify.Verifier;
import dev.atlas4x.cli.world.World;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.stream.Stream;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Staging generations with two worlds staging the same source (needs the worktree database, like
 * {@link StageIntegrationTest}): each reader gets exactly the generation of its own snapshot, and a restage cannot
 * switch the generation under a running reader.
 */
class StagingGenerationsTest {

    static final String SOURCE = "test-generations";
    static final String DOWNSTREAM = "test-generations-dependent";
    static final List<String> WORLDS = List.of("gen-it-a", "gen-it-b");
    static Db db;

    @BeforeEach
    void connect() throws Exception {
        StageIntegrationTest.connect();
        db = StageIntegrationTest.db;
    }

    @AfterAll
    static void cleanUp() throws Exception {
        if (db != null) {
            for (String w : WORLDS) {
                StageIntegrationTest.cleanMeta(db, DOWNSTREAM, w);
                StageIntegrationTest.cleanMeta(db, SOURCE, w);
                Path dir = StageIntegrationTest.dataDir.resolve("staging").resolve(w);
                if (Files.exists(dir)) {
                    try (Stream<Path> s = Files.walk(dir)) {
                        s.sorted(Comparator.reverseOrder()).forEach(p -> p.toFile().delete());
                    }
                }
            }
        }
    }

    static StageContext context(String world) {
        World w = new World(1, world, "generations test", "eu3035-hex5k-v1",
                new World.Bbox(List.of(4271000.0, 2631000.0, 4352000.0, 2724000.0), List.of(9.35, 46.80, 10.40, 47.62),
                        List.of(9.20, 46.69, 10.55, 47.72)), 10000, List.of(), List.of());
        Path root = StageIntegrationTest.ROOT;
        AtlasPaths paths = new AtlasPaths(root, root.resolve("data/staging/" + world + "/cache"),
                StageIntegrationTest.dataDir);
        Tools tools = new Tools(root, Tools.dbNameOf(System.getenv("ATLAS_JDBC_URL")), l -> { });
        return new StageContext(w, paths, Map.of(), db, tools, l -> { });
    }

    /** Stages one table {@code v(world)} and a raster-directory marker file. */
    static SourceStager stager(String label) {
        return new SourceStager() {
            @Override
            public String source() {
                return SOURCE;
            }

            @Override
            public void stage(StageContext c, SourceReport report) throws Exception {
                db.exec("CREATE TABLE " + report.schema() + ".v AS SELECT " + Db.lit(label) + "::text AS label");
                Files.createDirectories(c.stagingDir());
                Files.writeString(c.stagingDir().resolve("marker.txt"), label);
                db.exec("INSERT INTO " + report.schema() + ".v VALUES (" + Db.lit(c.stagingDir().toString()) + ")");
            }
        };
    }

    static long snapshotGeneration(String world) throws Exception {
        return db.count("SELECT generation_id FROM meta.current_source_snapshot WHERE world = ? AND source_id = ?",
                world, SOURCE);
    }

    static String visible() throws Exception {
        return (String) db.scalar("SELECT min(label) FROM stg_test_generations.v WHERE label NOT LIKE '/%'");
    }

    @Test
    void cacheReplacementAfterVerificationCannotChangeStagedBytes() throws Exception {
        StageContext base = context(WORLDS.getFirst());
        Path raw = base.paths().rawFile(SOURCE, "table", "input.csv");
        Files2.writeAtomic(raw, "original");
        var pin = new LockFile.Entry(SOURCE, "table", "input.csv", "https://example.test/input.csv",
                null, null, Files.size(raw), Files2.sha256(raw));
        var ctx = new StageContext(base.world(), base.paths(), Map.of(pin.key(), pin), db, base.tools(), l -> { });
        var stager = new SourceStager() {
            @Override
            public String source() {
                return SOURCE;
            }

            @Override
            public void stage(StageContext c, SourceReport report) throws Exception {
                Files2.writeAtomic(raw, "replaced");
                String loaded = Files.readString(c.rawFile(SOURCE, "table", "input.csv"));
                db.exec("CREATE TABLE " + report.schema() + ".v AS SELECT " + Db.lit(loaded) + "::text AS label");
            }
        };
        assertEquals("ok", new StageRunner(ctx).run(List.of(stager)).get(SOURCE).status());
        assertEquals("original", visible());
        assertEquals("replaced", Files.readString(raw));
    }

    @Test
    void reliefKeepsUsingTheFactsDemAfterAnotherWorldStagesAndAfterRestage(@TempDir Path tmp) throws Exception {
        String source = DemStager.SOURCE;
        String alias = StageContext.schemaFor(source);
        String facts = "w_gen_dem_it_a";
        StageContext a = context("gen-dem-it-a");
        StageContext b = context("gen-dem-it-b");
        long previous = db.count("SELECT (SELECT generation_id FROM meta.active_generation WHERE source_id = ?)", source);
        StagingGenerations gens = new StagingGenerations(db);
        try {
            long original = stageDem(a, "facts DEM");
            String schema = StagingGenerations.schemaOf(source, original);
            db.exec("CREATE SCHEMA " + facts + "; CREATE TABLE " + facts + ".run (stage_snapshots jsonb)");
            db.update("INSERT INTO " + facts + ".run VALUES (?::jsonb)", Mappers.toJson(Map.of(source,
                    Map.of("generationId", original, "generationSchema", schema))));
            Path expected = Relief.factsDem(db, facts, StageIntegrationTest.ROOT);
            for (StageContext otherWorld : List.of(b, a)) {
                stageDem(otherWorld, otherWorld == b ? "other world DEM" : "restaged DEM");
                Path otherDem = Path.of((String) db.scalar("SELECT path FROM " + alias + ".raster_product"));
                assertEquals(expected, Relief.factsDem(db, facts, StageIntegrationTest.ROOT));
                assertEquals("ready", db.scalar("SELECT status FROM meta.staging_generation WHERE id = ?", original));
                assertEquals("facts DEM", Files.readString(expected));
                Files.createDirectories(tmp.resolve("relief"));
                Files.writeString(tmp.resolve("manifest.json"), "{\"extensions\":{\"relief\":{}}}");
                for (Path renderDem : List.of(expected, otherDem)) {
                    Files.writeString(tmp.resolve(Relief.INDEX),
                            Mappers.toJson(Map.of("input", Map.of("sha256", Files2.sha256(renderDem)))));
                    Verifier verifier = new Verifier(check -> { });
                    verifier.reliefInput(tmp, () -> Relief.factsDem(db, facts, StageIntegrationTest.ROOT));
                    assertEquals(renderDem.equals(expected), verifier.checks().getFirst().ok());
                }
            }
            db.exec("DROP SCHEMA " + facts + " CASCADE");
            assertTrue(gens.collectGarbage(List.of(source), s -> { }).contains(schema));
            assertFalse(Files.exists(expected));
        } finally {
            db.exec("DROP SCHEMA IF EXISTS " + facts + " CASCADE");
            if (previous > 0) {
                try (var lease = StagingGenerations.lease(db, Map.of(source, previous), s -> { })) {
                    assertEquals(previous, lease.generations().get(source));
                }
            } else {
                db.exec("DROP SCHEMA IF EXISTS " + alias + " CASCADE");
                db.update("DELETE FROM meta.active_generation WHERE source_id = ?", source);
            }
            for (StageContext ctx : List.of(a, b)) {
                String world = ctx.world().id();
                db.update("DELETE FROM meta.stage_run WHERE world = ?", world);
                for (var row : db.query("SELECT schema_name FROM meta.staging_generation WHERE world = ?", world)) {
                    db.exec("DROP SCHEMA IF EXISTS " + Db.ident((String) row.get("schema_name")) + " CASCADE");
                }
                db.update("DELETE FROM meta.staging_generation WHERE world = ?", world);
                if (Files.exists(ctx.worldStagingDir())) {
                    try (var paths = Files.walk(ctx.worldStagingDir())) {
                        for (Path p : paths.sorted(Comparator.reverseOrder()).toList()) {
                            Files.delete(p);
                        }
                    }
                }
            }
        }
    }

    private static long stageDem(StageContext ctx, String value) throws Exception {
        SourceStager stager = new SourceStager() {
            @Override
            public String source() {
                return DemStager.SOURCE;
            }

            @Override
            public void stage(StageContext c, SourceReport report) throws Exception {
                Files.createDirectories(c.stagingDir());
                Path dem = Files.writeString(c.stagingDir().resolve("dem_25m.tif"), value);
                db.exec("CREATE TABLE " + report.schema() + ".raster_product (name text, path text)");
                db.update("INSERT INTO " + report.schema() + ".raster_product VALUES (?, ?)",
                        "dem_25m.tif", dem.toString());
            }
        };
        var report = new StageRunner(ctx).run(List.of(stager)).get(stager.source());
        assertEquals("ok", report.status(), report.toMap().toString());
        return db.count("SELECT generation_id FROM meta.current_source_snapshot WHERE world = ? AND source_id = ?",
                ctx.world().id(), stager.source());
    }

    @Test
    void stageVersionChangeRequiresRestagingTheSameBytes() throws Exception {
        var ctx = context("gen-it-a");
        var old = stager("stage version");
        var report = new StageRunner(ctx).run(List.of(old)).get(SOURCE);
        assertEquals("ok", report.status(), report.toMap().toString());
        long id = snapshotGeneration(ctx.world().id());
        StagingGenerations.requireIdentity(db, id, ctx.world(), old, List.of());
        SourceStager changed = new SourceStager() {
            public String source() { return SOURCE; }
            public int stageVersion() { return old.stageVersion() + 1; }
            public void stage(StageContext c, SourceReport r) { }
        };
        assertThrows(IllegalStateException.class,
                () -> StagingGenerations.requireIdentity(db, id, ctx.world(), changed, List.of()));
    }

    @Test
    void dependentStagingReadsTheSameWorldAndDetectsUpstreamRestage() throws Exception {
        var base = context("gen-it-a");
        var original = base.world();
        var world = new World(original.schemaVersion(), original.id(), original.name(), original.gridId(),
                original.bbox(), original.stagingHaloM(), original.countries(),
                List.of(new World.Input(SOURCE, "test", null, List.of(), null)));
        var ctx = new StageContext(world, base.paths(), Map.of(), db, base.tools(), l -> { });
        new StageRunner(ctx).run(List.of(stager("this world")));
        new StageRunner(context("gen-it-b")).run(List.of(stager("other world")));
        SourceStager downstream = new SourceStager() {
            public String source() { return DOWNSTREAM; }
            public List<String> upstreamSources(World selectedWorld) { return List.of(SOURCE); }

            public void stage(StageContext c, SourceReport report) throws Exception {
                String upstream = c.requireUpstreamSchema(SOURCE);
                db.exec("CREATE TABLE " + report.schema() + ".v AS SELECT * FROM " + upstream + ".v");
            }
        };
        var report = new StageRunner(ctx).run(List.of(downstream)).get(DOWNSTREAM);
        assertEquals("ok", report.status(), report.toMap().toString());
        long id = db.count("SELECT generation_id FROM meta.current_source_snapshot WHERE world = ? AND source_id = ?",
                world.id(), DOWNSTREAM);
        assertEquals("this world", db.scalar("SELECT min(label) FROM " + StageContext.schemaFor(DOWNSTREAM)
                + ".v WHERE label NOT LIKE '/%'"));
        StagingGenerations.requireIdentity(db, id, world, downstream, List.of());
        new StageRunner(ctx).run(List.of(stager("new upstream")));
        assertThrows(IllegalStateException.class,
                () -> StagingGenerations.requireIdentity(db, id, world, downstream, List.of()));
    }

    @Test
    void interruptedStageIsSweptWithoutTouchingItsActiveGeneration(@TempDir Path oldDataDir) throws Exception {
        var ctx = context("gen-it-a");
        new StageRunner(ctx).run(List.of(stager("old active")));
        long active = snapshotGeneration(ctx.world().id());
        long run = db.count("INSERT INTO meta.stage_run (world, sources, atlas_version) "
                + "VALUES (?, ARRAY[?], 'test') RETURNING id", ctx.world().id(), SOURCE);
        Path previousStaging = oldDataDir.resolve("staging").resolve(ctx.world().id());
        var abandoned = new StagingGenerations(db).create(ctx.world(), stager("dead"), List.of(), Map.of(), run,
                previousStaging);
        Files.createDirectories(abandoned.rasterDir());
        Files.writeString(abandoned.rasterDir().resolve("partial.tif"), "partial");
        assertEquals("running", db.scalar("SELECT status FROM meta.stage_run WHERE id = ?", run));
        new StageRunner(ctx).run(List.of());
        assertEquals("failed", db.scalar("SELECT status FROM meta.stage_run WHERE id = ?", run));
        assertEquals("failed", db.scalar("SELECT status FROM meta.staging_generation WHERE id = ?", abandoned.id()));
        assertEquals(0, db.count("SELECT count(*) FROM pg_namespace WHERE nspname = ?", abandoned.schema()));
        assertFalse(Files.exists(abandoned.rasterDir()));
        assertEquals(active, snapshotGeneration(ctx.world().id()));
    }

    @Test
    void aStageRunForAnotherWorldDoesNotBlock() throws Exception {
        var entered = new java.util.concurrent.CountDownLatch(1);
        var finish = new java.util.concurrent.CountDownLatch(1);
        SourceStager paused = new SourceStager() {
            public String source() { return SOURCE; }

            public void stage(StageContext c, SourceReport report) throws Exception {
                entered.countDown();
                if (!finish.await(15, TimeUnit.SECONDS)) {
                    throw new IllegalStateException("stage test timed out");
                }
                stager("first").stage(c, report);
            }
        };
        try (var executor = java.util.concurrent.Executors.newFixedThreadPool(2)) {
            var first = executor.submit(() ->
                    new StageRunner(context("gen-it-a")).run(List.of(paused)).get(SOURCE).status());
            try {
                assertTrue(entered.await(5, TimeUnit.SECONDS));
                var second = executor.submit(() ->
                        new StageRunner(context("gen-it-b")).run(List.of(stager("independent"))).get(SOURCE).status());
                assertEquals("ok", second.get(5, TimeUnit.SECONDS));
            } finally {
                finish.countDown();
            }
            assertEquals("ok", first.get(5, TimeUnit.SECONDS));
        }
    }

    @Test
    void schemaLocksExcludeWritersButAllowSharedReadersAndOtherDestinations() throws Exception {
        String schema = "w_lock_test";
        String probe = "SELECT pg_try_advisory_%s(hashtextextended(?, 0))";
        String key = "atlas4x:" + schema;
        try (var writer = DbLease.exclusive(db, schema)) {
            assertEquals(false, db.scalar(probe.formatted("lock"), key));
            assertEquals(false, db.scalar(probe.formatted("lock_shared"), key));
            assertEquals(true, db.scalar(probe.formatted("lock"), key + "_other"));
        }
        try (var reader = DbLease.shared(db, schema); var otherReader = DbLease.shared(db, schema)) {
            assertEquals(false, db.scalar(probe.formatted("lock"), key));
            assertEquals(true, db.scalar(probe.formatted("lock_shared"), key));
        }
        assertEquals(true, db.scalar(probe.formatted("lock"), key));
    }

    @Test
    void bboxOnlyChangeWithSamePinnedBytesRequiresANewGeneration() throws Exception {
        StageContext ctx = context("gen-it-a");
        World original = ctx.world();
        World changed = new World(original.schemaVersion(), original.id(), original.name(), original.gridId(),
                new World.Bbox(List.of(4272000.0, 2631000.0, 4352000.0, 2724000.0),
                        original.bbox().wgs84(), original.bbox().wgs84WithHalo()),
                original.stagingHaloM(), original.countries(), original.inputs());
        StagingGenerations gens = new StagingGenerations(db);
        var input = new LockFile.Entry(SOURCE, "original", "pinned.zip", "https://example.invalid/pinned.zip",
                null, null, 12, "a".repeat(64));
        var renamedAsset = new LockFile.Entry(SOURCE, "other", input.file(), input.url(),
                null, null, input.size(), input.sha256());
        List<LockFile.Entry> entries = List.of(input);

        var stager = stager("bbox test");
        var previous = gens.create(original, stager, entries, Map.of(), null, ctx.worldStagingDir());
        gens.activate(previous, c -> { });
        StagingGenerations.requireIdentity(db, previous.id(), original, stager, entries);
        var bboxFailure = assertThrows(IllegalStateException.class,
                () -> StagingGenerations.requireIdentity(db, previous.id(), changed, stager, entries));
        assertTrue(bboxFailure.getMessage().contains("staging configuration changed"));
        var assetFailure = assertThrows(IllegalStateException.class,
                () -> StagingGenerations.requireIdentity(db, previous.id(), original, stager, List.of(renamedAsset)));
        assertTrue(assetFailure.getMessage().contains("pinned inputs changed"));

        var restaged = gens.create(changed, stager, entries, Map.of(), null, ctx.worldStagingDir());
        gens.activate(restaged, c -> { });
        StagingGenerations.requireIdentity(db, restaged.id(), changed, stager, entries);
        try (var lease = StagingGenerations.lease(db, Map.of(SOURCE, restaged.id()), s -> { })) {
            assertEquals(restaged.id(), lease.generations().get(SOURCE));
        }
    }

    @Test
    void eachReaderSeesItsOwnGenerationAndActivationWaitsForReaders() throws Exception {
        assertEquals("ok", new StageRunner(context("gen-it-a")).run(List.of(stager("a1"))).get(SOURCE).status());
        assertEquals("ok", new StageRunner(context("gen-it-b")).run(List.of(stager("b1"))).get(SOURCE).status());
        long genA = snapshotGeneration("gen-it-a");
        long genB = snapshotGeneration("gen-it-b");
        StagingGenerations.requireIdentity(db, genA, context("gen-it-a").world(), stager("a"), List.of());
        assertTrue(genA != genB);
        assertEquals("b1", visible());
        // the generation's raster directory is generation-specific
        Path rasterA = Path.of((String) db.scalar("SELECT raster_dir FROM meta.staging_generation WHERE id = ?", genA));
        assertTrue(rasterA.endsWith(SOURCE + "__g" + genA), rasterA.toString());
        assertEquals("a1", Files.readString(rasterA.resolve("marker.txt")));

        // world a reads: its generation is activated for the lease
        try (StagingGenerations.ReadLease lease = StagingGenerations.lease(db, Map.of(SOURCE, genA), l -> { })) {
            assertEquals(Map.of(SOURCE, genA), lease.generations());
            assertEquals("a1", visible());
            // a restage of world b builds meanwhile, but its activation waits until the reader is done
            CompletableFuture<String> restage = CompletableFuture.supplyAsync(() -> {
                try {
                    return new StageRunner(context("gen-it-b")).run(List.of(stager("b2"))).get(SOURCE).status();
                } catch (Exception e) {
                    return "error " + e.getMessage();
                }
            });
            Thread.sleep(3000);
            assertFalse(restage.isDone(), "activation must wait for the reader");
            assertEquals("a1", visible());
            lease.close();
            assertEquals("ok", restage.get(60, TimeUnit.SECONDS));
        }
        assertEquals("b2", visible());
        // world a's generation is still its current snapshot, so it was kept; b's first one was dropped
        assertEquals("ready", db.scalar("SELECT status FROM meta.staging_generation WHERE id = ?", genA));
        assertEquals("dropped", db.scalar("SELECT status FROM meta.staging_generation WHERE id = ?", genB));
        // a dropped generation cannot be leased
        assertThrows(java.sql.SQLException.class,
                () -> StagingGenerations.lease(db, Map.of(SOURCE, genB), l -> { }).close());
        try (StagingGenerations.ReadLease lease = StagingGenerations.lease(db, Map.of(SOURCE, genA), l -> { })) {
            assertEquals("a1", visible());
        }
    }
}
