package dev.atlas4x.cli.release;

import dev.atlas4x.cli.release.Model.Label;
import java.util.List;
import java.util.Map;

/** Administrative tables in the optional Explorer file set, in catalogue order. */
public record Explorer(List<Level> levels) {
    public static final String CATALOG = "explorer/catalog.json";

    public record Level(String id, Label label, List<Unit> units, List<Column> columns) {
    }

    public record Unit(String id, String name, List<String> parents, List<Integer> tiles, int labelTile) {
    }

    public record Column(String id, Label label, String unit, String kind, String method, String aggregation,
            List<String> sources, List<Object> values, Map<Integer, String> status) {
    }
}
