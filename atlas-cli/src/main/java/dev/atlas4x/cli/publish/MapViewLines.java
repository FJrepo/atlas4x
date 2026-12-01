package dev.atlas4x.cli.publish;

import dev.atlas4x.core.grid.GridSpec;
import dev.atlas4x.core.grid.Point;
import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import tools.jackson.databind.JsonNode;

/** Partition line centre paths into projected rectangles of the signed offset grid. */
final class MapViewLines {
    static final int CHUNK_SIZE = 32;
    private static final GridSpec GRID = GridSpec.EU3035_HEX5K_V1;
    private static final Axis X = new Axis(GRID.originX(), GRID.widthMeters(), 0.25);
    private static final Axis Y = new Axis(GRID.originY(), GRID.rowSpacing(), 0.5);
    private static final double COVERAGE_TOLERANCE = 1e-6;

    private MapViewLines() {
    }

    record Chunk(int x, int y) implements Comparable<Chunk> {
        @Override
        public int compareTo(Chunk other) {
            int column = Integer.compare(x, other.x);
            return column != 0 ? column : Integer.compare(y, other.y);
        }

        String key() {
            return x + "_" + y;
        }

        boolean contains(Point p) {
            return X.contains(x, p.x()) && Y.contains(y, p.y());
        }
    }

    private record Axis(double origin, double spacing, double offset) {
        double boundary(int chunk) {
            return origin + ((double) CHUNK_SIZE * chunk - offset) * spacing;
        }

        int chunk(double value) {
            int guess = Math.toIntExact((long) Math.floor(((value - origin) / spacing + offset) / CHUNK_SIZE));
            // Use the boundary itself for exact ties, including when inverse arithmetic rounded the quotient.
            if (value < boundary(guess)) {
                return Math.decrementExact(guess);
            }
            return value >= boundary(Math.incrementExact(guess)) ? guess + 1 : guess;
        }

        boolean contains(int chunk, double value) {
            return value >= boundary(chunk) - COVERAGE_TOLERANCE
                    && value <= boundary(chunk + 1) + COVERAGE_TOLERANCE;
        }

        void cuts(double a, double b, List<Cut> cuts) {
            if (a == b) {
                return;
            }
            int low = chunk(Math.min(a, b));
            int high = chunk(Math.max(a, b));
            for (int i = low; i < high; i++) {
                double plane = boundary(i + 1);
                double t = (plane - a) / (b - a);
                if (t > 0 && t < 1) {
                    cuts.add(new Cut(t, this, plane));
                }
            }
        }
    }

    private record Cut(double t, Axis axis, double plane) {
    }

    private record Part(Chunk chunk, List<Point> points, Point previous) {
    }

    static Map<Chunk, List<Map<String, Object>>> split(JsonNode layer) {
        Map<Chunk, List<Map<String, Object>>> chunks = new TreeMap<>();
        int featureIndex = 0;
        for (JsonNode feature : layer.path("features")) {
            List<Point> points = new ArrayList<>();
            for (JsonNode xy : feature.path("coords")) {
                Point point = new Point(xy.get(0).doubleValue(), xy.get(1).doubleValue());
                if (points.isEmpty() || !points.getLast().equals(point)) {
                    points.add(point);
                }
            }
            List<Part> parts = partition(points);
            verifyCoverage(points, parts, layer.path("layer").asString(), featureIndex);
            for (int i = 0; i < parts.size(); i++) {
                Part part = parts.get(i);
                Map<String, Object> payload = new LinkedHashMap<>();
                if (feature.path("name").isString()) {
                    payload.put("name", feature.path("name").asString());
                }
                payload.put("class", feature.path("class").asInt(1));
                payload.put("feature", featureIndex);
                payload.put("part", i);
                if (part.previous() != null) {
                    payload.put("previous", coordinates(part.previous()));
                }
                payload.put("coords", part.points().stream().map(MapViewLines::coordinates).toList());
                chunks.computeIfAbsent(part.chunk(), key -> new ArrayList<>()).add(payload);
            }
            featureIndex++;
        }
        return chunks;
    }

