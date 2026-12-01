package dev.atlas4x.cli.render;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Prepares dashed line layers for drawing, in pixel space, so that every railway keeps its dash pattern.
 *
 * <p>Why: OSM maps double-track lines as two parallel ways a few metres apart, and splits lines into many short
 * ways. Stroked one by one, the two dashed tracks of a double-track line interleave their dash phases and read as
 * one solid line (Salzburg–Tiroler-Bahn, Westbahn, Wien–Marchegg, Sargans–Chur), and a way shorter than one dash is
 * drawn as a solid stub. This class
 *
 * <ol>
 *   <li><b>drops parallel duplicates:</b> features are taken in class order (most important first), then longest
 *       first; a part of a later feature that runs within {@code tolerance} px of, and roughly parallel to (within
 *       30°), an already kept part is dropped. Crossing lines are kept;</li>
 *   <li><b>joins chains:</b> kept parts of the same class whose ends meet at a node with exactly two ends are
 *       joined, so the dash pattern continues along the line instead of restarting at every OSM way.</li>
 * </ol>
 *
 * <p>Deterministic for a given input order and scale.
 */
final class LineChains {

    /** A polyline in pixels with its line class. */
    record Poly(int lineClass, double[] xy) {

        double length() {
            double l = 0;
            for (int i = 2; i < xy.length; i += 2) {
                l += Math.hypot(xy[i] - xy[i - 2], xy[i + 1] - xy[i - 1]);
            }
            return l;
        }
    }

    private static final double SIN_PARALLEL = Math.sin(Math.toRadians(30));

    private LineChains() {
    }

    /**
     * Drops parallel duplicates and joins chains.
     *
     * @param tolerance distance in px under which a parallel part counts as a duplicate
     * @param step      sampling step in px along the lines
     */
    static List<Poly> prepare(List<Poly> input, double tolerance, double step) {
        return join(dedupe(input, tolerance, step));
    }

    static List<Poly> dedupe(List<Poly> input, double tolerance, double step) {
        Integer[] order = new Integer[input.size()];
        double[] length = new double[input.size()];
        for (int i = 0; i < order.length; i++) {
            order[i] = i;
            length[i] = input.get(i).length();
        }
        java.util.Arrays.sort(order, Comparator.<Integer>comparingInt(i -> input.get(i).lineClass())
                .thenComparing(i -> -length[i]).thenComparingInt(i -> i));
        SegmentIndex index = new SegmentIndex(Math.max(4, 2 * tolerance));
        List<Poly> out = new ArrayList<>();
        for (int k : order) {
            Poly p = input.get(k);
            List<double[]> samples = sample(p.xy(), step);
            if (samples.size() < 2) {
                continue;
            }
            int n = samples.size();
            boolean[] covered = new boolean[n];
            for (int i = 0; i < n; i++) {
                double[] s = samples.get(i);
                covered[i] = index.coveredBy(s[0], s[1], s[2], s[3], tolerance);
            }
            // runs of uncovered samples; a single covered sample between uncovered ones is noise
            for (int i = 1; i < n - 1; i++) {
                if (covered[i] && !covered[i - 1] && !covered[i + 1]) {
                    covered[i] = false;
                }
            }
            List<double[]> kept = new ArrayList<>();
            int i = 0;
            while (i < n) {
                if (covered[i]) {
                    i++;
                    continue;
                }
                int j = i;
                while (j + 1 < n && !covered[j + 1]) {
                    j++;
                }
                // extend by one sample into covered neighbours, so the kept part meets the line it continues
                int a = Math.max(0, i - 1);
                int b = Math.min(n - 1, j + 1);
                if (b > a) {
                    double[] xy = new double[2 * (b - a + 1)];
                    for (int t = a; t <= b; t++) {
                        xy[2 * (t - a)] = samples.get(t)[0];
                        xy[2 * (t - a) + 1] = samples.get(t)[1];
                    }
                    Poly part = new Poly(p.lineClass(), xy);
                    boolean whole = a == 0 && b == n - 1;
                    if (whole || part.length() >= 2 * step) {
                        kept.add(xy);
                        out.add(part);
                    }
                }
                i = j + 1;
            }
            for (double[] xy : kept) {
                index.add(xy);
            }
        }
        return out;
    }

    /**
     * Samples a polyline every {@code step} px or less; each sample is {@code {x, y, dx, dy}} with the direction of
     * its segment. Original vertices are kept, so the first and last sample are the line's ends.
     */
    static List<double[]> sample(double[] xy, double step) {
        List<double[]> out = new ArrayList<>();
        for (int i = 0; i + 3 < xy.length; i += 2) {
            double x0 = xy[i];
            double y0 = xy[i + 1];
            double dx = xy[i + 2] - x0;
            double dy = xy[i + 3] - y0;
            double len = Math.hypot(dx, dy);
            if (len == 0) {
                continue;
            }
            int parts = Math.max(1, (int) Math.ceil(len / step));
            for (int k = 0; k < parts; k++) {
                double f = (double) k / parts;
                out.add(new double[] {x0 + dx * f, y0 + dy * f, dx / len, dy / len});
            }
        }
        if (!out.isEmpty()) {
            double[] last = out.getLast();
            out.add(new double[] {xy[xy.length - 2], xy[xy.length - 1], last[2], last[3]});
        }
        return out;
    }

