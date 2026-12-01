package dev.atlas4x.cli.release;

import dev.atlas4x.cli.release.Explorer.Column;
import dev.atlas4x.cli.release.Explorer.Level;
import dev.atlas4x.cli.release.Explorer.Unit;
import dev.atlas4x.cli.release.Model.Label;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;
import tools.jackson.databind.JsonNode;

/** Checks the catalogue and its declared columnar tables as one file set. */
final class ExplorerReader {

    private static final Set<String> LEVELS = Set.of("municipality", "district");
    private static final Set<String> KINDS = Set.of("intensive", "extensive", "categorical");
    private static final Set<String> METHODS = Set.of("measured", "modelled", "rule");
    private static final Set<String> AGGREGATIONS = Set.of("observation", "sum", "area-mean", "dominant", "share");

    private record LevelHeader(Label label, int count) {
    }

    private final Map<String, String> files;
    private final Function<String, JsonNode> read;
    private final int tileCount;

    ExplorerReader(Map<String, String> files, Function<String, JsonNode> read, int tileCount) {
        this.files = files;
        this.read = read;
        this.tileCount = tileCount;
    }

    Explorer load() {
        String path = Explorer.CATALOG;
        if (!files.containsKey(path)) {
            return null;
        }
        JsonNode catalog = file(path);
        Map<String, LevelHeader> headers = new LinkedHashMap<>();
        Map<String, List<Column>> columns = new LinkedHashMap<>();
        Set<String> columnPaths = new HashSet<>();
        for (JsonNode level : array(catalog, "levels", path)) {
            String id = text(level, "id", path);
            check(LEVELS.contains(id) && !headers.containsKey(id), path, "unknown or duplicate level " + id);
            int count = integer(level.get("count"), path);
            check(count >= 0, path, "negative count");
            headers.put(id, new LevelHeader(label(level, path), count));
            columns.put(id, new ArrayList<>());
        }
        for (JsonNode column : array(catalog, "columns", path)) {
            String level = text(column, "level", path);
            String id = text(column, "id", path);
            check(headers.containsKey(level), path, "unknown column level " + level);
            check(id.matches("[a-z0-9]+(\\.[a-z0-9]+)*") && !id.equals("units"), path, "invalid column id " + id);
            String columnPath = "explorer/" + level + "/" + id + ".json";
            check(columnPaths.add(columnPath), path, "duplicate column " + level + "/" + id);
            columns.get(level).add(column(column, level, id, columnPath, headers.get(level).count()));
        }
        List<Level> levels = new ArrayList<>();
        for (var e : headers.entrySet()) {
            String id = e.getKey();
            var header = e.getValue();
            var units = units("explorer/" + id + "/units.json", header.count());
            levels.add(new Level(id, header.label(), units, List.copyOf(columns.get(id))));
        }
        return new Explorer(List.copyOf(levels));
    }

    private List<Unit> units(String path, int count) {
        JsonNode n = file(path);
        JsonNode ids = aligned(n, "id", count, path);
        JsonNode names = aligned(n, "name", count, path);
        JsonNode parents = aligned(n, "parents", count, path);
        JsonNode tiles = aligned(n, "tiles", count, path);
        JsonNode labels = aligned(n, "labelTile", count, path);
        List<Unit> out = new ArrayList<>();
        String previous = null;
        for (int i = 0; i < count; i++) {
            String id = text(ids.get(i), path);
            check(previous == null || previous.compareTo(id) < 0, path, "ids must be strictly sorted");
            List<Integer> members = new ArrayList<>();
            Set<Integer> seen = new HashSet<>();
            check(tiles.get(i).isArray(), path, "tiles row must be an array");
            for (JsonNode item : tiles.get(i)) {
                int tile = integer(item, path);
                check(tile >= 0 && tile < tileCount && seen.add(tile), path, "invalid or duplicate tile " + tile);
                members.add(tile);
            }
            int label = integer(labels.get(i), path);
            check(seen.contains(label), path, "labelTile must be a member tile");
            out.add(new Unit(id, text(names.get(i), path), strings(parents.get(i), path), List.copyOf(members), label));
            previous = id;
        }
        return List.copyOf(out);
    }

