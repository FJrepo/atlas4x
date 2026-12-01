package dev.atlas4x.cli.release;

import dev.atlas4x.core.grid.Point;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.locationtech.jts.geom.Coordinate;
import org.locationtech.jts.geom.Envelope;
import org.locationtech.jts.geom.GeometryFactory;
import org.locationtech.jts.geom.LinearRing;
import org.locationtech.jts.geom.MultiPolygon;
import org.locationtech.jts.geom.Polygon;
import org.locationtech.jts.operation.valid.IsValidOp;
import tools.jackson.databind.JsonNode;

/** Water polygons in EPSG:3035 with one label anchor per published lake name. */
public record LakeShape(String name, double areaKm2, Point label, List<Integer> waterTiles,
        MultiPolygon overview, MultiPolygon detail) {
    public static final String FILE = "features/lake-shapes.json";
    static final int MAX_BYTES = 2 * 1024 * 1024;
    private static final int MAX_POINTS = 100_000;
    private static final GeometryFactory GEOMETRY = new GeometryFactory();

    static List<LakeShape> read(JsonNode data, Set<String> names, Envelope extent, MetricValues terrain) {
        require(data.isArray(), "expected an array");
        Set<String> remaining = new HashSet<>(names);
        List<LakeShape> shapes = new ArrayList<>();
        extent.expandBy(0.01); // centimetre precision at the grid envelope
        int[] budget = {MAX_POINTS};
        byte[] previous = {};
        for (JsonNode lake : data) {
            String name = lake.path("name").asString(null);
            require(lake.path("name").isString() && remaining.remove(name),
                    "unknown or duplicate name: " + name);
            byte[] key = name.getBytes(StandardCharsets.UTF_8);
            require(Arrays.compareUnsigned(previous, key) < 0, "names must be in UTF-8 byte order");
            previous = key;
            JsonNode areaNode = lake.path("areaKm2");
            require(areaNode.isNumber(), name + ": invalid areaKm2");
            double area = areaNode.doubleValue();
            require(Double.isFinite(area) && area > 0, name + ": invalid areaKm2");
            Coordinate label = coordinate(lake.path("label"), extent);
            MultiPolygon overview = polygons(lake.path("overview"), extent, budget, name + " overview");
            MultiPolygon detail = polygons(lake.path("detail"), extent, budget, name + " detail");
            require(detail.covers(GEOMETRY.createPoint(label)), name + ": label must be on the detail geometry");
            shapes.add(new LakeShape(name, area, new Point(label.x, label.y),
                    waterTiles(lake.path("waterTiles"), terrain), overview, detail));
        }
        require(remaining.isEmpty(), "missing geometry for " + remaining);
        return shapes;
    }

    private static List<Integer> waterTiles(JsonNode data, MetricValues terrain) {
        require(data.isArray(), "waterTiles must be an array");
        List<Integer> tiles = new ArrayList<>();
        int last = -1;
        for (JsonNode node : data) {
            require(node.isIntegralNumber() && node.canConvertToInt() && node.intValue() > last
                    && node.intValue() < terrain.size() && "water".equals(terrain.code(node.intValue())),
                    "waterTiles must list water-classified tile indices in ascending order");
            last = node.intValue();
            tiles.add(last);
        }
        return List.copyOf(tiles);
    }

    private static MultiPolygon polygons(JsonNode data, Envelope extent, int[] budget, String context) {
        require(data.isArray() && !data.isEmpty(), context + ": expected a non-empty MultiPolygon");
        List<Polygon> polygons = new ArrayList<>();
        for (JsonNode polygon : data) {
            require(polygon.isArray() && !polygon.isEmpty(), context + ": polygon requires an exterior ring");
            LinearRing shell = ring(polygon.get(0), extent, budget);
            LinearRing[] holes = new LinearRing[polygon.size() - 1];
            for (int i = 0; i < holes.length; i++) {
                holes[i] = ring(polygon.get(i + 1), extent, budget);
            }
            polygons.add(GEOMETRY.createPolygon(shell, holes));
        }
        MultiPolygon geometry = GEOMETRY.createMultiPolygon(polygons.toArray(Polygon[]::new));
        var error = new IsValidOp(geometry).getValidationError();
        require(error == null, context + ": " + error);
        return geometry;
    }

    private static LinearRing ring(JsonNode data, Envelope extent, int[] budget) {
        require(data.isArray() && data.size() >= 4, "ring needs at least four positions");
        budget[0] -= data.size();
        require(budget[0] >= 0, "vertex limit exceeded");
        Coordinate[] coords = new Coordinate[data.size()];
        for (int i = 0; i < coords.length; i++) {
            coords[i] = coordinate(data.get(i), extent);
            require(i == 0 || !coords[i - 1].equals2D(coords[i]), "repeated consecutive ring vertex");
        }
        require(coords[0].equals2D(coords[coords.length - 1]), "ring must be closed");
        return GEOMETRY.createLinearRing(coords);
    }

    private static Coordinate coordinate(JsonNode node, Envelope extent) {
        require(node.isArray() && node.size() == 2 && node.get(0).isNumber() && node.get(1).isNumber(),
                "expected a position [x, y]");
        Coordinate coordinate = new Coordinate(node.get(0).asDouble(), node.get(1).asDouble());
        require(Double.isFinite(coordinate.x) && Double.isFinite(coordinate.y) && extent.covers(coordinate),
                "position outside the grid extent: " + coordinate);
        return coordinate;
    }

    private static void require(boolean valid, String error) {
        if (!valid) {
            throw new IllegalArgumentException(error);
        }
    }
}
