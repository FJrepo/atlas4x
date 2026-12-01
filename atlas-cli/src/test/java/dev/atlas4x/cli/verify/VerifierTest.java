package dev.atlas4x.cli.verify;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.DynamicTest.dynamicTest;

import dev.atlas4x.cli.common.AtlasPaths;
import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.publish.JsonText;
import dev.atlas4x.cli.publish.LineLod;
import dev.atlas4x.cli.release.SyntheticRelease;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.DynamicTest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestFactory;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

class VerifierTest {

    private static final Path CORPUS = Path.of("..", "fixtures", "release-conformance");

    @TempDir
    Path tmp;

    private static Verifier.Check check(Verifier v, String name) {
        return v.checks().stream().filter(c -> c.name().equals(name)).findFirst().orElse(null);
    }

    @TestFactory
    List<DynamicTest> formatChecksMatchEveryConformanceVerdict() throws Exception {
        try (var entries = Files.list(CORPUS)) {
            var cases = entries.filter(Files::isDirectory).sorted().toList();
            assertFalse(cases.isEmpty());
            return cases.stream().map(dir -> dynamicTest(dir.getFileName().toString(), () -> {
                var expect = SyntheticRelease.readJson(dir.resolve("expect.json"));
                assertTrue(expect.path("valid").isBoolean());
                Verifier v = new Verifier(c -> { });
                v.verifyFiles(dir);
                assertEquals(expect.get("valid").booleanValue(), v.ok(), v.checks().toString());
                switch (dir.getFileName().toString()) {
                    case "omit-units", "omit-fragments" -> assertTrue(check(v, "fragment ownership").detail()
                            .startsWith("skipped: unit references need both"), v.checks().toString());
                    case "omit-crossings", "omit-corridors" -> assertTrue(check(v, "world view").detail()
                            .contains("crossing comparison skipped (needs both"), v.checks().toString());
                    default -> { }
                }
            })).toList();
        }
    }

    @Test
    void syntheticReleasePassesTheFileChecks() throws Exception {
        Path dir = SyntheticRelease.write(tmp.resolve("rel"));
        Verifier v = new Verifier(c -> { });
        assertNotNull(v.verifyFiles(dir));
        for (String name : List.of("contract", "integrity", "country shares", "admin units", "edges", "credits")) {
            Verifier.Check c = check(v, name);
            assertNotNull(c, name);
            assertTrue(c.ok(), name + ": " + c.detail());
        }
    }

    @Test
    void strictVerificationRejectsFactsRelabelledAsRules() throws Exception {
        Path dir = copyCase("lens-values");
        Path manifestPath = dir.resolve("manifest.json");
        var manifest = SyntheticRelease.readObject(manifestPath);
        manifest.put("releaseId", "fixture-2026.2+rules-0.2.0");
        manifest.put("facts", "fixture-2026.2");
        manifest.put("ruleset", "rules-0.2.0");
        SyntheticRelease.writeJson(manifestPath, manifest);

        Verifier v = new Verifier(c -> { });
        assertNotNull(v.verifyReleaseId(dir));
        assertNotNull(v.verifyFiles(dir, true));
        var view = check(v, "world view");
        assertFalse(view.ok());
        for (String output : List.of("terrain.class", "terrain.passable", "edges/corridors.json")) {
            assertTrue(view.detail().contains(output), view.detail());
        }
    }

    @Test
    void strictVerificationRequiresTheReliefPolicyEvenWithoutAnExtension() throws Exception {
        Path dir = SyntheticRelease.write(tmp.resolve("rel"));
        Path manifestPath = dir.resolve("manifest.json");
        var manifest = SyntheticRelease.readObject(manifestPath);
        manifest.put("world", "fixture");
        SyntheticRelease.writeJson(manifestPath, manifest);
        var paths = new AtlasPaths(tmp, tmp.resolve("cache"), tmp.resolve("data"));

        Verifier missing = new Verifier(c -> { });
        var id = missing.verifyReleaseId(dir);
        assertNotNull(id);
        missing.reliefPin(dir, id, paths, true);
        assertFalse(check(missing, "relief pin").ok());
        assertTrue(check(missing, "relief pin").detail().startsWith("policy unavailable"));

        Verifier optional = new Verifier(c -> { });
        optional.reliefPin(dir, id, paths, false);
        assertTrue(check(optional, "relief pin").detail().startsWith("skipped: policy unavailable"));

        Path world = paths.worldFile("fixture");
        Files.createDirectories(world.getParent());
        Files.copy(Path.of("..", "worlds", "fixture.yaml"), world);
        Files.writeString(world, "\nrelief: {}\n", java.nio.file.StandardOpenOption.APPEND);
        Verifier withoutRelief = new Verifier(c -> { });
        withoutRelief.reliefPin(dir, id, paths, true);
        assertTrue(check(withoutRelief, "relief pin").ok());
        assertEquals("no relief for this revision", check(withoutRelief, "relief pin").detail());
    }