    private static List<BigDecimal> coordinates(Point point) {
        return List.of(BigDecimal.valueOf(point.x()), BigDecimal.valueOf(point.y()));
    }

    private static List<Part> partition(List<Point> points) {
        List<Part> parts = new ArrayList<>();
        List<Cut> cuts = new ArrayList<>();
        for (int i = 1; i < points.size(); i++) {
            Point a = points.get(i - 1);
            Point b = points.get(i);
            Point before = i > 1 ? points.get(i - 2) : null;
            cuts.clear();
            X.cuts(a.x(), b.x(), cuts);
            Y.cuts(a.y(), b.y(), cuts);
            cuts.sort(Comparator.comparingDouble(Cut::t));
            Point start = a;
            for (int j = 0; j < cuts.size(); ) {
                double t = cuts.get(j).t();
                double x = interpolate(a.x(), b.x(), t);
                double y = interpolate(a.y(), b.y(), t);
                do {
                    Cut cut = cuts.get(j++);
                    if (cut.axis() == X) {
                        x = cut.plane();
                    } else {
                        y = cut.plane();
                    }
                } while (j < cuts.size() && cuts.get(j).t() == t);
                Point end = new Point(x, y);
                append(parts, start, end, start.equals(a) ? before : null);
                start = end;
            }
            append(parts, start, b, start.equals(a) ? before : null);
        }
        return parts;
    }

    private static double interpolate(double a, double b, double t) {
        return a + (b - a) * t;
    }

    private static void append(List<Part> parts, Point a, Point b, Point previous) {
        if (a.equals(b)) {
            return;
        }
        // After all interior cuts, each axis spans at most one cell. Its lower coordinate
        // selects the cell and sends boundary-collinear lines east/north.
        Chunk chunk = new Chunk(X.chunk(Math.min(a.x(), b.x())), Y.chunk(Math.min(a.y(), b.y())));
        if (parts.isEmpty() || !parts.getLast().chunk().equals(chunk)) {
            List<Point> coords = new ArrayList<>();
            coords.add(a);
            parts.add(new Part(chunk, coords, previous));
        }
        parts.getLast().points().add(b);
    }

    /**
     * Independently walk the emitted runs against the source. Every source vertex must survive, and
     * added points must subdivide its segment in forward order. This proves both directions of
     * coverage without a spatial union, including multiply traversed or self-intersecting paths.
     */
    private static void verifyCoverage(List<Point> source, List<Part> parts, String layer, int feature) {
        if (source.size() < 2 && parts.isEmpty()) {
            return;
        }
        int next = 1;
        Point current = source.getFirst();
        double distanceAlong = 0;
        for (Part part : parts) {
            if (!current.equals(part.points().getFirst()) || !part.chunk().contains(current)) {
                throw coverageError(layer, feature);
            }
            for (int i = 1; i < part.points().size(); i++) {
                current = part.points().get(i);
                if (next >= source.size() || !part.chunk().contains(current)) {
                    throw coverageError(layer, feature);
                }
                Point end = source.get(next);
                if (current.equals(end)) {
                    next++;
                    distanceAlong = 0;
                    continue;
                }
                Point start = source.get(next - 1);
                double dx = end.x() - start.x();
                double dy = end.y() - start.y();
                double length = Math.hypot(dx, dy);
                double px = current.x() - start.x();
                double py = current.y() - start.y();
                double along = (px * dx + py * dy) / length;
                double off = Math.abs(px * dy - py * dx) / length;
                if (off > COVERAGE_TOLERANCE || along < distanceAlong - COVERAGE_TOLERANCE
                        || along > length + COVERAGE_TOLERANCE) {
                    throw coverageError(layer, feature);
                }
                distanceAlong = along;
            }
        }
        if (next != source.size()) {
            throw coverageError(layer, feature);
        }
    }

    private static IllegalArgumentException coverageError(String layer, int feature) {
        return new IllegalArgumentException("map-view coverage differs for " + layer + " feature " + feature);
    }
}
