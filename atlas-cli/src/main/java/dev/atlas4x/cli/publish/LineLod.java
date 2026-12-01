package dev.atlas4x.cli.publish;

import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.common.SafeNames;
import java.awt.geom.Line2D;
import java.io.IOException;
import java.nio.file.Path;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.BitSet;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import tools.jackson.databind.JsonNode;

/** Deterministic presentation files derived from the published line coordinates. */
public final class LineLod {

    public static final String CATALOGUE = "lines-lod.json";
    public static final String PREFIX = "lines-lod/";

    private LineLod() {
    }

    public static Map<String, Object> derive(Path release, Collection<String> files) throws IOException {
        Map<String, Object> out = new TreeMap<>();
        Map<String, String> overview = new TreeMap<>();
        Map<String, String> regional = new TreeMap<>();
        Map<String, String> detail = new TreeMap<>();
        var paths = files.stream().filter(p -> p.matches("lines/[a-z0-9-]+\\.json")).sorted().toList();
        for (String path : paths) {
            String layer = path.substring("lines/".length(), path.length() - ".json".length());
            JsonNode canonical = Mappers.JSON.readTree(SafeNames.within(release, path));
            if (Set.of("borders-country", "rivers", "roads-major", "rail").contains(layer)) {
                var major = simplify(canonical, layer, 300, layer.equals("roads-major") ? 2 : 1);
                overview.put(layer, PREFIX + "overview/" + layer + ".json");
                out.put(overview.get(layer), major);
            }
            regional.put(layer, PREFIX + "regional/" + layer + ".json");
            out.put(regional.get(layer), simplify(canonical, layer, 100, Integer.MAX_VALUE));
            detail.put(layer, path);
        }
        out.put(CATALOGUE, Map.of("levels", List.of(
                level("overview", 0, 300, overview),
                level("regional", 24, 100, regional),
                level("detail", 64, 25, detail))));
        return out;
    }

    private static Map<String, Object> level(String id, int minPxPerHex, int tolerance, Map<String, String> layers) {
        Map<String, Object> level = new LinkedHashMap<>();
        level.put("id", id);
        level.put("minPxPerHex", minPxPerHex);
        level.put("tolerance", tolerance);
        level.put("layers", layers);
        return level;
    }

    private static Map<String, Object> simplify(JsonNode source, String layer, int tolerance, int maxClass) {
        List<Map<String, Object>> features = new ArrayList<>();
        for (JsonNode f : source.path("features")) {
            int lineClass = f.path("class").asInt(1);
            if (lineClass > maxClass) {
                continue;
            }
            Map<String, Object> feature = new LinkedHashMap<>();
            if (f.path("name").isString()) {
                feature.put("name", f.path("name").asString());
            }
            feature.put("class", lineClass);
            feature.put("coords", simplify(f.path("coords"), tolerance));
            features.add(feature);
        }
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("layer", layer);
        result.put("features", features);
        return result;
    }

    private record Segment(int first, int last) {
    }

    /** Douglas–Peucker in metres. Preserve endpoints and retain small closed rings that would collapse. */
    private static List<?> simplify(JsonNode points, int tolerance) {
        int n = points.size();
        double[] x = new double[n];
        double[] y = new double[n];
        for (int i = 0; i < n; i++) {
            x[i] = points.get(i).get(0).asDouble();
            y[i] = points.get(i).get(1).asDouble();
        }
        BitSet keep = new BitSet(n);
        keep.set(0);
        keep.set(n - 1);
        var pending = new ArrayDeque<Segment>();
        pending.push(new Segment(0, n - 1));
        while (!pending.isEmpty()) {
            Segment s = pending.pop();
            double max = (double) tolerance * tolerance;
            int farthest = -1;
            for (int i = s.first() + 1; i < s.last(); i++) {
                double distance = Line2D.ptSegDistSq(x[s.first()], y[s.first()], x[s.last()], y[s.last()], x[i], y[i]);
                if (distance > max) {
                    max = distance;
                    farthest = i;
                }
            }
            if (farthest >= 0) {
                keep.set(farthest);
                pending.push(new Segment(s.first(), farthest));
                pending.push(new Segment(farthest, s.last()));
            }
        }
        if (x[0] == x[n - 1] && y[0] == y[n - 1] && keep.cardinality() < 4) {
            keep.set(0, n);
        }
        return keep.stream().mapToObj(i -> List.of(points.get(i).get(0).decimalValue(),
                points.get(i).get(1).decimalValue())).toList();
    }
}