    @Test
    void reportsMojibakeInPublishedNamesEvenWhenIntegrityPasses() throws Exception {
        Path dir = SyntheticRelease.write(tmp.resolve("rel"));
        String path = "admin/units.json";
        var units = SyntheticRelease.readJson(dir.resolve(path));
        ((ObjectNode) units.get(0)).put("name", "Mondseeâ€“See");
        ((ObjectNode) units.get(1)).put("name", "BÃ¼rs");
        ((ObjectNode) units.get(2)).put("name", "SÃO JOÃO");
        SyntheticRelease.writeJson(dir.resolve(path), units);
        addToManifest(dir, path);

        Verifier verifier = new Verifier(c -> { });
        assertNotNull(verifier.verifyFiles(dir));
        assertTrue(check(verifier, "integrity").ok());
        var encoding = check(verifier, "name encoding");
        assertFalse(encoding.ok());
        assertTrue(encoding.detail().contains("Mondseeâ€“See") && encoding.detail().contains("BÃ¼rs"), encoding.detail());
        assertFalse(encoding.detail().contains("SÃO JOÃO"), encoding.detail());
    }

    @Test
    void explorerDescriptorRequiresACredit() throws Exception {
        Path dir = copyCase("explorer-valid");
        String path = "explorer/catalog.json";
        var catalog = SyntheticRelease.readObject(dir.resolve(path));
        ((ObjectNode) catalog.path("columns").get(0)).putArray("sources").add("uncredited-source");
        SyntheticRelease.writeJson(dir.resolve(path), catalog);
        addToManifest(dir, path);

        Verifier v = new Verifier(c -> { });
        assertNotNull(v.verifyFiles(dir));
        assertTrue(check(v, "integrity").ok());
        var credits = check(v, "credits");
        assertFalse(credits.ok());
        assertTrue(credits.detail().contains("uncredited-source"), credits.detail());
    }

    private Path copyCase(String name) throws Exception {
        Path source = CORPUS.resolve(name);
        Path dir = tmp.resolve(name);
        try (var files = Files.walk(source)) {
            for (Path file : files.sorted().toList()) {
                Files.copy(file, dir.resolve(source.relativize(file)));
            }
        }
        return dir;
    }

    private record Mutation(String name, String file, java.util.function.Consumer<JsonNode> change) {
    }

    @Test
    void rejectsMalformedBrowserFieldsEvenWithCurrentInventory() throws Exception {
        var cases = List.of(
                new Mutation("default-lens", "manifest.json", n -> ((ObjectNode) n).remove("defaultLens")),
                new Mutation("bbox", "manifest.json", n -> ((ObjectNode) n).remove("bbox")),
                new Mutation("bbox-empty", "manifest.json",
                        n -> ((ArrayNode) n.get("bbox")).set(2, n.get("bbox").get(0))),
                new Mutation("grid-width", "manifest.json", n -> ((ObjectNode) n.get("grid")).put("widthMeters", 42)),
                new Mutation("grid-origin", "manifest.json", n -> ((ObjectNode) n.get("grid")).put("originY", 1)),
                new Mutation("grid-orientation", "manifest.json",
                        n -> ((ObjectNode) n.get("grid")).put("orientation", "flat")),
                new Mutation("method-text", "metrics.json", n -> ((ObjectNode) n.get(0)).remove("methodText")),
                new Mutation("scale", "metrics.json", n -> ((ObjectNode) n.get(1)).remove("scale")),
                new Mutation("sources", "metrics.json", n -> ((ObjectNode) n.get(0)).remove("sources")),
                new Mutation("category-label", "metrics.json",
                        n -> ((ObjectNode) n.get(0).at("/scale/categories/0")).remove("label")),
                new Mutation("country-lowercase", "tiles/index.json", n -> ((ArrayNode) n.get("country")).set(0, "at")),
                new Mutation("country-3-letters", "tiles/index.json", n -> ((ArrayNode) n.get("country")).set(0, "AUT")),
                new Mutation("tile-role", "tiles/index.json", n -> ((ArrayNode) n.get("role")).set(0, "other")),
                new Mutation("metric-column-id", "tiles/elev.mean.json", n -> ((ObjectNode) n).remove("metric")),
                new Mutation("line-class", "lines/rivers.json",
                        n -> ((ObjectNode) n.get("features").get(0)).put("class", 0)),
                new Mutation("line-layer", "lines/rivers.json", n -> ((ObjectNode) n).remove("layer")));
        for (var mutation : cases) {
            Path release = SyntheticRelease.write(tmp.resolve(mutation.name()));
            var file = release.resolve(mutation.file());
            var json = SyntheticRelease.readJson(file);
            mutation.change().accept(json);
            SyntheticRelease.writeJson(file, json);
            if (!mutation.file().equals("manifest.json")) {
                addToManifest(release, mutation.file());
            }
            var v = new Verifier(c -> { });
            assertNull(v.verifyFiles(release), mutation.name());
            assertTrue(check(v, "contract").detail().contains(mutation.file()), v.checks().toString());
        }
    }

