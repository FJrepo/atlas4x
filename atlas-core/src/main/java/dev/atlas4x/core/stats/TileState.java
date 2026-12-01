package dev.atlas4x.core.stats;

/**
 * Tile-level data-state rules shared by {@code atlas reconcile} (which applies them) and {@code atlas verify} (which
 * checks every tile against them).
 */
public final class TileState {

    private TileState() {
    }

    /**
     * Majority unassigned water (see "Mostly-lake tiles" in the release format): the tile's
     * {@code undetermined} share (water without an agreed border, Lake Constance's Obersee) is greater than the sum of
     * all known countries' shares. Such a tile publishes its per-country metrics ({@code pop.total},
     * {@code pop.density}, {@code gdp.total}) as {@code null} with status {@code outside}; the contributions of its
     * units stay in {@code tiles/fragments.json}.
     */
    public static boolean majorityUnassignedWater(double undeterminedShare, double knownShare) {
        return undeterminedShare > 0 && undeterminedShare > knownShare;
    }

    /**
     * Status of a per-country metric on a tile with no known country or with majority unassigned water, else null:
     * {@code outside} wins over every other status (no country reports the tile).
     */
    public static String outsideStatus(double undeterminedShare, double knownShare) {
        return knownShare <= 0 || majorityUnassignedWater(undeterminedShare, knownShare) ? "outside" : null;
    }
}
