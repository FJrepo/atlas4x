package dev.atlas4x.cli.publish;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.release.SyntheticRelease;
import dev.atlas4x.cli.registry.Registry;
import dev.atlas4x.core.grid.Hex;
import java.io.IOException;
import java.math.BigDecimal;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.function.Consumer;
import java.util.function.Function;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * The facts digest covers the facts files, the measurement semantics of the non-rule metrics, the grid identity, the
 * consumed inputs and their sources' licence flags, and nothing presentational.
 */
class FactsDigestTest {

    static final ObjectMapper MAPPER = new ObjectMapper();

    @TempDir
    Path tmp;

    Path dir;
    Map<String, FactsDigest.LicenceFlags> licences;

    @BeforeEach
    void release() throws IOException {
        dir = SyntheticRelease.write(tmp.resolve("r"));
        manifest(m -> {
            ArrayNode inputs = m.putArray("inputs");
            inputs.addObject().put("source", "ghsl").put("asset", "pop").put("file", "pop.tif")
                    .put("sha256", "a".repeat(64));
            inputs.addObject().put("source", "copernicus-dem").put("asset", "tiles").put("file", "N47E009.tif")
                    .put("sha256", "b".repeat(64));
            inputs.addObject().put("source", "copernicus-dem").put("asset", "tiles").put("file", "N47E010.tif")
                    .put("sha256", "c".repeat(64));
        });
        licences = new HashMap<>();
        licences.put("ghsl", new FactsDigest.LicenceFlags("CC BY 4.0", "yes", "no"));
        licences.put("copernicus-dem", new FactsDigest.LicenceFlags("Copernicus DEM licence", "conditional", null));
    }

    String digest() throws IOException {
        return FactsDigest.of(FactsDigest.read(dir), licences::get);
    }

    void manifest(Consumer<ObjectNode> change) throws IOException {
        ObjectNode m = SyntheticRelease.readObject(dir.resolve("manifest.json"));
        change.accept(m);
        SyntheticRelease.writeJson(dir.resolve("manifest.json"), m);
    }

    /** Changes the metric {@code id} in metrics.json and re-records its hash in the manifest. */
    void metric(String id, Consumer<ObjectNode> change) throws IOException {
        ArrayNode metrics = (ArrayNode) SyntheticRelease.readJson(dir.resolve("metrics.json"));
        boolean found = false;
        for (var x : metrics) {
            if (id.equals(x.path("id").asString())) {
                change.accept((ObjectNode) x);
                found = true;
            }
        }
        assertTrue(found, id);
        SyntheticRelease.writeJson(dir.resolve("metrics.json"), metrics);
        rehash("metrics.json");
    }

    void rehash(String file) throws IOException {
        manifest(m -> {
            try {
                ((ObjectNode) m.get("files")).put(file, "sha256:" + Files2.sha256(dir.resolve(file)));
            } catch (IOException e) {
                throw new IllegalStateException(e);
            }
        });
    }

    @Test
    void theProjectionListsEveryCoveredItem() throws IOException {
        String p = FactsDigest.projection(FactsDigest.read(dir), licences::get);
        List<String> lines = p.lines().toList();
        assertEquals("atlas4x-facts-digest 2", lines.getFirst());
        assertEquals("grid {\"id\":\"eu3035-hex5k-v1\",\"crs\":\"EPSG:3035\",\"orientation\":\"pointy\","
                + "\"widthMeters\":5000,\"originX\":0,\"originY\":0}", lines.get(1));
        assertTrue(lines.contains("metric {\"id\":\"pop.total\",\"unit\":\"persons\",\"kind\":\"extensive\","
                + "\"method\":\"modelled\",\"comparability\":\"EU\",\"referencePeriod\":\"2026-01-01\","
                + "\"sources\":[\"ghsl-pop\",\"statat-population-2026\"]}"), p);
        // rule metrics (terrain.class) are the ruleset's, not the facts'
        assertFalse(p.contains("terrain.class"), p);
        assertTrue(lines.contains("input copernicus-dem tiles N47E009.tif " + "b".repeat(64)), p);
        assertTrue(lines.contains("licence copernicus-dem {\"licence\":\"Copernicus DEM licence\","
                + "\"redistribution\":\"conditional\",\"shareAlike\":null}"), p);
        assertEquals(2, lines.stream().filter(l -> l.startsWith("licence ")).count(), p);
        // lines in a fixed order: files, metrics, inputs, licences (each sorted)
        List<String> kinds = lines.stream().skip(2).map(l -> l.substring(0, l.indexOf(' '))).distinct().toList();
        assertEquals(List.of("file", "metric", "input", "licence"), kinds);
        Set<String> files = FactsDigest.factsFiles(dir).keySet();
        assertTrue(files.containsAll(List.of("tiles/index.json", "tiles/country-shares.json", "tiles/fragments.json",
                "admin/units.json", "tiles/pop.total.json", "lines/rail.json")), files.toString());
        assertFalse(files.contains("credits.json") || files.contains("metrics.json") || files.contains("lenses.json")
                || files.contains("edges/corridors.json") || files.contains("tiles/terrain.class.json"),
                files.toString());
        assertTrue(digest().matches("sha256:[0-9a-f]{64}"));
    }