    @Test
    void rejectsUnderscoreInAnOtherwiseConsistentMetricId() throws Exception {
        Path release = SyntheticRelease.write(tmp.resolve("rel"));
        String id = "built_share";
        Path catalogue = release.resolve("metrics.json");
        JsonNode metrics = SyntheticRelease.readJson(catalogue);
        for (var m : metrics) {
            if (m.path("id").asString().equals("built.share")) {
                ((ObjectNode) m).put("id", id);
            }
        }
        SyntheticRelease.writeJson(catalogue, metrics);
        Path lenses = release.resolve("lenses.json");
        var lensData = SyntheticRelease.readJson(lenses);
        for (var lens : lensData) {
            if (lens.path("metric").asString().equals("built.share")) {
                ((ObjectNode) lens).put("metric", id);
            }
        }
        SyntheticRelease.writeJson(lenses, lensData);
        String oldColumn = "tiles/built.share.json";
        String newColumn = "tiles/" + id + ".json";
        var column = SyntheticRelease.readObject(release.resolve(oldColumn));
        column.put("metric", id);
        Files.delete(release.resolve(oldColumn));
        SyntheticRelease.writeJson(release.resolve(newColumn), column);
        var manifest = SyntheticRelease.readObject(release.resolve("manifest.json"));
        manifest.withObjectProperty("files").remove(oldColumn);
        SyntheticRelease.writeJson(release.resolve("manifest.json"), manifest);
        for (String path : List.of(newColumn, "metrics.json", "lenses.json")) {
            addToManifest(release, path);
        }
        var v = new Verifier(c -> { });
        assertNull(v.verifyFiles(release));
        assertTrue(check(v, "contract").detail().contains("dotted lowercase"), v.checks().toString());
    }

    @Test
    void rejectsCrossingCountsAndFlagsTheBrowserCannotDecode() throws Exception {
        for (var change : List.<java.util.function.Consumer<ObjectNode>>of(
                n -> ((ArrayNode) n.get("count")).set(0, -1),
                n -> ((ArrayNode) n.get("rail")).setNull(0),
                n -> ((ArrayNode) n.get("tile")).set(0, "0"))) {
            Path release = SyntheticRelease.write(Files.createTempDirectory(tmp, "crossing-"));
            String path = "edges/crossings.json";
            Files.createDirectories(release.resolve("edges"));
            var crossing = Mappers.JSON.readTree("""
                    {"tile":[0],"dir":["E"],"road":[null],"rail":[true],"tunnel":[false],"bridge":[false],"count":[1]}
                    """);
            change.accept((ObjectNode) crossing);
            SyntheticRelease.writeJson(release.resolve(path), crossing);
            addToManifest(release, path);
            var v = new Verifier(c -> { });
            v.verifyFiles(release, true);
            assertTrue(check(v, "integrity").ok(), v.checks().toString());
            assertFalse(check(v, "edges").ok(), v.checks().toString());
        }
    }

