package dev.atlas4x.cli.render;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.DynamicTest.dynamicTest;

import dev.atlas4x.cli.release.MetricValues;
import dev.atlas4x.cli.release.Release;
import dev.atlas4x.cli.release.ReleaseFormatException;
import dev.atlas4x.cli.release.ReleaseReader;
import dev.atlas4x.cli.release.SyntheticRelease;
import dev.atlas4x.cli.verify.Verifier;
import dev.atlas4x.core.grid.HexGrid;
import java.util.ArrayList;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import org.junit.jupiter.api.DynamicTest;
import org.junit.jupiter.api.TestFactory;
import tools.jackson.databind.JsonNode;

class ReleaseConformanceTest {
    private static final Path CORPUS = Path.of("..", "fixtures", "release-conformance");

    @TestFactory
    List<DynamicTest> sharedReleaseCorpus() throws IOException {
        try (var entries = Files.list(CORPUS)) {
            var cases = entries.filter(Files::isDirectory).sorted().toList();
            assertFalse(cases.isEmpty(), "release conformance corpus is empty");
            return cases.stream()
                    .map(dir -> dynamicTest(dir.getFileName().toString(), () -> checkCase(dir)))
                    .toList();
        }
    }

    private static void checkCase(Path dir) throws ReleaseFormatException {
        JsonNode expect = SyntheticRelease.readJson(dir.resolve("expect.json"));
        assertTrue(expect.path("valid").isBoolean(), "expect.json must declare validity");
        if (!expect.get("valid").booleanValue()) {
            checkRejection(dir, expect.get("error"));
            return;
        }

        Release release = ReleaseReader.read(dir);
        Map<String, String> listed = release.manifest().files();
        assertEquals(listed.containsKey("tiles/country-shares.json"), release.countryShares().tile().length > 0);
        assertEquals(listed.containsKey("tiles/fragments.json"), release.fragments().tile().length > 0);
        assertEquals(listed.containsKey("admin/units.json"), !release.units().isEmpty());
        assertEquals(listed.containsKey("lines/rivers.json"), release.lines().containsKey("rivers"));
        assertTrue(release.warnings().stream().noneMatch(warning -> warning.startsWith("manifest.json:")),
                release.warnings().toString());
        if (expect.path("verifyMapView").asBoolean()) {
            Verifier verifier = new Verifier(check -> { });
            verifier.verifyFiles(dir);
            assertTrue(verifier.checks().stream().anyMatch(check -> check.name().equals("map view") && check.ok()),
                    verifier.checks().toString());
        }
        if (expect.path("verifyRelief").asBoolean()) {
            Verifier verifier = new Verifier(check -> { });
            verifier.verifyFiles(dir);
            assertTrue(verifier.checks().stream().anyMatch(check -> check.name().equals("relief") && check.ok()),
                    verifier.checks().toString());
            assertTrue(verifier.checks().stream().allMatch(check -> check.ok()), verifier.checks().toString());
        }
        if (expect.has("perCapita")) {
            checkPerCapita(release, expect.get("perCapita"));
        }
        expect.path("fills").properties().forEach(entry -> {
            var options = new LensScene.Options("en", null, false, List.of(), null);
            Scene scene = LensScene.build(release, release.lens(entry.getKey()), options);
            entry.getValue().properties().forEach(fill -> {
                int index = Integer.parseInt(fill.getKey());
                assertEquals(fill.getValue().asString(),
                        "#%06x".formatted(scene.tiles().get(index).fill().color().getRGB() & 0xffffff),
                        entry.getKey() + " tile " + index);
            });
            assertEquals(expect.path("osmCredit").asBoolean(), scene.footer().contains(
                    "© OpenStreetMap contributors · openstreetmap.org/copyright"));
        });
        if (expect.path("osmCredit").asBoolean()) {
            var diff = DiffScene.build(release, release, "sample.value", false, "en", null);
            assertTrue(diff.scene().footer().contains("© OpenStreetMap contributors · openstreetmap.org/copyright"));
        }
        if (expect.has("labelAnchors")) {
            List<Scene.PlaceLabel> labels = new ArrayList<>();
            var grid = HexGrid.eu3035();
            for (JsonNode anchor : expect.get("labelAnchors")) {
                labels.add(new Scene.PlaceLabel(anchor.get("name").asString(),
                        grid.center(release.hex(anchor.get("tile").intValue()))));
            }
            var options = new LensScene.Options("en", null, true, List.of(), null);
            assertEquals(labels, LensScene.build(release, release.lenses().getFirst(), options).labels().stream()
                    .map(label -> new Scene.PlaceLabel(label.text(), label.at())).toList());
        }
    }

    private static void checkRejection(Path dir, JsonNode error) {
        var failure = assertThrows(ReleaseFormatException.class, () -> ReleaseReader.read(dir));
        String path = error.get("path").asString();
        String code = error.get("code").asString();
        assertTrue(failure.problems().stream().anyMatch(problem -> switch (code) {
            case "version" -> problem.startsWith(path + ": unsupported formatVersion ");
            case "missing-file" -> problem.equals(path + ": required file is missing")
                    || problem.equals("manifest.json: listed file '" + path + "' is missing");
            case "invalid" -> (problem.startsWith(path + ":") || problem.startsWith(path + " "))
                    && !problem.contains(" is missing") && !problem.contains("unsupported formatVersion");
            default -> throw new AssertionError("unknown expected error code " + code);
        }), failure.getMessage());
    }

    private static void checkPerCapita(Release release, JsonNode expected) {
        var lens = release.lens(expected.get("lens").asString());
        MetricValues ratios = LensScene.perCapita(release.values(lens.metric()), release.values(lens.perCapitaOf()));
        JsonNode values = expected.get("values");
        assertEquals(values.size(), ratios.size());
        for (int i = 0; i < ratios.size(); i++) {
            JsonNode value = values.get(i);
            assertEquals(value.isNull(), ratios.isNull(i), "null at tile " + i);
            if (!value.isNull()) {
                assertEquals(value.doubleValue(), ratios.number(i), "value at tile " + i);
            }
        }
        Map<Integer, String> statuses = new TreeMap<>();
        expected.get("status").properties().forEach(entry ->
                statuses.put(Integer.parseInt(entry.getKey()), entry.getValue().asString()));
        assertEquals(statuses, ratios.statusMap());
    }
}
