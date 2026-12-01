package dev.atlas4x.cli.reconcile;

import dev.atlas4x.core.grid.Hex;
import dev.atlas4x.core.grid.HexGrid;
import java.util.List;

/** Fast hex → tile index lookup over the release tiles (a dense table over the q/r range). */
public final class TileIndex {

    private final HexGrid grid;
    private final List<Hex> hexes;
    private final int qMin;
    private final int rMin;
    private final int qSpan;
    private final int rSpan;
    private final int[] lut;

    TileIndex(HexGrid grid, List<Hex> hexes) {
        this.grid = grid;
        this.hexes = List.copyOf(hexes);
        int q0 = Integer.MAX_VALUE;
        int q1 = Integer.MIN_VALUE;
        int r0 = Integer.MAX_VALUE;
        int r1 = Integer.MIN_VALUE;
        for (Hex h : hexes) {
            q0 = Math.min(q0, h.q());
            q1 = Math.max(q1, h.q());
            r0 = Math.min(r0, h.r());
            r1 = Math.max(r1, h.r());
        }
        qMin = q0;
        rMin = r0;
        qSpan = hexes.isEmpty() ? 0 : q1 - q0 + 1;
        rSpan = hexes.isEmpty() ? 0 : r1 - r0 + 1;
        lut = new int[qSpan * rSpan];
        java.util.Arrays.fill(lut, -1);
        for (int i = 0; i < hexes.size(); i++) {
            Hex h = hexes.get(i);
            lut[(h.r() - rMin) * qSpan + (h.q() - qMin)] = i;
        }
    }

    public int size() {
        return hexes.size();
    }

    public Hex hex(int idx) {
        return hexes.get(idx);
    }

    /** Index of a hex, or -1 if it is not a release tile. */
    public int indexOf(Hex h) {
        int dq = h.q() - qMin;
        int dr = h.r() - rMin;
        if (dq < 0 || dr < 0 || dq >= qSpan || dr >= rSpan) {
            return -1;
        }
        return lut[dr * qSpan + dq];
    }

    /** Index of the tile containing a point (grid point → hex semantics), or -1. */
    public int indexAt(double x, double y) {
        return indexOf(grid.hexAt(x, y));
    }
}