    @Test
    void corridorValidationContinuesAfterAMissingRulesMetric() throws Exception {
        Path release = SyntheticRelease.write(tmp.resolve("rel"));
        String path = "edges/corridors.json";
        Files.createDirectories(release.resolve("edges"));
        Files.writeString(release.resolve(path), """
                {"tile":[0,0],"dir":["E","E"],"kind":["road","road"],"cost":[1,1]}
                """);
        addToManifest(release, path);
        var v = new Verifier(c -> { });
        v.verifyFiles(release, true);
        var worldView = check(v, "world view");
        assertFalse(worldView.ok());
        assertTrue(worldView.detail().contains("terrain.passable"));
        assertTrue(worldView.detail().contains("duplicate corridor"), worldView.detail());
    }

    @Test
    void duplicateAndNonCanonicalEdgesFail() throws Exception {
        Path dir = SyntheticRelease.write(tmp.resolve("rel"));
        Path edges = dir.resolve("edges/crossings.json");
        Files.createDirectories(edges.getParent());
        Files.writeString(edges, """
                {"tile": [0, 0, 1], "dir": ["E", "E", "W"], "road": [null, "primary", null],
                 "rail": [true, false, true], "tunnel": [false, false, false], "bridge": [false, false, false],
                 "count": [1, 1, 1]}
                """);
        addToManifest(dir, "edges/crossings.json");
        Verifier v = new Verifier(c -> { });
        v.verifyFiles(dir);
        Verifier.Check c = check(v, "edges");
        assertFalse(c.ok());
        assertTrue(c.detail().contains("duplicate") && c.detail().contains("not canonical"), c.detail());
    }

    @Test
    void unlistedFilesFailPipelineInventoryAndHashMismatchesFailFormatChecks() throws Exception {
        Path dir = SyntheticRelease.write(tmp.resolve("rel"));
        Files.writeString(dir.resolve("stray.json"), "{}");
        Verifier v = new Verifier(c -> { });
        var release = v.verifyFiles(dir);
        assertTrue(check(v, "integrity").ok());
        v.verifyPublishedFiles(dir, release);
        assertFalse(check(v, "file inventory").ok());
        assertTrue(check(v, "file inventory").detail().contains("stray.json"));
        Files.writeString(dir.resolve("credits.json"), "\n", java.nio.file.StandardOpenOption.APPEND);
        Verifier changed = new Verifier(c -> { });
        changed.verifyFiles(dir);
        assertFalse(changed.ok());
        assertTrue(changed.checks().toString().contains("credits.json"), changed.checks().toString());
    }

    @Test
    void lineLodIsRecomputedEvenWhenTamperedFileHasAValidHashAndSize() throws Exception {
        Path dir = SyntheticRelease.write(tmp.resolve("rel"));
        Path manifestPath = dir.resolve("manifest.json");
        ObjectNode manifest = (ObjectNode) SyntheticRelease.readJson(manifestPath);
        ObjectNode files = (ObjectNode) manifest.get("files");
        for (var file : LineLod.derive(dir, files.propertyNames()).entrySet()) {
            Path path = dir.resolve(file.getKey());
            Files.createDirectories(path.getParent());
            Files.writeString(path, JsonText.write(file.getValue()));
            files.put(file.getKey(), "sha256:" + Files2.sha256(path));
        }
        ObjectNode sizes = manifest.putObject("sizes");
        for (String file : files.propertyNames()) {
            sizes.put(file, Files.size(dir.resolve(file)));
        }
        Mappers.JSON.writeValue(manifestPath.toFile(), manifest);

        Verifier original = new Verifier(c -> { });
        original.verifyFiles(dir);
        assertTrue(check(original, "line LOD").ok(), original.checks().toString());
        assertTrue(check(original, "file sizes").ok(), original.checks().toString());

        String path = "lines-lod/overview/roads-major.json";
        Files.writeString(dir.resolve(path), "{\"layer\":\"roads-major\",\"features\":[]}");
        files.put(path, "sha256:" + Files2.sha256(dir.resolve(path)));
        sizes.put(path, Files.size(dir.resolve(path)));
        Mappers.JSON.writeValue(manifestPath.toFile(), manifest);
        Verifier changed = new Verifier(c -> { });
        changed.verifyFiles(dir);
        assertTrue(check(changed, "integrity").ok());
        assertTrue(check(changed, "file sizes").ok());
        assertFalse(check(changed, "line LOD").ok());
        assertTrue(check(changed, "line LOD").detail().contains(path));

        sizes.put(path, -1);
        Mappers.JSON.writeValue(manifestPath.toFile(), manifest);
        Verifier wrongSize = new Verifier(c -> { });
        wrongSize.verifyFiles(dir);
        assertFalse(check(wrongSize, "file sizes").ok());
    }

