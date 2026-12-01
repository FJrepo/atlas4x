package dev.atlas4x.core.grid;

/**
 * The six neighbour directions of a pointy-top hex, in the normative fixed order E, NE, NW, W, SW, SE
 * (counter-clockwise starting east). {@code r} increases northward.
 */
public enum Direction {
    E(1, 0),
    NE(0, 1),
    NW(-1, 1),
    W(-1, 0),
    SW(0, -1),
    SE(1, -1);

    private static final Direction[] VALUES = values();

    private final int dq;
    private final int dr;

    Direction(int dq, int dr) {
        this.dq = dq;
        this.dr = dr;
    }

    /** Axial delta in q. */
    public int dq() {
        return dq;
    }

    /** Axial delta in r. */
    public int dr() {
        return dr;
    }

    /** The opposite direction ({@code E <-> W}, {@code NE <-> SW}, {@code NW <-> SE}). */
    public Direction opposite() {
        return VALUES[(ordinal() + 3) % 6];
    }

    /** True for the three canonical edge directions E, NE, NW. */
    public boolean isCanonical() {
        return ordinal() < 3;
    }

    /**
     * Index of the first endpoint (in clockwise vertex order) of the edge in this direction:
     * {@code (1 - i) mod 6}, where {@code i} is this direction's index.
     */
    int firstVertexIndex() {
        return Math.floorMod(1 - ordinal(), 6);
    }

    /** Index of the second endpoint of the edge in this direction: {@code (2 - i) mod 6}. */
    int secondVertexIndex() {
        return Math.floorMod(2 - ordinal(), 6);
    }
}
