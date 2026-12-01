package dev.atlas4x.core.rules;

/**
 * Terrain classes of ruleset 0.1 (the original release-format lenses). The {@link #code()} is the category code in
 * {@code tiles/terrain.class.json}; the declaration order is the legend order.
 */
public enum TerrainClass {
    WATER("water", false),
    GLACIER("glacier", false),
    MOUNTAINS("mountains", false),
    HILLS("hills", true),
    VALLEY("valley", true),
    PLAINS("plains", true),
    GRASSLAND("grassland", true);

    private final String code;
    private final boolean passable;

    TerrainClass(String code, boolean passable) {
        this.code = code;
        this.passable = passable;
    }

    /** Category code (lower case), e.g. {@code "valley"}. */
    public String code() {
        return code;
    }

    /** True if units can enter a tile of this class without a corridor. */
    public boolean passable() {
        return passable;
    }

    /** The class with this code. */
    public static TerrainClass ofCode(String code) {
        for (TerrainClass c : values()) {
            if (c.code.equals(code)) {
                return c;
            }
        }
        throw new IllegalArgumentException("unknown terrain class: " + code);
    }
}