    @Test
    void primaryMunicipalObservationIsInventoriedOutsideDefinitionTwo() throws Exception {
        String original = digest();
        String rel = "explorer/municipality/age.median.json";
        Path column = dir.resolve(rel);
        Files.createDirectories(column.getParent());
        Files.writeString(column, """
                {"column":"age.median","level":"municipality","values":[null],"status":{"0":"suppressed"}}
                """);
        rehash(rel);
        assertEquals(original, digest());
        assertFalse(FactsDigest.factsFiles(dir).containsKey(rel));
        Files.writeString(column, """
                {"column":"age.median","level":"municipality","values":[42],"status":{}}
                """);
        rehash(rel);
        assertEquals(original, digest());
    }

    @Test
    void meaningAndProvenanceChangeTheDigest() throws IOException {
        String d0 = digest();
        metric("pop.total", x -> x.put("unit", "thousand persons"));
        String unit = digest();
        assertNotEquals(d0, unit, "unit");
        metric("pop.total", x -> x.put("unit", "persons"));
        assertEquals(d0, digest(), "back to the original");

        metric("pop.total", x -> x.put("referencePeriod", "2025-01-01"));
        assertNotEquals(d0, digest(), "referencePeriod");
        metric("pop.total", x -> x.put("referencePeriod", "2026-01-01"));

        metric("pop.total", x -> x.put("method", "measured"));
        assertNotEquals(d0, digest(), "method");
        metric("pop.total", x -> x.put("method", "modelled"));
        metric("pop.total", x -> ((ArrayNode) x.get("sources")).add("osm"));
        assertNotEquals(d0, digest(), "sources");
        metric("pop.total", x -> ((ArrayNode) x.get("sources")).remove(2));
        metric("pop.total", x -> x.put("comparability", "national"));
        assertNotEquals(d0, digest(), "comparability");
        metric("pop.total", x -> x.put("comparability", "EU"));
        assertEquals(d0, digest());

        manifest(m -> ((ObjectNode) m.get("inputs").get(0)).put("sha256", "d".repeat(64)));
        assertNotEquals(d0, digest(), "an input's sha256");
        manifest(m -> ((ObjectNode) m.get("inputs").get(0)).put("sha256", "a".repeat(64)));
        assertEquals(d0, digest());

        licences.put("ghsl", new FactsDigest.LicenceFlags("CC BY 4.0", "no", "no"));
        assertNotEquals(d0, digest(), "a source's redistribution flag");
        licences.put("ghsl", new FactsDigest.LicenceFlags("CC BY 4.0", "yes", "odbl"));
        assertNotEquals(d0, digest(), "a source's shareAlike flag");
        licences.put("ghsl", new FactsDigest.LicenceFlags("CC BY-SA 4.0", "yes", "no"));
        assertNotEquals(d0, digest(), "a source's licence");
        licences.put("ghsl", new FactsDigest.LicenceFlags("CC BY 4.0", "yes", "no"));
        assertEquals(d0, digest());

        manifest(m -> ((ObjectNode) m.get("grid")).put("id", "eu3035-hex5k-v2"));
        assertNotEquals(d0, digest(), "grid id");
        manifest(m -> ((ObjectNode) m.get("grid")).put("id", "eu3035-hex5k-v1").put("widthMeters", 5001));
        assertNotEquals(d0, digest(), "grid width");
        manifest(m -> ((ObjectNode) m.get("grid")).put("widthMeters", 5000.0));
        assertEquals(d0, digest(), "5000.0 and 5000 are the same number");

        Hex h = SyntheticRelease.baseHexes().get(3);
        Path other = SyntheticRelease.write(tmp.resolve("other"), new SyntheticRelease.Variant("x", false, false,
                Map.of(h, 4242.0)));
        ObjectNode mine = SyntheticRelease.readObject(dir.resolve("manifest.json"));
        ObjectNode theirs = SyntheticRelease.readObject(other.resolve("manifest.json"));
        theirs.set("inputs", mine.get("inputs"));
        SyntheticRelease.writeJson(other.resolve("manifest.json"), theirs);
        assertNotEquals(d0, FactsDigest.of(FactsDigest.read(other), licences::get), "another population");
    }

