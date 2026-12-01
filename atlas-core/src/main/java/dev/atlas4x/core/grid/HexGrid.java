package dev.atlas4x.core.grid;

import java.util.ArrayList;
import java.util.List;
import java.util.Objects;

/**
 * Geometry of a pointy-top hex grid for one {@link GridSpec}. Normative reference: docs/grid.md.
 *
 * <p>Every floating-point formula below is written in the exact operation order that the TypeScript and SQL ports
 * must use (IEEE-754 double, no trigonometry, {@code sqrt} only), so all ports produce bit-identical coordinates.
 */
public final class HexGrid {

    /** Two centre distances that differ by at most this many metres are an exact tie (see {@link #hexAt}). */
    public static final double TIE_TOLERANCE_METERS = 1e-6;

    /** Largest |q| or |r| accepted by {@link #hexAt}; keeps every candidate and neighbour inside int range. */
    private static final double MAX_AXIAL = 1 << 30;

    private final GridSpec spec;
    private final double w;
    private final double halfW;
    private final double edge;
    private final double halfEdge;
    private final double rowSpacing;

    public HexGrid(GridSpec spec) {
        this.spec = Objects.requireNonNull(spec, "spec");
        this.w = spec.widthMeters();
        this.halfW = w / 2.0;
        this.edge = spec.edgeLength();
        this.halfEdge = edge / 2.0;
        this.rowSpacing = spec.rowSpacing();
    }

    /** The grid for {@link GridSpec#EU3035_HEX5K_V1}. */
    public static HexGrid eu3035() {
        return new HexGrid(GridSpec.EU3035_HEX5K_V1);
    }

    public GridSpec spec() {
        return spec;
    }

    /** Centre of a hex: {@code x = originX + w*(q + r/2)}, {@code y = originY + rowSpacing*r}. */
    public Point center(Hex hex) {
        double x = spec.originX() + w * (hex.q() + hex.r() / 2.0);
        double y = spec.originY() + rowSpacing * hex.r();
        return new Point(x, y);
    }

    /**
     * The hex containing a point. Fractional axial coordinates {@code r' = (y-originY)/rowSpacing},
     * {@code q' = (x-originX)/w - r'/2} are cube-rounded; the result is then the hex whose centre is nearest among
     * the rounded hex and its six neighbours. Exact ties (centre distances within {@link #TIE_TOLERANCE_METERS} of the
     * minimum) go to the larger {@code q}, then the larger {@code r}.
     */
    public Hex hexAt(double x, double y) {
        if (!Double.isFinite(x) || !Double.isFinite(y)) {
            throw new IllegalArgumentException("point must be finite: " + x + ", " + y);
        }
        double rf = (y - spec.originY()) / rowSpacing;
        double qf = (x - spec.originX()) / w - rf / 2.0;
        if (Math.abs(rf) > MAX_AXIAL || Math.abs(qf) > MAX_AXIAL) {
            throw new IllegalArgumentException("point outside the supported grid range: " + x + ", " + y);
        }
        Hex rounded = cubeRound(qf, rf);

        Hex[] cands = new Hex[7];
        double[] dists = new double[7];
        cands[0] = rounded;
        dists[0] = distanceToCenter(rounded, x, y);
        double bestDist = dists[0];
        int i = 1;
        for (Direction d : Direction.values()) {
            cands[i] = rounded.neighbour(d);
            dists[i] = distanceToCenter(cands[i], x, y);
            bestDist = Math.min(bestDist, dists[i]);
            i++;
        }
        Hex best = null;
        for (int k = 0; k < cands.length; k++) {
            if (dists[k] - bestDist <= TIE_TOLERANCE_METERS) {
                Hex c = cands[k];
                if (best == null || c.q() > best.q() || (c.q() == best.q() && c.r() > best.r())) {
                    best = c;
                }
            }
        }
        return best;
    }

    /** {@link #hexAt(double, double)} for a point. */
    public Hex hexAt(Point p) {
        return hexAt(p.x(), p.y());
    }

    private double distanceToCenter(Hex h, double x, double y) {
        Point c = center(h);
        double dx = x - c.x();
        double dy = y - c.y();
        return Math.sqrt(dx * dx + dy * dy);
    }

