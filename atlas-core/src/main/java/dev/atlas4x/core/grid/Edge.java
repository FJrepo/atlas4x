package dev.atlas4x.core.grid;

import java.util.Objects;

/**
 * The edge of {@code tile} facing {@code dir}. Every shared edge has two representations; {@link #canonical()} maps
 * both to the one with {@code dir ∈ {E, NE, NW}}.
 *
 * @param tile the hex the edge belongs to
 * @param dir  the direction the edge faces, seen from {@code tile}
 */
public record Edge(Hex tile, Direction dir) {

    public Edge {
        Objects.requireNonNull(tile, "tile");
        Objects.requireNonNull(dir, "dir");
    }

    /**
     * The canonical representation: E, NE, NW stay; W of (q,r) = E of (q−1,r); SW of (q,r) = NE of (q,r−1);
     * SE of (q,r) = NW of (q+1,r−1).
     */
    public Edge canonical() {
        return dir.isCanonical() ? this : new Edge(tile.neighbour(dir), dir.opposite());
    }

    /** True if this edge is already in canonical form. */
    public boolean isCanonical() {
        return dir.isCanonical();
    }

    /** The hex on the other side of this edge. */
    public Hex otherTile() {
        return tile.neighbour(dir);
    }
}
