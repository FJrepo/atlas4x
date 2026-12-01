package dev.atlas4x.core.grid;

/**
 * Packs a {@link Hex} into a 64-bit id for internal Java use only (never written to JSON: JavaScript numbers cannot
 * hold it exactly).
 *
 * <p>Layout: bits 63–56 grid code (unsigned 8 bit; 1 = {@code eu3035-hex5k-v1}), bits 55–28 q (signed 28-bit two's
 * complement), bits 27–0 r (signed 28-bit two's complement). Valid q and r: {@value #MIN_COORD} .. {@value #MAX_COORD}.
 */
public final class TileIds {

    /** Grid code of {@link GridSpec#EU3035_HEX5K_V1}. */
    public static final int EU3035_HEX5K_V1_CODE = 1;

    public static final int COORD_BITS = 28;
    public static final int MIN_COORD = -(1 << (COORD_BITS - 1));
    public static final int MAX_COORD = (1 << (COORD_BITS - 1)) - 1;

    private static final long COORD_MASK = (1L << COORD_BITS) - 1;

    private TileIds() {
    }

    /** The 8-bit grid code registered for a grid spec. */
    public static int gridCode(GridSpec spec) {
        if (GridSpec.EU3035_HEX5K_V1.equals(spec)) {
            return EU3035_HEX5K_V1_CODE;
        }
        throw new IllegalArgumentException("no grid code registered for grid " + spec.id());
    }

    /** Packs a hex of {@link GridSpec#EU3035_HEX5K_V1}. */
    public static long pack(Hex hex) {
        return pack(EU3035_HEX5K_V1_CODE, hex);
    }

    /** Packs a hex with an explicit grid code (0..255). */
    public static long pack(int gridCode, Hex hex) {
        if (gridCode < 0 || gridCode > 0xFF) {
            throw new IllegalArgumentException("grid code out of range 0..255: " + gridCode);
        }
        checkCoord("q", hex.q());
        checkCoord("r", hex.r());
        return ((long) gridCode << 56) | ((hex.q() & COORD_MASK) << COORD_BITS) | (hex.r() & COORD_MASK);
    }

    /** True if both coordinates fit the 28-bit signed fields. */
    public static boolean fits(Hex hex) {
        return inRange(hex.q()) && inRange(hex.r());
    }

    /** Grid code (bits 63–56) of a packed id. */
    public static int gridCodeOf(long id) {
        return (int) (id >>> 56);
    }

    /** Unpacks an id of {@link GridSpec#EU3035_HEX5K_V1}; rejects ids of other grids. */
    public static Hex unpack(long id) {
        return unpack(EU3035_HEX5K_V1_CODE, id);
    }

    /** Unpacks an id, checking that it carries the expected grid code. */
    public static Hex unpack(int expectedGridCode, long id) {
        int code = gridCodeOf(id);
        if (code != expectedGridCode) {
            throw new IllegalArgumentException("tile id " + id + " has grid code " + code + ", expected " + expectedGridCode);
        }
        int q = signExtend((id >>> COORD_BITS) & COORD_MASK);
        int r = signExtend(id & COORD_MASK);
        return new Hex(q, r);
    }

    private static int signExtend(long field) {
        return (int) (field << (64 - COORD_BITS) >> (64 - COORD_BITS));
    }

    private static boolean inRange(int v) {
        return v >= MIN_COORD && v <= MAX_COORD;
    }

    private static void checkCoord(String name, int v) {
        if (!inRange(v)) {
            throw new IllegalArgumentException(name + " out of 28-bit range [" + MIN_COORD + ", " + MAX_COORD + "]: " + v);
        }
    }
}