    /** Joins polylines of the same class at nodes where exactly two ends meet. */
    static List<Poly> join(List<Poly> parts) {
        Map<Long, List<int[]>> ends = new HashMap<>(); // key -> [part, 0 = start / 1 = end]
        for (int i = 0; i < parts.size(); i++) {
            double[] xy = parts.get(i).xy();
            ends.computeIfAbsent(key(parts.get(i).lineClass(), xy[0], xy[1]), k -> new ArrayList<>())
                    .add(new int[] {i, 0});
            ends.computeIfAbsent(key(parts.get(i).lineClass(), xy[xy.length - 2], xy[xy.length - 1]),
                    k -> new ArrayList<>()).add(new int[] {i, 1});
        }
        boolean[] used = new boolean[parts.size()];
        List<Poly> out = new ArrayList<>();
        for (int i = 0; i < parts.size(); i++) {
            if (used[i]) {
                continue;
            }
            used[i] = true;
            int cls = parts.get(i).lineClass();
            List<double[]> chain = new ArrayList<>();
            chain.add(parts.get(i).xy());
            // forward from the end, then backward from the start
            extend(parts, ends, used, cls, chain, true);
            extend(parts, ends, used, cls, chain, false);
            int total = 0;
            for (double[] c : chain) {
                total += c.length;
            }
            double[] xy = new double[total - 2 * (chain.size() - 1)];
            int pos = 0;
            for (int c = 0; c < chain.size(); c++) {
                double[] seg = chain.get(c);
                int from = c == 0 ? 0 : 2;
                System.arraycopy(seg, from, xy, pos, seg.length - from);
                pos += seg.length - from;
            }
            out.add(new Poly(cls, xy));
        }
        return out;
    }

    private static void extend(List<Poly> parts, Map<Long, List<int[]>> ends, boolean[] used, int cls,
            List<double[]> chain, boolean forward) {
        while (true) {
            double[] tip = forward ? chain.getLast() : chain.getFirst();
            double x = forward ? tip[tip.length - 2] : tip[0];
            double y = forward ? tip[tip.length - 1] : tip[1];
            List<int[]> at = ends.get(key(cls, x, y));
            if (at == null || at.size() != 2) {
                return;
            }
            int[] next = null;
            for (int[] e : at) {
                if (!used[e[0]]) {
                    next = e;
                }
            }
            if (next == null) {
                return;
            }
            used[next[0]] = true;
            double[] xy = parts.get(next[0]).xy();
            // forward: the next part must start here; backward: it must end here
            boolean reverse = forward ? next[1] == 1 : next[1] == 0;
            double[] oriented = reverse ? reversed(xy) : xy;
            if (forward) {
                chain.add(oriented);
            } else {
                chain.addFirst(oriented);
            }
        }
    }

    private static double[] reversed(double[] xy) {
        double[] out = new double[xy.length];
        for (int i = 0; i < xy.length; i += 2) {
            out[xy.length - 2 - i] = xy[i];
            out[xy.length - 1 - i] = xy[i + 1];
        }
        return out;
    }

    /** Node key: class and position rounded to 0.25 px. */
    private static long key(int cls, double x, double y) {
        long qx = Math.round(x * 4);
        long qy = Math.round(y * 4);
        return (qx * 0x9E3779B1L) ^ (qy * 0x85EBCA77L) ^ ((long) cls << 58);
    }

    /** Uniform grid of kept segments for duplicate tests. */
    private static final class SegmentIndex {
        private final double cell;
        private final Map<Long, List<double[]>> cells = new HashMap<>();

        SegmentIndex(double cell) {
            this.cell = cell;
        }

        private long cellKey(long cx, long cy) {
            return (cx << 32) ^ (cy & 0xffffffffL);
        }

        void add(double[] xy) {
            for (int i = 0; i + 3 < xy.length; i += 2) {
                double[] seg = {xy[i], xy[i + 1], xy[i + 2], xy[i + 3]};
                long x0 = (long) Math.floor(Math.min(seg[0], seg[2]) / cell);
                long x1 = (long) Math.floor(Math.max(seg[0], seg[2]) / cell);
                long y0 = (long) Math.floor(Math.min(seg[1], seg[3]) / cell);
                long y1 = (long) Math.floor(Math.max(seg[1], seg[3]) / cell);
                for (long cx = x0; cx <= x1; cx++) {
                    for (long cy = y0; cy <= y1; cy++) {
                        cells.computeIfAbsent(cellKey(cx, cy), k -> new ArrayList<>()).add(seg);
                    }
                }
            }
        }

        /** Whether a kept segment roughly parallel to direction (dx, dy) lies within {@code tol} of (x, y). */
        boolean coveredBy(double x, double y, double dx, double dy, double tol) {
            long cx = (long) Math.floor(x / cell);
            long cy = (long) Math.floor(y / cell);
            for (long i = cx - 1; i <= cx + 1; i++) {
                for (long j = cy - 1; j <= cy + 1; j++) {
                    List<double[]> segs = cells.get(cellKey(i, j));
                    if (segs == null) {
                        continue;
                    }
                    for (double[] s : segs) {
                        double sx = s[2] - s[0];
                        double sy = s[3] - s[1];
                        double len = Math.hypot(sx, sy);
                        if (len == 0) {
                            continue;
                        }
                        double cross = Math.abs(sx * dy - sy * dx) / len;
                        if (cross > SIN_PARALLEL) {
                            continue;
                        }
                        double t = ((x - s[0]) * sx + (y - s[1]) * sy) / (len * len);
                        t = Math.max(0, Math.min(1, t));
                        double ex = s[0] + t * sx - x;
                        double ey = s[1] + t * sy - y;
                        if (ex * ex + ey * ey <= tol * tol) {
                            return true;
                        }
                    }
                }
            }
            return false;
        }
    }
}
