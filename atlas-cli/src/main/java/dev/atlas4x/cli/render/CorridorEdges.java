package dev.atlas4x.cli.render;

import dev.atlas4x.cli.release.MetricValues;
import dev.atlas4x.cli.release.Release;
import dev.atlas4x.cli.render.Scene.EdgeKind;
import dev.atlas4x.cli.render.Scene.SceneEdge;
import dev.atlas4x.core.grid.Direction;
import dev.atlas4x.core.grid.Hex;
import dev.atlas4x.core.grid.HexGrid;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.OptionalInt;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * Reads {@code edges/corridors.json} (columnar {@code tile}, {@code dir}, {@code kind}) into drawable
 * {@link SceneEdge}s between tile centres.
 *
 * <p>Only edges that touch at least one full-coverage (non-fog) tile are drawn: the neighbour area stays
 * secondary, as its tiles are desaturated. An edge that touches a tile with {@code terrain.passable = no} is a key
 * edge: there the corridor is what makes the edge passable (ruleset: an edge is passable if both tiles are passable
 * or a corridor crosses it). Without that metric every edge is a key edge. Edges whose neighbour tile is not part of the release are ignored; rows
 * with an unknown tile, direction or kind are skipped and counted.
 */
public final class CorridorEdges {

    static final String FILE = "edges/corridors.json";
    /** Categorical passability metric of the ruleset (codes {@code yes} / {@code no}). */
    static final String PASSABLE = "terrain.passable";

    private CorridorEdges() {
    }

    /** Result of {@link #read}: the drawable edges and the number of skipped rows. */
    public record Result(List<SceneEdge> edges, int skipped) {
    }

    /** Whether the release lists corridors. */
    public static boolean available(Release rel) {
        return rel.manifest().files().containsKey(FILE);
    }

    public static Result read(Release rel) throws IOException {
        Path file = rel.dir().resolve(FILE);
        JsonNode n;
        try {
            n = new ObjectMapper().readTree(Files.readAllBytes(file));
        } catch (JacksonException e) {
            throw new IOException(FILE + ": " + e.getOriginalMessage(), e);
        }
        JsonNode tile = n.get("tile");
        JsonNode dir = n.get("dir");
        JsonNode kind = n.get("kind");
        if (tile == null || dir == null || kind == null || !tile.isArray() || !dir.isArray() || !kind.isArray()
                || dir.size() != tile.size() || kind.size() != tile.size()) {
            throw new IOException(FILE + ": needs arrays tile, dir and kind of equal length");
        }
        HexGrid grid = HexGrid.eu3035();
        MetricValues passable = rel.metric(PASSABLE) != null && rel.metric(PASSABLE).categorical()
                ? rel.values(PASSABLE) : null;
        List<SceneEdge> edges = new ArrayList<>(tile.size());
        int skipped = 0;
        for (int i = 0; i < tile.size(); i++) {
            int t = tile.get(i).isIntegralNumber() ? tile.get(i).asInt() : -1;
            Direction d = direction(text(dir.get(i)));
            EdgeKind k = EdgeKind.of(text(kind.get(i)));
            if (t < 0 || t >= rel.tileCount() || d == null || k == null) {
                skipped++;
                continue;
            }
            Hex from = rel.hex(t);
            Hex to = from.neighbour(d);
            OptionalInt other = rel.indexOf(to);
            if (other.isEmpty()) {
                continue; // edge on the release boundary: nothing to connect to
            }
            if (rel.fog(t) && rel.fog(other.getAsInt())) {
                continue;
            }
            boolean key = passable == null || "no".equals(passable.code(t))
                    || "no".equals(passable.code(other.getAsInt()));
            edges.add(new SceneEdge(grid.center(from), grid.center(to), k, key));
        }
        return new Result(List.copyOf(edges), skipped);
    }

    private static String text(JsonNode n) {
        return n != null && n.isString() ? n.asString() : "";
    }

    private static Direction direction(String code) {
        return switch (code) {
            case "E" -> Direction.E;
            case "NE" -> Direction.NE;
            case "NW" -> Direction.NW;
            default -> null;
        };
    }
}