    @Test
    void rebuildComparisonFindsDifferences() throws Exception {
        Path a = SyntheticRelease.write(tmp.resolve("a"));
        Path b = SyntheticRelease.write(tmp.resolve("b"));
        List<Verifier.Check> out = new ArrayList<>();
        Verifier v = new Verifier(out::add);
        v.compareReleases(a, b);
        assertTrue(out.getLast().ok(), out.getLast().detail());
        Files.writeString(b.resolve("lenses.json"), "[]");
        v.compareReleases(a, b);
        assertFalse(out.getLast().ok());
        assertTrue(out.getLast().detail().contains("lenses.json"));
    }

    /** Fragments with a pop column: popWeight × pop.total (null on tiles without pop.total). */
    private static void addFragmentPop(Path dir) throws Exception {
        var r = dev.atlas4x.cli.release.ReleaseReader.read(dir);
        ObjectNode f = SyntheticRelease.readObject(dir.resolve("tiles/fragments.json"));
        var pop = f.putArray("pop");
        for (int i = 0; i < f.path("tile").size(); i++) {
            int t = f.path("tile").get(i).asInt();
            var v = r.values("pop.total");
            if (v.isNull(t)) {
                pop.add(0.0);
            } else {
                pop.add(Math.round(f.path("popWeight").get(i).asDouble() * v.number(t) * 10) / 10.0);
                if (v.number(t) == 0) {
                    // as published: a tile with pop.total 0 has no population weights
                    ((tools.jackson.databind.node.ArrayNode) f.get("popWeight")).set(i, 0.0);
                }
            }
        }
        SyntheticRelease.writeJson(dir.resolve("tiles/fragments.json"), f);
    }

    private static int indexOf(Path dir, dev.atlas4x.core.grid.Hex h) throws Exception {
        return dev.atlas4x.cli.release.ReleaseReader.read(dir).indexOf(h).getAsInt();
    }

    @Test
    void everyMajorityLakeTileMustBeOutside() throws Exception {
        Path dir = SyntheticRelease.write(tmp.resolve("rel"));
        addFragmentPop(dir);
        Verifier v = new Verifier(c -> { });
        v.verifyFiles(dir);
        assertTrue(check(v, "lake tiles").ok(), check(v, "lake tiles").detail());
        // the mixed AT/CH tile east of the centre becomes 70 % undetermined lake: pop.total must be null/outside
        dev.atlas4x.core.grid.Hex mixed = new dev.atlas4x.core.grid.Hex(SyntheticRelease.CENTER.q() + 1,
                SyntheticRelease.CENTER.r());
        int t = indexOf(dir, mixed);
        ObjectNode cs = SyntheticRelease.readObject(dir.resolve("tiles/country-shares.json"));
        for (int i = 0; i < cs.path("tile").size(); i++) {
            if (cs.path("tile").get(i).asInt() == t) {
                ((tools.jackson.databind.node.ArrayNode) cs.get("share")).set(i, 0.15);
                ((tools.jackson.databind.node.ArrayNode) cs.get("iso")).set(i,
                        cs.path("iso").get(i).asString().equals("CH") ? "undetermined" : "AT");
            }
        }
        // AT 0.15 + undetermined 0.15 → make the undetermined row 0.7
        for (int i = 0; i < cs.path("tile").size(); i++) {
            if (cs.path("tile").get(i).asInt() == t && cs.path("iso").get(i).asString().equals("undetermined")) {
                ((tools.jackson.databind.node.ArrayNode) cs.get("share")).set(i, 0.7);
            }
        }
        SyntheticRelease.writeJson(dir.resolve("tiles/country-shares.json"), cs);
        v = new Verifier(c -> { });
        v.verifyFiles(dir);
        Verifier.Check c = check(v, "lake tiles");
        assertFalse(c.ok());
        assertTrue(c.detail().contains(mixed.key() + " pop.total") && c.detail().contains("expected null/outside"),
                c.detail());
        // published as the rule says: passes, and the tile is listed
        ObjectNode pop = SyntheticRelease.readObject(dir.resolve("tiles/pop.total.json"));
        ((tools.jackson.databind.node.ArrayNode) pop.get("values")).setNull(t);
        ((ObjectNode) pop.get("status")).put(String.valueOf(t), "outside");
        SyntheticRelease.writeJson(dir.resolve("tiles/pop.total.json"), pop);
        v = new Verifier(c2 -> { });
        v.verifyFiles(dir);
        assertTrue(check(v, "lake tiles").ok(), check(v, "lake tiles").detail());
        assertTrue(check(v, "lake tiles").detail().contains("[" + mixed.key() + "]"), check(v, "lake tiles").detail());
        // outside on a tile that is not lake fails
        ((ObjectNode) pop.get("status")).put("0", "outside");
        ((tools.jackson.databind.node.ArrayNode) pop.get("values")).setNull(0);
        SyntheticRelease.writeJson(dir.resolve("tiles/pop.total.json"), pop);
        v = new Verifier(c3 -> { });
        v.verifyFiles(dir);
        assertFalse(check(v, "lake tiles").ok());
        assertTrue(check(v, "lake tiles").detail().contains("outside, but known countries"), check(v, "lake tiles")
                .detail());
    }

