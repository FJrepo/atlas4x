package dev.atlas4x.cli.publish;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.world.RegistryAndWorldTest;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** The committed facts registry: decisions, validation, deterministic file. */
class FactsRegistryTest {

    static final String D1 = "sha256:" + "1".repeat(64);
    static final String D2 = "sha256:" + "2".repeat(64);

    @TempDir
    Path tmp;

    @Test
    void decisions() {
        FactsRegistry r = FactsRegistry.empty()
                .with(new FactsRegistry.Entry("w-2026.1", "w", D1, FactsRegistry.ACTIVE, null))
                .with(new FactsRegistry.Entry("w-2026.0", "w", null, FactsRegistry.RETIRED, "never reuse"));
        assertEquals(FactsRegistry.Decision.OK, r.check("w-2026.1", "w", D1));
        assertEquals(FactsRegistry.Decision.OTHER_DIGEST, r.check("w-2026.1", "w", D2));
        assertEquals(FactsRegistry.Decision.OTHER_WORLD, r.check("w-2026.1", "v", D1));
        assertEquals(FactsRegistry.Decision.RETIRED, r.check("w-2026.0", "w", D1));
        assertEquals(FactsRegistry.Decision.UNREGISTERED, r.check("w-2026.2", "w", D1));
        String retired = r.explain(FactsRegistry.Decision.RETIRED, "w-2026.0", "w", D1, null);
        assertTrue(retired.contains("retired") && retired.contains("never reuse") && retired.contains("--register"),
                retired);
        String other = r.explain(FactsRegistry.Decision.OTHER_DIGEST, "w-2026.1", "w", D2, null);
        assertTrue(other.contains(D1) && other.contains(D2), other);
        // an id is registered once; a new data state needs a new id
        assertThrows(IllegalArgumentException.class,
                () -> r.with(new FactsRegistry.Entry("w-2026.1", "w", D2, FactsRegistry.ACTIVE, null)));
        assertThrows(IllegalArgumentException.class,
                () -> r.with(new FactsRegistry.Entry("w-2026.3", "w", null, FactsRegistry.ACTIVE, null)));
    }

    @Test
    void theFileIsSortedAndStable() throws IOException {
        Path f = tmp.resolve("facts-registry.json");
        assertTrue(FactsRegistry.load(f).entries().isEmpty(), "a missing file is an empty registry");
        FactsRegistry.empty()
                .with(new FactsRegistry.Entry("z-1.0", "z", D2, FactsRegistry.ACTIVE, "z"))
                .with(new FactsRegistry.Entry("a-1.0", "a", D1, FactsRegistry.RETIRED, null))
                .save(f);
        String text = Files.readString(f);
        assertTrue(text.indexOf("a-1.0") < text.indexOf("z-1.0"), text);
        FactsRegistry back = FactsRegistry.load(f);
        assertEquals(List.of("a-1.0", "z-1.0"), back.entries().stream().map(FactsRegistry.Entry::factsId).toList());
        assertEquals(text, back.toJson());
        assertFalse(text.matches("(?s).*20[0-9]{2}-[0-9]{2}-[0-9]{2}T.*"), "no timestamps");
    }

    @Test
    void invalidFilesAreRejected() throws IOException {
        Path f = tmp.resolve("bad.json");
        for (String bad : List.of("{\"entries\": []}",
                "{\"schemaVersion\": 1, \"entries\": [{\"factsId\": \"a-1.0\", \"world\": \"a\", \"digest\": null, "
                        + "\"status\": \"active\"}]}",
                "{\"schemaVersion\": 1, \"entries\": [{\"factsId\": \"a-1.0\", \"world\": \"a\", \"digest\": \"x\", "
                        + "\"status\": \"retired\"}]}",
                "{\"schemaVersion\": 1, \"entries\": [{\"factsId\": \"a-1.0\", \"world\": \"a\", \"digest\": null, "
                        + "\"status\": \"gone\"}]}",
                "{\"schemaVersion\": 1, \"entries\": [{\"factsId\": \"a-1.0\", \"world\": \"a\", \"digest\": null, "
                        + "\"status\": \"retired\"}, {\"factsId\": \"a-1.0\", \"world\": \"a\", \"digest\": null, "
                        + "\"status\": \"retired\"}]}")) {
            Files.writeString(f, bad);
            assertThrows(IOException.class, () -> FactsRegistry.load(f), bad);
        }
    }

    /** The committed registry is valid, sorted and retires the pre-hardening fixture ids. */
    @Test
    void theCommittedRegistry() throws IOException {
        Path f = FactsRegistry.file(RegistryAndWorldTest.ROOT);
        FactsRegistry r = FactsRegistry.load(f);
        assertEquals(Files.readString(f), r.toJson(), "the committed file is in canonical form");
        for (String id : List.of("fixture-2026.0", "fixture-at-2026.0")) {
            FactsRegistry.Entry e = r.get(id).orElseThrow();
            assertEquals(FactsRegistry.RETIRED, e.status(), id);
            assertEquals("pre-hardening measurements (Phase 0 review); never reuse", e.note(), id);
        }
        assertEquals(FactsRegistry.ACTIVE, r.get("fixture-2026.1").orElseThrow().status());
        assertEquals(FactsRegistry.ACTIVE, r.get("fixture-at-2026.1").orElseThrow().status());
    }
}
