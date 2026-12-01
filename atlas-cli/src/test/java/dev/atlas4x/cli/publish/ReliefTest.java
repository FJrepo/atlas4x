package dev.atlas4x.cli.publish;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.common.Mappers;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

class ReliefTest {
    private static final Path FIXTURE = Path.of("..", "fixtures", "release-conformance", "relief-additive");
    private static final Path LIGHTING = FIXTURE.resolveSibling("relief-lighting-additive");
    private static final String DIGEST = "0".repeat(64);
    private static final double[] BBOX = {-2500, -2900, 2500, 2900};

    @TempDir
    Path tmp;

    @Test
    void conformanceFixtureVerifies() throws IOException {
        assertEquals(List.of(), Relief.verify(FIXTURE, manifest(FIXTURE)));
        assertEquals(DIGEST, Relief.inputSha256(FIXTURE, manifest(FIXTURE)));
    }

    @Test
    void releaseWithoutTheExtensionHasNoRelief() throws IOException {
        Path release = copy();
        ObjectNode m = (ObjectNode) manifest(release);
        m.remove("extensions");
        Files.writeString(release.resolve("manifest.json"), m.toString());
        assertNull(Relief.inputSha256(release, m));
        assertTrue(Relief.verify(release, m).contains("relief files require manifest.extensions.relief"));
    }

    @Test
    void verifyRejectsUnlistedWrongSizeAndMissingTiles() throws IOException {
        Path release = copy();
        Files.writeString(release.resolve("relief/0/9_9.webp"), "x");
        List<String> problems = Relief.verify(release, manifest(release));
        assertTrue(problems.contains("unlisted: relief/0/9_9.webp"), problems.toString());

        Path other = copy();
        Files.write(other.resolve("relief/0/0_0.webp"), new byte[] {'R', 'I', 'F', 'F'});
        assertTrue(Relief.verify(other, manifest(other)).stream().anyMatch(p -> p.startsWith("relief/0/0_0.webp:")));

        Path third = copy();
        ObjectNode m = (ObjectNode) manifest(third);
        ((ObjectNode) m.get("files")).remove("relief/1/0_0.webp");
        assertTrue(Relief.verify(third, m).contains("missing in manifest.files: relief/1/0_0.webp"));
    }

    @Test
    void verifyRejectsATileSetThatDoesNotMatchTheCoverage() throws IOException {
        Path release = copy();
        String index = Files.readString(release.resolve(Relief.INDEX)).replace("[-8000, -8000, 8000, 8000]",
                "[-8000, -8000, 10000, 8000]");
        Files.writeString(release.resolve(Relief.INDEX), index);
        assertTrue(Relief.verify(release, manifest(release)).stream()
                .anyMatch(p -> p.startsWith("levels[0]: tiles must be the 6 tiles")));
    }

    @Test
    void publishAndVerifyRejectCoverageInsideTheWesternEdgeEvenWithTheSameTiles() throws IOException {
        Path p = product();
        Path index = p.resolve(Relief.PRODUCT_INDEX);
        Files.writeString(index, Files.readString(index).replace("[-8000,-8000,8000,8000]", "[-2000,-8000,8000,8000]"));
        var error = assertThrows(IllegalStateException.class, () -> Relief.plan(p, "at", DIGEST, BBOX));
        assertTrue(error.getMessage().contains("coverage must contain the release bbox plus 5 km"), error.getMessage());

        Path release = copy();
        Path sidecar = release.resolve(Relief.INDEX);
        Files.writeString(sidecar, Files.readString(sidecar).replace("[-8000, -8000, 8000, 8000]",
                "[-2000, -8000, 8000, 8000]"));
        ObjectNode m = (ObjectNode) manifest(release);
        ((ObjectNode) m.get("files")).put(Relief.INDEX, "sha256:" + Files2.sha256(sidecar));
        ((ObjectNode) m.get("sizes")).put(Relief.INDEX, Files.size(sidecar));
        assertEquals(List.of("coverage must contain the release bbox plus 5 km on every side"), Relief.verify(release, m));
    }