    @Test
    void aPublishedZeroWithContributionsAndUnequalFragmentSumsFail() throws Exception {
        Path dir = SyntheticRelease.write(tmp.resolve("rel"));
        addFragmentPop(dir);
        Verifier v = new Verifier(c -> { });
        v.verifyFiles(dir);
        assertTrue(check(v, "rounding").ok(), check(v, "rounding").detail());
        int t = indexOf(dir, SyntheticRelease.CENTER);
        ObjectNode pop = SyntheticRelease.readObject(dir.resolve("tiles/pop.total.json"));
        ((tools.jackson.databind.node.ArrayNode) pop.get("values")).set(t, 0.0);
        SyntheticRelease.writeJson(dir.resolve("tiles/pop.total.json"), pop);
        v = new Verifier(c -> { });
        v.verifyFiles(dir);
        Verifier.Check c = check(v, "rounding");
        assertFalse(c.ok());
        assertTrue(c.detail().contains(SyntheticRelease.CENTER.key() + " pop.total = 0 but its fragments contribute"),
                c.detail());
        assertTrue(c.detail().contains("Σ fragment pop"), c.detail());
        // a fragments file without the pop column cannot show that a 0 is real
        ObjectNode f = SyntheticRelease.readObject(dir.resolve("tiles/fragments.json"));
        f.remove("pop");
        SyntheticRelease.writeJson(dir.resolve("tiles/fragments.json"), f);
        v = new Verifier(c2 -> { });
        var release = v.verifyFiles(dir);
        assertTrue(check(v, "rounding").detail().contains("has no optional column pop"), check(v, "rounding").detail());
        v.verifyPublishedFiles(dir, release);
        var columns = check(v, "allocation columns");
        assertFalse(columns.ok());
        assertTrue(columns.detail().contains("[pop]"), columns.detail());
    }

    @Test
    void fragmentAreaCheckRunsOnlyWithBothFiles() throws Exception {
        Path dir = SyntheticRelease.write(tmp.resolve("rel"));
        ObjectNode m = SyntheticRelease.readObject(dir.resolve("manifest.json"));
        ((ObjectNode) m.get("files")).remove("tiles/country-shares.json");
        SyntheticRelease.writeJson(dir.resolve("manifest.json"), m);
        Files.delete(dir.resolve("tiles/country-shares.json"));
        Verifier v = new Verifier(c -> { });
        v.verifyPublishedFiles(dir, v.verifyFiles(dir));
        Verifier.Check c = check(v, "fragments");
        assertTrue(c.ok() && c.detail().startsWith("skipped: Σ areaShare vs country shares needs both"), c.detail());
        assertTrue(c.detail().contains("tiles/country-shares.json not in the release"), c.detail());
    }

    private static void addToManifest(Path dir, String rel) throws Exception {
        ObjectNode m = SyntheticRelease.readObject(dir.resolve("manifest.json"));
        ((ObjectNode) m.get("files")).put(rel, "sha256:" + Files2.sha256(dir.resolve(rel)));
        SyntheticRelease.writeJson(dir.resolve("manifest.json"), m);
    }
}
