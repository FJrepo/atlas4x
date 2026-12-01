package dev.atlas4x.cli.stage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import dev.atlas4x.cli.common.AtlasPaths;
import dev.atlas4x.cli.reconcile.ReconcileContext;
import dev.atlas4x.cli.reconcile.Reconciler;
import dev.atlas4x.cli.world.World;
import io.quarkus.test.junit.QuarkusTestProfile;
import io.quarkus.test.junit.TestProfile;
import io.quarkus.test.junit.main.QuarkusMainLauncher;
import io.quarkus.test.junit.main.QuarkusMainTest;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Exercises the reconcile CLI against real fixture generations when the fixture has been staged. */
@QuarkusMainTest
@TestProfile(ReconcileStagingCommandTest.DatabaseProfile.class)
class ReconcileStagingCommandTest {

    public static class DatabaseProfile implements QuarkusTestProfile {
        @Override
        public Map<String, String> getConfigOverrides() {
            return Map.of("quarkus.datasource.password", StageIntegrationTest.env("ATLAS_DB_PASSWORD",
                    StageIntegrationTest.dotEnv("POSTGRES_PASSWORD", "")));
        }
    }

    @Test
    void secondReconcileWaitsBeforeCleaningTheSameDestination(@TempDir Path tmp) throws Exception {
        StageIntegrationTest.connect();
        Db db = StageIntegrationTest.db;
        var fixture = World.load(StageIntegrationTest.ROOT.resolve("worlds/fixture.yaml"));
        var world = new World(1, "reconcile-lock-test", fixture.name(), fixture.gridId(), fixture.bbox(),
                fixture.stagingHaloM(), List.of(), List.of());
        var paths = new AtlasPaths(StageIntegrationTest.ROOT, tmp.resolve("cache"), tmp.resolve("data"));
        var reconciler = new Reconciler(new ReconcileContext(world, paths, db, null,
                "w_reconcile_lock_test", l -> { }));
        Files.createDirectories(reconciler.workDir());
        Path marker = Files.writeString(reconciler.workDir().resolve("active"), "first reconcile");
        try (var executor = Executors.newSingleThreadExecutor()) {
            var started = new CountDownLatch(1);
            java.util.concurrent.Future<Void> contender;
            try (var active = DbLease.exclusive(db, reconciler.context().schema())) {
                contender = executor.submit(() -> {
                    started.countDown();
                    reconciler.run(false);
                    return null;
                });
                assertTrue(started.await(5, TimeUnit.SECONDS));
                assertThrows(TimeoutException.class, () -> contender.get(300, TimeUnit.MILLISECONDS));
                assertTrue(Files.isRegularFile(marker));
            }
            var error = assertThrows(ExecutionException.class, () -> contender.get(5, TimeUnit.SECONDS));
            assertTrue(error.getCause().getMessage().contains("is not staged"), error.toString());
            assertFalse(Files.exists(marker));
        }
    }

    @Test
    void bboxChangeRejectsTheSamePinnedFixtureBeforeLeasing(QuarkusMainLauncher launcher, @TempDir Path root)
            throws Exception {
        StageIntegrationTest.connect();
        Db db = StageIntegrationTest.db;
        assumeTrue(db.count("""
                SELECT count(*) FROM meta.current_source_snapshot s JOIN meta.staging_generation g
                    ON g.id = s.generation_id
                WHERE s.world = 'fixture' AND s.source_id = 'eurostat-gdp-nuts3' AND g.stage_config IS NOT NULL
                """) == 1, "stage the fixture before checking the reconcile CLI");

        Path original = StageIntegrationTest.ROOT;
        Path worlds = Files.createDirectory(root.resolve("worlds"));
        Files.copy(original.resolve("sources.yaml"), root.resolve("sources.yaml"));
        Files.copy(original.resolve("worlds/fixture.lock.json"), worlds.resolve("fixture.lock.json"));
        String fixture = Files.readString(original.resolve("worlds/fixture.yaml"));
        String changed = fixture.replace("epsg3035: [4271000,", "epsg3035: [4272000,");
        assertFalse(fixture.equals(changed));
        Files.writeString(worlds.resolve("fixture.yaml"), changed);

        var result = launcher.launch("reconcile", "--world", "fixture", "--root", root.toString());

        assertEquals(1, result.exitCode(), result.getOutput() + result.getErrorOutput());
        assertTrue(result.getErrorOutput().contains("eurostat-gdp-nuts3: staging configuration changed"),
                result.getErrorOutput());
        assertTrue(result.getErrorOutput().contains("re-run atlas stage --world fixture --source eurostat-gdp-nuts3"),
                result.getErrorOutput());
        assertFalse(result.getOutput().contains("staging generations"), result.getOutput());
    }
}