    @Test
    void theWorldPinCommitsToTheIndexAndEveryTile() throws IOException {
        Path release = copy();
        ObjectNode m = (ObjectNode) manifest(release);
        Map<String, String> files = new LinkedHashMap<>();
        m.path("files").properties().forEach(e -> files.put(e.getKey(), e.getValue().asString()));
        String pin = Relief.bundleDigest(files);
        assertNull(Relief.pinProblem(m, pin));
        assertEquals("the release revision has no relief pin", Relief.pinProblem(m, null));
        ((ObjectNode) m.get("files")).put("relief/0/0_0.webp", "sha256:" + DIGEST);
        assertTrue(Relief.pinProblem(m, pin).contains("differs from world pin"));
        m.remove("extensions");
        assertEquals("pinned relief is missing from the release", Relief.pinProblem(m, pin));
    }

    @Test
    void planCopiesAValidProductAndRefusesAnotherDem() throws IOException {
        Path product = product();
        Relief.Plan plan = Relief.plan(product, "at", DIGEST, BBOX);
        assertEquals(8, plan.tiles().size());
        assertEquals(Files.readString(FIXTURE.resolve(Relief.INDEX)), JsonText.write(plan.index()));
        assertEquals(Map.of("scheme", Relief.SCHEME, "index", Relief.INDEX), plan.extension());

        var stale = assertThrows(IllegalStateException.class, () -> Relief.plan(product, "at", "1".repeat(64), BBOX));
        assertTrue(stale.getMessage().contains("re-run tools/relief/build.sh"), stale.getMessage());
        assertThrows(IllegalStateException.class, () -> Relief.plan(product, "fixture", DIGEST, BBOX));

        Files.write(product.resolve("1/0_0.webp"), new byte[] {1, 2, 3});
        var changed = assertThrows(IllegalStateException.class, () -> Relief.plan(product, "at", DIGEST, BBOX));
        assertTrue(changed.getMessage().contains("tile differs from relief.json: 1/0_0.webp"), changed.getMessage());
    }

    @Test
    void publishRefusesDifferentCurrentBundleAndWritesArchivedV1Bytes() throws IOException {
        Path current = product(LIGHTING);
        Map<String, String> installed = new LinkedHashMap<>();
        manifest(FIXTURE).path("files").properties().forEach(e -> installed.put(e.getKey(), e.getValue().asString()));
        installed.keySet().removeIf(path -> !Relief.isSidecar(path));
        String pin = Relief.bundleDigest(installed);

        var error = assertThrows(IllegalStateException.class, () -> Relief.writePinned(current, "at", DIGEST, BBOX,
                pin, pin, false, tmp.resolve("refused"), new LinkedHashMap<>(), line -> { }));
        assertTrue(error.getMessage().contains("differs from world pin " + pin), error.getMessage());

        Path archive = current.resolve("bundles").resolve(pin.substring("sha256:".length()));
        Files.createDirectories(archive.getParent());
        Files.move(product(), archive);
        Path published = tmp.resolve("published");
        Map<String, String> hashes = new LinkedHashMap<>();
        assertEquals(Relief.extension(), Relief.writePinned(current, "at", DIGEST, BBOX, pin, pin, false,
                published, hashes, line -> { }));
        assertEquals(installed, hashes);
        for (String file : hashes.keySet()) {
            assertArrayEquals(Files.readAllBytes(FIXTURE.resolve(file)), Files.readAllBytes(published.resolve(file)), file);
        }
    }

    @Test
    void plansAndVerifiesLightingOnTheSameGridAsShade() throws IOException {
        Path product = product(LIGHTING);
        Relief.Plan plan = Relief.plan(product, "at", DIGEST, BBOX);
        assertEquals(24, plan.tiles().size());
        assertEquals(Files.readString(LIGHTING.resolve(Relief.INDEX)), JsonText.write(plan.index()));

        Files.delete(product.resolve("normal/1/0_0.webp"));
        var missing = assertThrows(IllegalStateException.class, () -> Relief.plan(product, "at", DIGEST, BBOX));
        assertTrue(missing.getMessage().contains("missing tile normal/1/0_0.webp"), missing.getMessage());

        Path release = copy(LIGHTING);
        ObjectNode m = (ObjectNode) manifest(release);
        ((ObjectNode) m.get("files")).remove("relief/ao/1/0_0.webp");
        assertTrue(Relief.verify(release, m).contains("missing in manifest.files: relief/ao/1/0_0.webp"));
        Files.writeString(release.resolve("relief/normal/0/0_0.webp"), "not an image");
        assertTrue(Relief.verify(release, m).stream().anyMatch(p -> p.startsWith("relief/normal/0/0_0.webp:")));
    }

