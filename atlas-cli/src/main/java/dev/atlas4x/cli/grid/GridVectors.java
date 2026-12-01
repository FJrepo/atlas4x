package dev.atlas4x.cli.grid;

import dev.atlas4x.core.grid.Direction;
import dev.atlas4x.core.grid.Edge;
import dev.atlas4x.core.grid.GridSpec;
import dev.atlas4x.core.grid.Hex;
import dev.atlas4x.core.grid.HexGrid;
import dev.atlas4x.core.grid.Point;
import dev.atlas4x.core.grid.TileIds;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Random;
import java.util.Set;
import java.util.StringJoiner;

/**
 * Builds the deterministic grid test vectors (schema documented in docs/grid.md). The output depends only on the code:
 * it uses {@link java.util.Random} with a fixed seed (its LCG is specified by the JDK) and fixed number formatting.
 */
public final class GridVectors {

    public static final String SCHEMA = "atlas4x-grid-vectors/1";
    public static final long SEED = 20261126L;

    private static final int RANDOM_EUROPE_POINTS = 1600;
    private static final int RANDOM_FIXTURE_POINTS = 100;
    private static final int RANDOM_NEGATIVE_POINTS = 100;
    private static final int RANDOM_EUROPE_HEXES = 140;
    private static final int RANDOM_NEGATIVE_HEXES = 30;
    private static final double NEAR_OFFSET_METERS = 1e-3;
    private static final double[] FIXTURE_BBOX = {4271000, 2631000, 4352000, 2724000};
    private static final String[] VERTEX_NAMES = {"N", "NE", "SE", "S", "SW", "NW"};

    private final HexGrid grid;
    private final GridSpec spec;

    public GridVectors(HexGrid grid) {
        this.grid = grid;
        this.spec = grid.spec();
    }

    /** One test point with its expected hex. */
    record PointCase(String kind, double x, double y, Hex expected) {
    }

    /** Renders the complete vectors document (UTF-8 text, LF line endings, trailing newline). */
    public String render() {
        Random rnd = new Random(SEED);
        List<PointCase> points = points(rnd);
        List<Hex> hexes = hexes(rnd);

        StringBuilder b = new StringBuilder(1 << 20);
        b.append("{\n");
        b.append("\"schema\": ").append(Json.str(SCHEMA)).append(",\n");
        b.append("\"generator\": {\"command\": \"atlas grid vectors\", \"seed\": ").append(SEED)
                .append(", \"numberFormat\": \"Java Double.toString (shortest round-trip decimal; -0.0 written as 0.0)\"},\n");
        b.append("\"grid\": {")
                .append("\"id\": ").append(Json.str(spec.id()))
                .append(", \"crs\": ").append(Json.str(GridSpec.EU3035_CRS))
                .append(", \"orientation\": \"pointy\"")
                .append(", \"widthMeters\": ").append(Json.num(spec.widthMeters()))
                .append(", \"edgeLength\": ").append(Json.num(spec.edgeLength()))
                .append(", \"rowSpacing\": ").append(Json.num(spec.rowSpacing()))
                .append(", \"cellArea\": ").append(Json.num(spec.cellArea()))
                .append(", \"originX\": ").append(Json.num(spec.originX()))
                .append(", \"originY\": ").append(Json.num(spec.originY()))
                .append(", \"tieToleranceMeters\": ").append(Json.num(HexGrid.TIE_TOLERANCE_METERS))
                .append(", \"directions\": ").append(directionsJson())
                .append(", \"vertexOrder\": ").append(stringArray(VERTEX_NAMES))
                .append(", \"tileIdGridCode\": ").append(TileIds.gridCode(spec))
                .append("},\n");

        b.append("\"points\": [\n");
        for (int i = 0; i < points.size(); i++) {
            PointCase p = points.get(i);
            b.append("{\"kind\": ").append(Json.str(p.kind()))
                    .append(", \"x\": ").append(Json.num(p.x()))
                    .append(", \"y\": ").append(Json.num(p.y()))
                    .append(", \"q\": ").append(p.expected().q())
                    .append(", \"r\": ").append(p.expected().r())
                    .append('}').append(i + 1 < points.size() ? ",\n" : "\n");
        }
        b.append("],\n");

        b.append("\"hexes\": [\n");
        for (int i = 0; i < hexes.size(); i++) {
            b.append(hexJson(hexes.get(i))).append(i + 1 < hexes.size() ? ",\n" : "\n");
        }
        b.append("]\n");
        b.append("}\n");
        return b.toString();
    }

