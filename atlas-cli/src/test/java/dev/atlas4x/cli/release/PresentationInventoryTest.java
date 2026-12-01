package dev.atlas4x.cli.release;

import static org.junit.jupiter.api.Assertions.*;

import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.common.Mappers;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Base64;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import tools.jackson.databind.node.ObjectNode;

class PresentationInventoryTest {
    private static final Path CASES = Path.of("..", "fixtures", "release-conformance");

    @ParameterizedTest
    @ValueSource(strings = {"size", "digest", "duplicate", "keys"})
    void rejectsMalformedInventory(String defect, @TempDir Path dir) throws IOException {
        Path fixture = CASES.resolve("relief-split");
        Path file = Files.copy(fixture.resolve(ReliefInventory.FILE), dir.resolve(ReliefInventory.FILE));
        var manifest = Mappers.JSON.readTree(fixture.resolve("manifest.json"));
        var sizes = (ObjectNode) manifest.get("sizes");
        var hashes = (ObjectNode) manifest.get("files");
        var shard = Mappers.JSON.readTree(file);
        String tile = shard.get("files").propertyNames().iterator().next();
        switch (defect) {
            case "size" -> sizes.put(ReliefInventory.FILE, Files.size(file) + 1);
            case "digest" -> hashes.put(ReliefInventory.FILE, "sha256:" + "0".repeat(64));
            case "duplicate" -> hashes.set(tile, shard.get("files").get(tile));
            case "keys" -> {
                var lengths = (ObjectNode) shard.get("sizes");
                lengths.set("relief/2/0_0.webp", lengths.remove(tile));
                Files.writeString(file, Mappers.JSON.writeValueAsString(shard));
                sizes.put(ReliefInventory.FILE, Files.size(file));
                hashes.put(ReliefInventory.FILE, "sha256:" + Files2.sha256(file));
            }
        }
        assertThrows(IOException.class, () -> ReliefInventory.expand(dir, manifest));
    }

    @Test
    void lakeRingRoundTripsSignedCentimetres() throws IOException {
        Path fixture = CASES.resolve("lake-overview/features");
        var canonical = Mappers.JSON.readTree(fixture.resolve("lake-shapes.json"));
        var overview = LakeOverview.from(canonical);
        assertEquals(Mappers.JSON.readTree(fixture.resolve("lake-overview.json")), overview);
        String ring = overview.get(0).get("lookup").get(0).get(0).asString();
        var bytes = ByteBuffer.wrap(Base64.getDecoder().decode(ring));
        int[] position = {0, 0};
        for (var point : canonical.get(0).get("detail").get(0).get(0)) {
            for (int axis = 0; axis < 2; axis++) {
                int value = 0, shift = 0, octet;
                do {
                    octet = Byte.toUnsignedInt(bytes.get());
                    value |= (octet & 127) << shift;
                    shift += 7;
                } while (octet >= 128);
                position[axis] += (value >>> 1) ^ -(value & 1);
                assertEquals(point.get(axis).decimalValue().movePointRight(2).intValueExact(), position[axis]);
            }
        }
        assertFalse(bytes.hasRemaining());
    }
}