    /** Standard cube rounding of fractional axial coordinates; half-way cases are resolved later by distance. */
    static Hex cubeRound(double qf, double rf) {
        double sf = -qf - rf;
        double q = Math.rint(qf);
        double r = Math.rint(rf);
        double s = Math.rint(sf);
        double dq = Math.abs(q - qf);
        double dr = Math.abs(r - rf);
        double ds = Math.abs(s - sf);
        if (dq > dr && dq > ds) {
            q = -r - s;
        } else if (dr > ds) {
            r = -q - s;
        }
        return new Hex((int) q, (int) r);
    }

    /**
     * The six vertices in fixed clockwise order starting north: N, NE, SE, S, SW, NW (angles 90°, 30°, −30°, −90°,
     * −150°, 150° from +x). Computed without trigonometry as centre + offset with offsets
     * {@code (0,R), (w/2,R/2), (w/2,-R/2), (0,-R), (-w/2,-R/2), (-w/2,R/2)}.
     */
    public List<Point> vertices(Hex hex) {
        Point c = center(hex);
        double cx = c.x();
        double cy = c.y();
        return List.of(
                new Point(cx, cy + edge),
                new Point(cx + halfW, cy + halfEdge),
                new Point(cx + halfW, cy - halfEdge),
                new Point(cx, cy - edge),
                new Point(cx - halfW, cy - halfEdge),
                new Point(cx - halfW, cy + halfEdge));
    }

    /**
     * The two endpoints of an edge. The edge is canonicalised first, then the endpoints are returned in the canonical
     * tile's clockwise vertex order: E → (v1, v2), NE → (v0, v1), NW → (v5, v0). Both representations of a shared edge
     * therefore yield identical results.
     */
    public List<Point> edgeEndpoints(Edge edge) {
        Edge c = edge.canonical();
        List<Point> v = vertices(c.tile());
        return List.of(v.get(c.dir().firstVertexIndex()), v.get(c.dir().secondVertexIndex()));
    }

    /**
     * Every hex whose closed cell polygon intersects the closed bbox (touching counts, as in {@code ST_Intersects}),
     * ordered by r ascending, then q ascending.
     */
    public List<Hex> hexesIntersecting(double minX, double minY, double maxX, double maxY) {
        if (!Double.isFinite(minX) || !Double.isFinite(minY) || !Double.isFinite(maxX) || !Double.isFinite(maxY)) {
            throw new IllegalArgumentException("bbox must be finite");
        }
        if (minX > maxX || minY > maxY) {
            throw new IllegalArgumentException("bbox min must be <= max: " + minX + "," + minY + "," + maxX + "," + maxY);
        }
        double ox = spec.originX();
        double oy = spec.originY();
        double rLoF = Math.floor((minY - oy) / rowSpacing) - 1;
        double rHiF = Math.ceil((maxY - oy) / rowSpacing) + 1;
        if (Math.abs(rLoF) > MAX_AXIAL || Math.abs(rHiF) > MAX_AXIAL) {
            throw new IllegalArgumentException("bbox outside the supported grid range");
        }
        int rLo = (int) rLoF;
        int rHi = (int) rHiF;
        List<Hex> out = new ArrayList<>();
        for (int r = rLo; r <= rHi; r++) {
            double qLoF = Math.floor((minX - ox) / w - r / 2.0) - 1;
            double qHiF = Math.ceil((maxX - ox) / w - r / 2.0) + 1;
            if (Math.abs(qLoF) > MAX_AXIAL || Math.abs(qHiF) > MAX_AXIAL) {
                throw new IllegalArgumentException("bbox outside the supported grid range");
            }
            for (int q = (int) qLoF; q <= (int) qHiF; q++) {
                Hex h = new Hex(q, r);
                if (intersects(h, minX, minY, maxX, maxY)) {
                    out.add(h);
                }
            }
        }
        return out;
    }

    /** Closed intersection using the projected vertices, so a shared vertex counts even at large coordinates. */
    public boolean intersects(Hex hex, double minX, double minY, double maxX, double maxY) {
        Point c = center(hex);
        double left = c.x() - halfW;
        double right = c.x() + halfW;
        if (minX > right || maxX < left) {
            return false;
        }

        // The vertical slice nearest the centre contains every other slice in the box's x interval.
        double position = minX > c.x() ? (minX - c.x()) / (right - c.x())
                : maxX < c.x() ? (c.x() - maxX) / (c.x() - left) : 0;
        double north = c.y() + edge;
        double south = c.y() - edge;
        double topShoulder = c.y() + halfEdge;
        double bottomShoulder = c.y() - halfEdge;
        double top = north + (topShoulder - north) * position;
        double bottom = south + (bottomShoulder - south) * position;
        return minY <= top && maxY >= bottom;
    }
}
