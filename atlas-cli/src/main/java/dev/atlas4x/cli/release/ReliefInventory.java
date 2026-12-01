package dev.atlas4x.cli.release;

import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.common.SafeNames;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Set;
import java.util.regex.Pattern;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/** Authenticate and flatten the optional tile-only inventory before ordinary verification. */
public final class ReliefInventory {
    public static final String FILE = "relief-tiles.json";
    private static final Pattern TILE = Pattern.compile("relief/(?:(?:normal|ao)/)?[0-9]+/-?[0-9]+_-?[0-9]+\\.webp");

    private ReliefInventory() {
    }

    public static boolean tile(String path) {
        return TILE.matcher(path).matches();
    }

    public static JsonNode expand(Path dir, JsonNode manifest) throws IOException {
        JsonNode rootFiles = manifest.path("files");
        if (!rootFiles.has(FILE)) {
            return manifest;
        }
        Path path = SafeNames.within(dir, FILE);
        JsonNode sizes = manifest.path("sizes");
        JsonNode bytes = sizes.path(FILE);
        JsonNode relief = manifest.path("extensions").path("relief");
        if (!"relief-rect-v1".equals(relief.path("scheme").asString(""))
                || !rootFiles.has(relief.path("index").asString("")) || !bytes.isIntegralNumber()
                || !bytes.canConvertToInt() || bytes.intValue() <= 0 || bytes.intValue() > 2 * 1024 * 1024
                || bytes.intValue() != Files.size(path)
                || !("sha256:" + Files2.sha256(path)).equals(rootFiles.path(FILE).asString(""))) {
            throw new IOException("invalid " + FILE + " inventory reference, size or digest");
        }
        JsonNode shard = Mappers.JSON.readTree(path);
        JsonNode hashes = shard.path("files"), lengths = shard.path("sizes");
        if (!hashes.isObject() || hashes.isEmpty() || !lengths.isObject()
                || !Set.copyOf(hashes.propertyNames()).equals(Set.copyOf(lengths.propertyNames()))
                || rootFiles.propertyNames().stream().anyMatch(ReliefInventory::tile)) {
            throw new IOException("invalid or duplicate tile inventory in " + FILE);
        }
        var expanded = manifest.deepCopy();
        for (String key : hashes.propertyNames()) {
            var hash = hashes.path(key);
            var length = lengths.path(key);
            if (!tile(key) || !hash.isString() || !hash.asString().matches("sha256:[0-9a-f]{64}")
                    || !length.isIntegralNumber() || !length.canConvertToInt() || length.intValue() <= 0
                    || sizes.has(key)) {
                throw new IOException("invalid relief tile entry " + key);
            }
            ((ObjectNode) expanded.get("files")).set(key, hash);
            ((ObjectNode) expanded.get("sizes")).set(key, length);
        }
        return expanded;
    }
}