    private String hexJson(Hex h) {
        StringBuilder b = new StringBuilder(1600);
        b.append("{\"q\": ").append(h.q()).append(", \"r\": ").append(h.r())
                .append(", \"key\": ").append(Json.str(h.key()))
                .append(", \"id\": ").append(Json.str(Long.toString(TileIds.pack(h))))
                .append(", \"center\": ").append(point(grid.center(h)));
        StringJoiner verts = new StringJoiner(", ", "[", "]");
        for (Point v : grid.vertices(h)) {
            verts.add(point(v));
        }
        b.append(", \"vertices\": ").append(verts);
        StringJoiner neigh = new StringJoiner(", ", "[", "]");
        for (Hex n : h.neighbours()) {
            neigh.add("[" + n.q() + ", " + n.r() + "]");
        }
        b.append(", \"neighbours\": ").append(neigh);
        StringJoiner edges = new StringJoiner(", ", "[", "]");
        for (Direction d : Direction.values()) {
            Edge c = new Edge(h, d).canonical();
            List<Point> ends = grid.edgeEndpoints(c);
            edges.add("{\"dir\": " + Json.str(d.name())
                    + ", \"tile\": [" + c.tile().q() + ", " + c.tile().r() + "]"
                    + ", \"canonicalDir\": " + Json.str(c.dir().name())
                    + ", \"endpoints\": [" + point(ends.get(0)) + ", " + point(ends.get(1)) + "]}");
        }
        b.append(", \"edges\": ").append(edges).append('}');
        return b.toString();
    }

    private List<PointCase> points(Random rnd) {
        List<PointCase> out = new ArrayList<>();
        for (int i = 0; i < RANDOM_EUROPE_POINTS; i++) {
            add(out, "random", 2.5e6 + rnd.nextDouble() * 5.0e6, 1.3e6 + rnd.nextDouble() * 4.2e6);
        }
        for (int i = 0; i < RANDOM_FIXTURE_POINTS; i++) {
            add(out, "fixture",
                    FIXTURE_BBOX[0] + rnd.nextDouble() * (FIXTURE_BBOX[2] - FIXTURE_BBOX[0]),
                    FIXTURE_BBOX[1] + rnd.nextDouble() * (FIXTURE_BBOX[3] - FIXTURE_BBOX[1]));
        }
        for (int i = 0; i < RANDOM_NEGATIVE_POINTS; i++) {
            add(out, "negative", -3.0e5 + rnd.nextDouble() * 4.0e5, -3.0e5 + rnd.nextDouble() * 4.0e5);
        }
        // exact ties on edges and vertices, and near-ties 1 mm off them, around a few non-adjacent hexes
        List<Hex> tieHexes = List.of(new Hex(0, 0), new Hex(549, 616), new Hex(857, 616), new Hex(-13, -29),
                new Hex(1200, 300), new Hex(-400, 950), new Hex(3, -5), new Hex(700, 1100), new Hex(-1, -1),
                new Hex(1500, -2));
        double s = Math.sqrt(3.0) / 2.0;
        // unit normals of the E, NE, NW edges (pointing from the tile into the neighbour)
        double[][] normals = {{1.0, 0.0}, {0.5, s}, {-0.5, s}};
        for (Hex h : tieHexes) {
            List<Point> v = grid.vertices(h);
            for (Direction d : Direction.values()) {
                List<Point> ends = grid.edgeEndpoints(new Edge(h, d));
                for (double t : new double[] {0.25, 0.5}) {
                    Point p = lerp(ends.get(0), ends.get(1), t);
                    add(out, "edge", p.x(), p.y());
                }
            }
            for (int k = 0; k < 6; k++) {
                add(out, "vertex", v.get(k).x(), v.get(k).y());
            }
            for (int i = 0; i < 3; i++) {
                List<Point> ends = grid.edgeEndpoints(new Edge(h, Direction.values()[i]));
                Point m = lerp(ends.get(0), ends.get(1), 0.5);
                add(out, "near-edge", m.x() + NEAR_OFFSET_METERS * normals[i][0], m.y() + NEAR_OFFSET_METERS * normals[i][1]);
                add(out, "near-edge", m.x() - NEAR_OFFSET_METERS * normals[i][0], m.y() - NEAR_OFFSET_METERS * normals[i][1]);
            }
            Point c = grid.center(h);
            for (int k = 0; k < 6; k++) {
                // 1 mm from the vertex towards the centre: strictly inside h
                Point p = lerp(v.get(k), c, NEAR_OFFSET_METERS / spec.edgeLength());
                add(out, "near-vertex", p.x(), p.y());
            }
        }
        return out;
    }

