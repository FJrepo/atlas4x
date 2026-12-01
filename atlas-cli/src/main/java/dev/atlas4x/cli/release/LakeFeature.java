package dev.atlas4x.cli.release;

import java.math.BigDecimal;
import java.util.Map;

/** Area of a named lake within a single tile. */
public record LakeFeature(int tile, String name, BigDecimal areaKm2) {
    public static final String FILE = "features/lakes.json";
    public static final String LEGACY_FILE = "tiles/lake-features.json";

    /** Use the legacy path when it is the only lake file listed. */
    public static String path(Map<String, String> files) {
        return !files.containsKey(FILE) && files.containsKey(LEGACY_FILE) ? LEGACY_FILE : FILE;
    }
}