    @Test
    void presentationDoesNotChangeTheDigest() throws IOException {
        String d0 = digest();
        metric("pop.total", x -> x.putObject("label").put("de", "Einwohner").put("en", "Inhabitants"));
        metric("pop.total", x -> x.putObject("methodText").put("de", "anders").put("en", "other"));
        metric("pop.total", x -> ((ObjectNode) x.get("scale")).putArray("breaks").add(1).add(2).add(3));
        // colours of a rule metric's categories and the rule metric itself belong to the view
        metric("terrain.class", x -> ((ObjectNode) x.get("scale").get("categories").get(0)).put("color", "#000000"));
        metric("terrain.class", x -> x.put("unit", "category"));
        Files.writeString(dir.resolve("lenses.json"), Files.readString(dir.resolve("lenses.json")).replace("]", " ]"));
        rehash("lenses.json");
        Files.writeString(dir.resolve("credits.json"), Files.readString(dir.resolve("credits.json")).replace("]", " ]"));
        rehash("credits.json");
        Files.writeString(dir.resolve("tiles/terrain.class.json"),
                Files.readString(dir.resolve("tiles/terrain.class.json")) + " ");
        rehash("tiles/terrain.class.json");
        Files.createDirectories(dir.resolve("features"));
        for (String file : List.of("features/lakes.json", "tiles/lake-features.json", "tiles/unknown-sidecar.json")) {
            Files.writeString(dir.resolve(file), "[]\n");
            rehash(file);
        }
        manifest(m -> m.put("releaseId", "renamed").put("audience", "public").putObject("title").put("de", "x"));
        manifest(m -> ((ObjectNode) m.get("toolchain")).put("java", "26"));
        // the order of inputs in the manifest
        manifest(m -> {
            ArrayNode in = (ArrayNode) m.get("inputs");
            in.add(in.remove(0));
        });
        // flags of sources that are not inputs
        licences.put("osm", new FactsDigest.LicenceFlags("ODbL 1.0", "yes", "odbl"));
        assertEquals(d0, digest());
    }

    @Test
    void unescoAndWonderFeaturesAreFacts() throws IOException {
        for (String path : List.of("tiles/unesco-features.json", "tiles/wonder-features.json")) {
            String before = digest();
            Files.writeString(dir.resolve(path), "[]\n");
            rehash(path);
            assertNotEquals(before, digest(), path);
        }
    }

    @Test
    void recomputesEveryInstalledEditionFromItsFactsFiles() throws IOException {
        Path root = Path.of("..");
        Path releases = root.resolve("data/releases");
        assumeTrue(Files.isDirectory(releases), "No installed releases");
        Registry registry = Registry.load(root.resolve("sources.yaml"));
        var sourceLicences = FactsDigest.licences(registry);
        var allowedFixed = Set.of("tiles/index.json", "tiles/country-shares.json", "tiles/fragments.json",
                "admin/units.json", "edges/crossings.json", "tiles/unesco-features.json", "tiles/wonder-features.json");
        int tested = 0;
        try (var dirs = Files.list(releases)) {
            for (Path edition : dirs.filter(Files::isDirectory).sorted().toList()) {
                Path manifestPath = edition.resolve("manifest.json");
                if (!Files.isRegularFile(manifestPath)) {
                    continue;
                }
                JsonNode manifest = SyntheticRelease.readJson(manifestPath);
                if (!manifest.path("factsDigest").isString()) {
                    continue; // Mock and pre-digest directories have no recorded identity to recompute.
                }
                var metrics = new TreeMap<String, JsonNode>();
                SyntheticRelease.readJson(edition.resolve("metrics.json")).forEach(metric -> {
                    if (!"rule".equals(metric.path("method").asString())) {
                        metrics.put(metric.path("id").asString(), metric);
                    }
                });
                var files = new TreeSet<String>(allowedFixed);
                metrics.keySet().forEach(id -> files.add("tiles/" + id + ".json"));
                manifest.path("files").properties().forEach(entry -> {
                    if (entry.getKey().matches("lines/[^/]+\\.json")) {
                        files.add(entry.getKey());
                    }
                });
                var fileLines = new StringBuilder();
                for (String path : files) {
                    if (manifest.path("files").has(path)) {
                        String hash = Files2.sha256(edition.resolve(path));
                        assertEquals("sha256:" + hash, manifest.path("files").path(path).asString(), edition + "/" + path);
                        fileLines.append(path).append(' ').append(hash).append('\n');
                    }
                }
                var projection = new StringBuilder("atlas4x-facts-digest 2\n");
                projection.append("grid ").append(FactsDigest.canonical(fields(manifest.path("grid"),
                        "id", "crs", "orientation", "widthMeters", "originX", "originY"))).append('\n');
                fileLines.toString().lines().forEach(line -> projection.append("file ").append(line).append('\n'));
                for (JsonNode metric : metrics.values()) {
                    var semantics = fields(metric, "id", "unit", "kind", "method", "comparability", "referencePeriod");
                    List<String> sources = new java.util.ArrayList<>();
                    metric.path("sources").forEach(source -> sources.add(source.asString()));
                    sources.sort(null);
                    semantics.put("sources", sources);
                    projection.append("metric ").append(FactsDigest.canonical(semantics)).append('\n');
                }
                var inputLines = new TreeSet<String>();
                var sourceIds = new TreeSet<String>();
                for (JsonNode input : manifest.path("inputs")) {
                    String source = input.path("source").asString();
                    sourceIds.add(source);
                    inputLines.add(String.join(" ", "input", source, input.path("asset").asString(),
                            input.path("file").asString(), input.path("sha256").asString()));
                }
                inputLines.forEach(line -> projection.append(line).append('\n'));
                for (String source : sourceIds) {
                    var licence = sourceLicences.apply(source);
                    var flags = new LinkedHashMap<String, String>();
                    flags.put("licence", licence.licence());
                    flags.put("redistribution", licence.redistribution());
                    flags.put("shareAlike", licence.shareAlike());
                    projection.append("licence ").append(source).append(' ')
                            .append(FactsDigest.canonical(flags)).append('\n');
                }
                String recorded = manifest.path("factsDigest").asString();
                assertEquals(recorded, "sha256:" + Files2.sha256(projection.toString()), edition.toString());
                assertEquals(recorded, FactsDigest.of(edition, registry), edition.toString());
                tested++;
            }
        }
        assumeTrue(tested > 0, "No installed editions have a recorded facts digest");
        System.out.println("Recomputed facts digest from byte hashes of " + tested + " installed editions");
    }