    private void add(List<PointCase> out, String kind, double x, double y) {
        out.add(new PointCase(kind, x, y, grid.hexAt(x, y)));
    }

    private List<Hex> hexes(Random rnd) {
        Set<Hex> out = new LinkedHashSet<>();
        Hex origin = new Hex(0, 0);
        out.add(origin);
        out.addAll(origin.neighbours());
        out.add(new Hex(-1, -1));
        out.add(new Hex(-520, -610));
        out.add(new Hex(520, 610));
        out.add(new Hex(-520, 610));
        out.add(new Hex(520, -610));
        out.add(new Hex(549, 616)); // Vaduz
        // a few tiles of the fixture region
        List<Hex> fixture = grid.hexesIntersecting(FIXTURE_BBOX[0], FIXTURE_BBOX[1], FIXTURE_BBOX[2], FIXTURE_BBOX[3]);
        for (int i = 0; i < fixture.size(); i += 17) {
            out.add(fixture.get(i));
        }
        // random tiles in the European range
        while (out.size() < 30 + RANDOM_EUROPE_HEXES) {
            out.add(grid.hexAt(2.5e6 + rnd.nextDouble() * 5.0e6, 1.3e6 + rnd.nextDouble() * 4.2e6));
        }
        // random tiles with negative q and/or r
        int target = out.size() + RANDOM_NEGATIVE_HEXES;
        while (out.size() < target) {
            out.add(new Hex(rnd.nextInt(2001) - 1000, rnd.nextInt(2001) - 1000));
        }
        // the corners of the packed-id range
        out.add(new Hex(TileIds.MAX_COORD, TileIds.MAX_COORD));
        out.add(new Hex(TileIds.MIN_COORD, TileIds.MIN_COORD));
        out.add(new Hex(TileIds.MIN_COORD, TileIds.MAX_COORD));
        out.add(new Hex(TileIds.MAX_COORD, TileIds.MIN_COORD));
        return new ArrayList<>(out);
    }

    private static String directionsJson() {
        StringJoiner j = new StringJoiner(", ", "[", "]");
        for (Direction d : Direction.values()) {
            j.add("{\"name\": " + Json.str(d.name()) + ", \"dq\": " + d.dq() + ", \"dr\": " + d.dr() + "}");
        }
        return j.toString();
    }

    private static String stringArray(String[] values) {
        StringJoiner j = new StringJoiner(", ", "[", "]");
        for (String v : values) {
            j.add(Json.str(v));
        }
        return j.toString();
    }

    private static String point(Point p) {
        return "[" + Json.num(p.x()) + ", " + Json.num(p.y()) + "]";
    }

    private static Point lerp(Point a, Point b, double t) {
        return new Point(a.x() + (b.x() - a.x()) * t, a.y() + (b.y() - a.y()) * t);
    }
}