    private Column column(JsonNode descriptor, String level, String id, String path, int count) {
        String kind = enumValue(descriptor, "kind", KINDS);
        JsonNode comparison = descriptor.get("comparisonByCountry");
        if (comparison != null) {
            check("municipality".equals(level) && "share".equals(descriptor.path("unit").asString())
                    && comparison.isObject(), Explorer.CATALOG, "invalid comparisonByCountry for " + id);
            for (var entry : comparison.properties()) {
                JsonNode value = entry.getValue();
                check(entry.getKey().matches("[A-Z]{2}") && value.isNumber()
                        && value.doubleValue() >= 0 && value.doubleValue() <= 1,
                        Explorer.CATALOG, "invalid comparisonByCountry value for " + id + "/" + entry.getKey());
            }
        }
        JsonNode n = file(path);
        check(level.equals(text(n, "level", path)) && id.equals(text(n, "column", path)), path,
                "level or column does not match the catalogue");
        List<Object> values = new ArrayList<>();
        for (JsonNode item : aligned(n, "values", count, path)) {
            if (item.isNull()) {
                values.add(null);
            } else if (kind.equals("categorical")) {
                values.add(text(item, path));
            } else {
                check(item.isNumber() && Double.isFinite(item.doubleValue()), path, "expected a finite number");
                values.add(item.doubleValue());
            }
        }
        Map<Integer, String> statuses = new LinkedHashMap<>();
        JsonNode status = n.get("status");
        if (status != null && !status.isNull()) {
            check(status.isObject(), path, "status must be an object");
            for (var e : status.properties()) {
                String index = e.getKey();
                check(index.matches("0|[1-9][0-9]*") && index.length() <= 10 && Long.parseLong(index) < count,
                        path, "invalid status row " + index);
                String code = text(e.getValue(), path);
                check(ReleaseReader.STATUS_CODES.contains(code), path, "invalid status " + code);
                statuses.put(Integer.parseInt(index), code);
            }
        }
        return new Column(id, label(descriptor, Explorer.CATALOG), text(descriptor, "unit", Explorer.CATALOG), kind,
                enumValue(descriptor, "method", METHODS), enumValue(descriptor, "aggregation", AGGREGATIONS),
                strings(descriptor.get("sources"), Explorer.CATALOG),
                Collections.unmodifiableList(values), Collections.unmodifiableMap(statuses));
    }

    private JsonNode file(String path) {
        check(files.containsKey(path), path, "missing from manifest.files");
        JsonNode n = read.apply(path);
        check(n != null && n.isObject(), path, "expected a JSON object");
        return n;
    }

    private static Label label(JsonNode n, String path) {
        JsonNode label = n.get("label");
        return new Label(text(label, "de", path), text(label, "en", path));
    }

    private static String enumValue(JsonNode n, String field, Set<String> allowed) {
        String value = text(n, field, Explorer.CATALOG);
        check(allowed.contains(value), Explorer.CATALOG, "invalid " + field + " " + value);
        return value;
    }

    private static JsonNode aligned(JsonNode n, String field, int count, String path) {
        JsonNode items = array(n, field, path);
        check(items.size() == count, path, field + " has " + items.size() + " entries (expected " + count + ")");
        return items;
    }

    private static JsonNode array(JsonNode n, String field, String path) {
        JsonNode items = n.get(field);
        check(items != null && items.isArray(), path, field + " must be an array");
        return items;
    }

    private static List<String> strings(JsonNode n, String path) {
        check(n != null && n.isArray(), path, "expected an array of strings");
        List<String> values = new ArrayList<>();
        n.forEach(item -> values.add(text(item, path)));
        return List.copyOf(values);
    }

    private static String text(JsonNode n, String field, String path) {
        return text(n == null ? null : n.get(field), path);
    }

    private static String text(JsonNode n, String path) {
        check(n != null && n.isString() && !n.stringValue().isBlank(), path, "expected non-blank text");
        return n.stringValue();
    }

    private static int integer(JsonNode n, String path) {
        check(n != null && n.isIntegralNumber() && n.canConvertToInt(), path, "expected an integer");
        return n.intValue();
    }

    private static void check(boolean valid, String path, String message) {
        if (!valid) {
            throw new IllegalArgumentException(path + ": " + message);
        }
    }
}
