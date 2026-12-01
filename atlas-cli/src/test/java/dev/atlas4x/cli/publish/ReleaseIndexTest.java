package dev.atlas4x.cli.publish;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;

import dev.atlas4x.cli.release.SyntheticRelease;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class ReleaseIndexTest {

    @TempDir
    Path tmp;

    private static Map<String, Object> title(String de, String en) {
        Map<String, Object> t = new java.util.LinkedHashMap<>();
        t.put("de", de);
        t.put("en", en);
        return t;
    }

    private void release(String id) throws Exception {
        SyntheticRelease.write(tmp.resolve(id), new SyntheticRelease.Variant(id, false, false, Map.of()));
    }

    private List<Object> ids() throws IOException {
        return ReleaseIndex.read(tmp.resolve(ReleaseIndex.FILE)).stream().map(e -> e.get("id")).toList();
    }

    @Test
    void newestFirstDeduplicatedAndPruned() throws Exception {
        release("w-2026.0+facts");
        release("w-2026.0+rules-0.1.0");
        ReleaseIndex.update(tmp, "w-2026.0+facts", title("Fakten", "Facts"));
        ReleaseIndex.update(tmp, "w-2026.0+rules-0.1.0", title("Regeln", "Rules"));
        assertEquals(List.of("w-2026.0+rules-0.1.0", "w-2026.0+facts"), ids());
        ReleaseIndex.update(tmp, "w-2026.0+facts", title("Fakten", "Facts"));
        assertEquals(List.of("w-2026.0+facts", "w-2026.0+rules-0.1.0"), ids());
        // a release directory that disappeared is dropped
        Files.delete(tmp.resolve("w-2026.0+rules-0.1.0/manifest.json"));
        ReleaseIndex.update(tmp, "w-2026.0+facts", title("Fakten", "Facts"));
        assertEquals(List.of("w-2026.0+facts"), ids());
        // no temporary files are left behind
        try (Stream<Path> s = Files.list(tmp)) {
            assertFalse(s.anyMatch(p -> p.getFileName().toString().startsWith(".")
                    && !p.getFileName().toString().equals(ReleaseLock.FILE)));
        }
        assertEquals("""
                [
                  {
                    "id": "w-2026.0+facts",
                    "title": {
                      "de": "Fakten",
                      "en": "Facts"
                    }
                  }
                ]
                """, Files.readString(tmp.resolve(ReleaseIndex.FILE)));
    }

    @Test
    void garbageIndexIsRebuilt() throws Exception {
        release("w-2026.0+facts");
        release("other");
        for (String invalid : List.of("not json", "{}", "[]", "[{\"id\":\"../etc\"},{\"id\":5}]",
                "[{\"id\":\"other\",\"title\":\"bad\"}]")) {
            Files.writeString(tmp.resolve(ReleaseIndex.FILE), invalid);
            ReleaseIndex.update(tmp, "w-2026.0+facts", Map.of("de", "Fakten"));
            assertEquals(List.of("w-2026.0+facts", "other"), ids());
        }
    }

    @Test
    void recoveryRefusesValidJsonWithAMismatchedHash() throws Exception {
        release("w-2026.0+facts");
        Files.writeString(tmp.resolve("w-2026.0+facts/metrics.json"), "\n",
                java.nio.file.StandardOpenOption.APPEND);
        var error = assertThrows(IOException.class, () -> ReleaseIndex.update(tmp, "other", title("X", "X")));
        org.junit.jupiter.api.Assertions.assertTrue(error.getMessage().contains("sha256 mismatch"), error.getMessage());
        assertFalse(Files.exists(tmp.resolve(ReleaseIndex.FILE)));
    }

    @Test
    void recoveryFailsExplicitlyForAnInvalidInstalledManifest() throws Exception {
        release("other");
        Files.writeString(tmp.resolve("other/manifest.json"), "{}");
        IOException failure = assertThrows(IOException.class,
                () -> ReleaseIndex.update(tmp, "a", title("A", "A")));
        org.junit.jupiter.api.Assertions.assertTrue(failure.getMessage().contains("invalid installed release"));
        assertFalse(Files.exists(tmp.resolve(ReleaseIndex.FILE)));
    }
}
