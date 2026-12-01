package dev.atlas4x.cli.publish;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.facts.MetricCatalog;
import dev.atlas4x.cli.release.SyntheticRelease;
import dev.atlas4x.core.stats.Rounding;
import java.io.IOException;
import java.math.BigDecimal;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class PublishUnitTest {

    @TempDir
    Path tmp;

    @Test
    void jsonIsDeterministicAndCompact() {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("metric", "pop.total");
        m.put("values", Arrays.asList(JsonText.num(Rounding.round(1234.04, 1)), null, JsonText.num(Rounding.round(0.0, 1)),
                JsonText.num(Rounding.round(12000000.0, 1))));
        m.put("coords", List.of(List.of(new BigDecimal("1.5"), new BigDecimal("2")),
                List.of(new BigDecimal("3"), new BigDecimal("4.25"))));
        m.put("label", Map.of("de", "Bevölkerung \"x\""));
        String json = JsonText.write(m);
        assertEquals("""
                {
                  "metric": "pop.total",
                  "values": [1234, null, 0, 12000000],
                  "coords": [[1.5, 2], [3, 4.25]],
                  "label": {
                    "de": "Bevölkerung \\"x\\""
                  }
                }
                """, json);
        assertEquals(json, JsonText.write(m));
    }

    @Test
    void jsonRejectsUnroundedDoubles() {
        assertThrows(IllegalArgumentException.class, () -> JsonText.write(List.of(1.5)));
    }

    @Test
    void populationReferenceTextUsesObservedRolesAndDates() {
        var periods = List.of(Map.of("scope", "full", "iso", "AT", "date", "2026-01-01"),
                Map.of("scope", "fog", "iso", "LI", "date", "2021-01-01"));
        assertEquals("full AT 2026-01-01, fog LI 2021-01-01", Publisher.populationReferenceText(periods));
    }

    @Test
    void catalogueIsConsistent() {
        java.util.Set<String> ids = new java.util.HashSet<>();
        for (MetricCatalog.MetricDef m : MetricCatalog.METRICS) {
            assertTrue(ids.add(m.id()), "duplicate " + m.id());
            assertTrue(m.id().matches("[a-z0-9_]+(\\.[a-z0-9_]+)*"), m.id());
            assertFalse(m.sources().isEmpty(), m.id());
        }
        for (MetricCatalog.LensDef l : MetricCatalog.LENSES) {
            assertTrue(ids.contains(l.metric()), l.metric());
        }
        assertTrue(MetricCatalog.LENSES.stream().anyMatch(l -> l.id().equals(MetricCatalog.DEFAULT_LENS)));
    }

    @Test
    void installRenamesIntoANewDirectoryAndListsIt() throws IOException {
        Path releases = tmp.resolve("releases");
        Path fresh = SyntheticRelease.write(releases.resolve(".r.tmp"),
                new SyntheticRelease.Variant("r", false, false, Map.of()));
        assertEquals(ReleaseInstaller.Outcome.INSTALLED,
                ReleaseInstaller.install(fresh, releases, "r", Map.of("en", (Object) "R"), null, l -> { }));
        assertTrue(Files.isRegularFile(releases.resolve("r/manifest.json")));
        assertFalse(Files.exists(fresh));
        assertTrue(ReleaseIndex.lists(releases, "r"));
        try (var s = Files.list(releases)) {
            assertEquals(List.of(ReleaseLock.FILE, ReleaseIndex.FILE, "r"),
                    s.map(p -> p.getFileName().toString()).sorted().toList());
        }
    }

    @Test
    void anInvalidReleaseInstallsNothingAndKeepsTheOthers() throws IOException {
        Path releases = tmp.resolve("releases");
        ReleaseInstaller.install(SyntheticRelease.write(releases.resolve(".a.tmp"),
                new SyntheticRelease.Variant("a", false, false, Map.of())), releases, "a",
                Map.of("en", (Object) "A"), null, l -> { });
        Path broken = SyntheticRelease.write(releases.resolve(".r.tmp"));
        Files.delete(broken.resolve("tiles/index.json"));
        IOException e = assertThrows(IOException.class,
                () -> ReleaseInstaller.install(broken, releases, "r", Map.of("en", (Object) "R"), null, l -> { }));
        assertTrue(e.getMessage().contains("nothing installed"), e.getMessage());
        assertFalse(Files.exists(releases.resolve("r")));
        assertTrue(Files.isRegularFile(releases.resolve("a/manifest.json")));
        assertEquals(List.of("a"), ReleaseIndex.read(releases.resolve(ReleaseIndex.FILE)).stream()
                .map(x -> x.get("id")).toList());
    }
}
