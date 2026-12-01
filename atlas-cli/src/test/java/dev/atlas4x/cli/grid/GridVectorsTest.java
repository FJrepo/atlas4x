package dev.atlas4x.cli.grid;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import dev.atlas4x.core.grid.Direction;
import dev.atlas4x.core.grid.Edge;
import dev.atlas4x.core.grid.GridSpec;
import dev.atlas4x.core.grid.Hex;
import dev.atlas4x.core.grid.HexGrid;
import dev.atlas4x.core.grid.Point;
import dev.atlas4x.core.grid.TileIds;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class GridVectorsTest {

    /** Committed fixture, relative to the atlas-cli module directory (surefire's working directory). */
    static final Path FIXTURE = Path.of("..", "fixtures", "grid", "eu3035-hex5k-v1.vectors.json");

    private static final HexGrid GRID = HexGrid.eu3035();

    @Test
    void renderingIsDeterministic() {
        assertEquals(new GridVectors(GRID).render(), new GridVectors(GRID).render());
    }

    @Test
    void committedFixtureIsUpToDate() throws Exception {
        String fresh = new GridVectors(GRID).render();
        String committed = Files.readString(FIXTURE, StandardCharsets.UTF_8);
        assertEquals(fresh, committed, "fixtures/grid/eu3035-hex5k-v1.vectors.json is stale; regenerate with "
                + "'java -jar atlas-cli/target/quarkus-app/quarkus-run.jar grid vectors --out "
                + "fixtures/grid/eu3035-hex5k-v1.vectors.json' (see docs/grid.md)");
        assertTrue(Files.size(FIXTURE) < 1_000_000, "fixture must stay below 1 MB");
    }

    @Test
    void vectorsAreValidJsonAndConsistent() throws Exception {
        JsonNode root = new ObjectMapper().readTree(new GridVectors(GRID).render());
        assertEquals(GridVectors.SCHEMA, root.get("schema").asText());

        JsonNode g = root.get("grid");
        GridSpec spec = GridSpec.EU3035_HEX5K_V1;
        assertEquals(spec.id(), g.get("id").asText());
        assertEquals(spec.edgeLength(), g.get("edgeLength").asDouble());
        assertEquals(spec.rowSpacing(), g.get("rowSpacing").asDouble());
        assertEquals(spec.cellArea(), g.get("cellArea").asDouble());
        assertEquals(6, g.get("directions").size());
        assertEquals("E", g.get("directions").get(0).get("name").asText());
        assertEquals("N", g.get("vertexOrder").get(0).asText());

        JsonNode points = root.get("points");
        assertTrue(points.size() >= 2000, "at least 2000 points");
        Map<String, Integer> kinds = new HashMap<>();
        for (JsonNode p : points) {
            kinds.merge(p.get("kind").asText(), 1, Integer::sum);
            Hex expected = new Hex(p.get("q").asInt(), p.get("r").asInt());
            // doubles survive the text round trip exactly
            assertEquals(expected, GRID.hexAt(p.get("x").asDouble(), p.get("y").asDouble()));
        }
        for (String k : List.of("random", "fixture", "negative", "edge", "vertex", "near-edge", "near-vertex")) {
            assertTrue(kinds.getOrDefault(k, 0) > 0, "missing point kind " + k);
        }

        JsonNode hexes = root.get("hexes");
        assertTrue(hexes.size() >= 200, "at least 200 hexes");
        int negatives = 0;
        for (JsonNode h : hexes) {
            Hex hex = new Hex(h.get("q").asInt(), h.get("r").asInt());
            if (hex.q() < 0 || hex.r() < 0) {
                negatives++;
            }
            assertEquals(hex.key(), h.get("key").asText());
            assertEquals(hex, TileIds.unpack(Long.parseLong(h.get("id").asText())));
            assertEquals(GRID.center(hex), point(h.get("center")));
            List<Point> verts = GRID.vertices(hex);
            for (int k = 0; k < 6; k++) {
                assertEquals(verts.get(k), point(h.get("vertices").get(k)));
                JsonNode n = h.get("neighbours").get(k);
                assertEquals(hex.neighbours().get(k), new Hex(n.get(0).asInt(), n.get(1).asInt()));
                JsonNode e = h.get("edges").get(k);
                Direction d = Direction.values()[k];
                assertEquals(d.name(), e.get("dir").asText());
                Edge c = new Edge(hex, d).canonical();
                assertEquals(c.tile(), new Hex(e.get("tile").get(0).asInt(), e.get("tile").get(1).asInt()));
                assertEquals(c.dir().name(), e.get("canonicalDir").asText());
                assertEquals(GRID.edgeEndpoints(c), List.of(point(e.get("endpoints").get(0)), point(e.get("endpoints").get(1))));
            }
        }
        assertTrue(negatives >= 30, "negative hexes present");
    }

    private static Point point(JsonNode n) {
        return new Point(n.get(0).asDouble(), n.get(1).asDouble());
    }
}
