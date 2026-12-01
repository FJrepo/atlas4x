package dev.atlas4x.core.grid;

import java.util.List;

/**
 * A hex cell in axial coordinates. {@code r} increases northward; see {@link Direction} for the deltas.
 *
 * @param q axial column
 * @param r axial row
 */
public record Hex(int q, int r) {

    /** String key {@code "q_r"}, e.g. {@code "520_610"} or {@code "-3_-7"}. */
    public String key() {
        return q + "_" + r;
    }

    /** Parses a {@link #key()} string back into a hex. */
    public static Hex parseKey(String key) {
        int sep = key.indexOf('_');
        if (sep <= 0 || sep == key.length() - 1 || key.indexOf('_', sep + 1) >= 0) {
            throw new IllegalArgumentException("not a hex key: " + key);
        }
        return new Hex(Integer.parseInt(key.substring(0, sep)), Integer.parseInt(key.substring(sep + 1)));
    }

    /** The adjacent hex in the given direction. */
    public Hex neighbour(Direction direction) {
        return new Hex(Math.addExact(q, direction.dq()), Math.addExact(r, direction.dr()));
    }

    /** The six neighbours in the fixed {@link Direction} order E, NE, NW, W, SW, SE. */
    public List<Hex> neighbours() {
        Direction[] dirs = Direction.values();
        Hex[] out = new Hex[dirs.length];
        for (int i = 0; i < dirs.length; i++) {
            out[i] = neighbour(dirs[i]);
        }
        return List.of(out);
    }

    /** Grid distance (number of steps) to another hex. */
    public long distance(Hex other) {
        long dq = (long) other.q - q;
        long dr = (long) other.r - r;
        return (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
    }

    @Override
    public String toString() {
        return key();
    }
}