    private static Map<String, Object> fields(JsonNode node, String... keys) {
        Map<String, Object> fields = new LinkedHashMap<>();
        for (String key : keys) {
            fields.put(key, node.get(key));
        }
        return fields;
    }

    @Test
    void aConsumedSourceMustHaveLicenceFlags() {
        licences.remove("ghsl");
        IllegalArgumentException e = assertThrows(IllegalArgumentException.class, this::digest);
        assertTrue(e.getMessage().contains("ghsl"), e.getMessage());
    }

    /**
     * Publish computes the digest from the in-memory content (BigDecimal grid values, maps with nulls), verify from the
     * files written by {@link JsonText}: both must give the same digest.
     */
    @Test
    void publishAndVerifyComputeTheSameDigest() throws IOException {
        Map<String, Object> metric = new LinkedHashMap<>();
        metric.put("id", "pop.total");
        metric.put("label", Map.of("de", "Bevölkerung", "en", "Population"));
        metric.put("unit", "persons");
        metric.put("kind", "extensive");
        metric.put("comparability", "EU");
        metric.put("method", "modelled");
        metric.put("methodText", Map.of("de", "x", "en", "x"));
        metric.put("referencePeriod", null);
        metric.put("sources", List.of("statat-population-2026", "ghsl"));
        metric.put("scale", Map.of("type", "quantile", "breaks", List.of(new BigDecimal("0.5"), new BigDecimal("10"))));
        List<Map<String, Object>> metrics = List.of(metric);
        var lineage = new dev.atlas4x.cli.common.InputLineage(Map.of("tiles/pop.total.json", List.of(
                new dev.atlas4x.cli.common.InputLineage.Input("ghsl", "pop", "pop.tif", "a".repeat(64)))));
        List<Map<String, Object>> inputs = Publisher.inputs(lineage);
        Map<String, String> files = Map.of("tiles/index.json", "sha256:" + "1".repeat(64),
                "tiles/pop.total.json", "sha256:" + "2".repeat(64), "credits.json", "sha256:" + "3".repeat(64));
        Function<String, FactsDigest.LicenceFlags> lic = licences::get;
        String inMemory = FactsDigest.of(new FactsDigest.Basis(files, MAPPER.valueToTree(metrics),
                MAPPER.valueToTree(Publisher.grid()), MAPPER.valueToTree(inputs)), lic);

        Path r = tmp.resolve("written");
        Files.createDirectories(r);
        Files.writeString(r.resolve("metrics.json"), JsonText.write(metrics));
        Map<String, Object> manifest = new LinkedHashMap<>();
        manifest.put("grid", Publisher.grid());
        manifest.put("files", files);
        manifest.put("inputs", inputs);
        Files.writeString(r.resolve("manifest.json"), JsonText.write(manifest));
        assertEquals(inMemory, FactsDigest.of(FactsDigest.read(r), lic));
        assertTrue(FactsDigest.projection(FactsDigest.read(r), lic).contains("\"referencePeriod\":null"));
    }
}
