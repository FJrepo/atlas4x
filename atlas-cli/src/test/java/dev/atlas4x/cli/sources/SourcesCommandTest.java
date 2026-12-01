package dev.atlas4x.cli.sources;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.registry.Registry;
import io.quarkus.test.junit.main.LaunchResult;
import io.quarkus.test.junit.main.QuarkusMainLauncher;
import io.quarkus.test.junit.main.QuarkusMainTest;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;

/** CLI wiring of the registry/pipeline commands that need neither network nor database. */
@QuarkusMainTest
class SourcesCommandTest {

    @Test
    void listsAllRegisteredSources(QuarkusMainLauncher launcher) {
        LaunchResult r = launcher.launch("sources", "list", "--root", "..");
        assertEquals(0, r.exitCode(), r.getErrorOutput());
        // The registry grows with every audit; the listing must report all of its entries.
        int registered = assertDoesNotThrow(
                () -> Registry.load(Path.of("..", "sources.yaml"))).sources().size();
        assertTrue(r.getOutput().contains(registered + " sources (registry schema v1"), r.getOutput());
        assertTrue(r.getOutput().contains("eurostat-geostat-2021"), r.getOutput());
        assertTrue(r.getOutput().contains("gisco-countries"), r.getOutput());
    }

    @Test
    void stageRejectsSourcesOutsideTheWorld(QuarkusMainLauncher launcher) {
        LaunchResult r = launcher.launch("stage", "--world", "fixture", "--source", "no-such-source", "--root", "..");
        assertEquals(2, r.exitCode(), r.getOutput() + r.getErrorOutput());
    }

    @Test
    void fetchRejectsForceWithOffline(QuarkusMainLauncher launcher) {
        assertEquals(2, launcher.launch("fetch", "--force", "--offline", "--root", "..").exitCode());
    }
}