    @Test
    void publicPublisherRedactsBeforeCheckingThePinAndPreservesTiles() throws IOException {
        Path product = product();
        Path generatorIndex = product.resolve(Relief.PRODUCT_INDEX);
        var generatorProduct = (ObjectNode) Mappers.JSON.readTree(generatorIndex);
        ((ObjectNode) generatorProduct.get("generator")).put("device", "Build workstation");
        Files.writeString(generatorIndex, generatorProduct.toString());

        var plan = Relief.plan(product, "at", DIGEST, BBOX);
        var publicHashes = new LinkedHashMap<String, String>();
        var localHashes = new LinkedHashMap<String, String>();
        for (String path : plan.tiles().keySet()) {
            publicHashes.put(path, "sha256:" + Files2.sha256(FIXTURE.resolve(path)));
        }
        localHashes.putAll(publicHashes);
        localHashes.put(Relief.INDEX, "sha256:" + Files2.sha256(JsonText.write(plan.index())));
        publicHashes.put(Relief.INDEX, "sha256:" + Files2.sha256(FIXTURE.resolve(Relief.INDEX)));
        String localPin = Relief.bundleDigest(localHashes);
        String publicPin = Relief.bundleDigest(publicHashes);

        Path published = tmp.resolve("public");
        var installed = new LinkedHashMap<String, String>();
        Relief.writePinned(product, "at", DIGEST, BBOX, publicPin, localPin, true,
                published, installed, line -> { });
        Files.copy(FIXTURE.resolve("credits.json"), published.resolve("credits.json"));
        assertEquals(publicHashes, installed);
        assertEquals(List.of(), Relief.verify(published, manifest(FIXTURE)));
        assertTrue(Mappers.JSON.readTree(generatorIndex).path("generator").has("device"));
        for (String path : installed.keySet()) {
            assertArrayEquals(Files.readAllBytes(FIXTURE.resolve(path)), Files.readAllBytes(published.resolve(path)), path);
        }
    }

    @Test
    void rejectsAnIndexWithOnlyOneLightingLayer() throws IOException {
        Path release = copy(LIGHTING);
        Path index = release.resolve(Relief.INDEX);
        ObjectNode data = (ObjectNode) Mappers.JSON.readTree(index);
        ((ObjectNode) data.get("layers")).remove("ao");
        Files.writeString(index, data.toString());
        assertTrue(Relief.verify(release, manifest(release)).stream().anyMatch(p -> p.startsWith("layers must declare")));
    }

    /** A generator product (relief.json with world and per-file hashes) built from the fixture. */
    private Path product() throws IOException {
        return product(FIXTURE);
    }

    private Path product(Path fixture) throws IOException {
        Path product = Files.createTempDirectory(tmp, "product");
        ObjectNode g = (ObjectNode) Mappers.JSON.readTree(fixture.resolve(Relief.INDEX));
        g.put("world", "at");
        Map<String, Object> files = new LinkedHashMap<>();
        for (JsonNode lv : g.get("levels")) {
            ((ObjectNode) lv).remove("path");
        }
        Path sidecar = fixture.resolve("relief");
        try (Stream<Path> paths = Files.walk(sidecar)) {
            for (Path src : paths.filter(p -> p.toString().endsWith(".webp")).toList()) {
                Path rel = sidecar.relativize(src);
                Path dst = product.resolve(rel);
                Files.createDirectories(dst.getParent());
                Files.copy(src, dst);
                files.put(rel.toString(), Map.of("sha256", Files2.sha256(src), "bytes", Files.size(src)));
            }
        }
        g.set("files", Mappers.JSON.valueToTree(files));
        Files.writeString(product.resolve(Relief.PRODUCT_INDEX), g.toString());
        return product;
    }

    private Path copy() throws IOException {
        return copy(FIXTURE);
    }

    private Path copy(Path fixture) throws IOException {
        Path dst = Files.createTempDirectory(tmp, "release");
        try (Stream<Path> s = Files.walk(fixture)) {
            for (Path p : s.toList()) {
                Path t = dst.resolve(fixture.relativize(p).toString());
                if (Files.isDirectory(p)) {
                    Files.createDirectories(t);
                } else {
                    Files.copy(p, t);
                }
            }
        }
        return dst;
    }

    private static JsonNode manifest(Path release) throws IOException {
        return Mappers.JSON.readTree(release.resolve("manifest.json"));
    }
}
