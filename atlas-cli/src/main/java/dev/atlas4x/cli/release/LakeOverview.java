package dev.atlas4x.cli.release;

import java.io.ByteArrayOutputStream;
import java.util.Base64;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/** Lossless centimetre deltas for the hit-test rings, independent of the drawing LOD. */
public final class LakeOverview {
    public static final String FILE = "features/lake-overview.json";

    private LakeOverview() { }

    public static JsonNode from(JsonNode canonical) {
        var overview = canonical.deepCopy();
        for (JsonNode lake : overview) {
            var row = (ObjectNode) lake;
            var polygons = row.putArray("lookup");
            for (var polygon : row.remove("detail")) {
                var rings = polygons.addArray();
                for (var ring : polygon) {
                    var bytes = new ByteArrayOutputStream();
                    int x = 0, y = 0;
                    for (var point : ring) {
                        int nextX = point.get(0).decimalValue().movePointRight(2).intValueExact();
                        int nextY = point.get(1).decimalValue().movePointRight(2).intValueExact();
                        delta(bytes, Math.subtractExact(nextX, x));
                        delta(bytes, Math.subtractExact(nextY, y));
                        x = nextX;
                        y = nextY;
                    }
                    rings.add(Base64.getEncoder().encodeToString(bytes.toByteArray()));
                }
            }
        }
        return overview;
    }

    private static void delta(ByteArrayOutputStream bytes, int delta) {
        int value = (delta << 1) ^ (delta >> 31);
        while ((value & ~127) != 0) {
            bytes.write(128 | (value & 127));
            value >>>= 7;
        }
        bytes.write(value);
    }
}
