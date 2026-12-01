package dev.atlas4x.cli.publish;

import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.common.SafeNames;
import dev.atlas4x.core.grid.GridSpec;
import java.io.IOException;
import java.nio.file.Path;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import tools.jackson.databind.JsonNode;

/** Optional v1 map-view sidecars, generated from the published files rather than staging tables. */
public final class MapView {
    public static final String EXTENSION = "mapView";
    public static final String PLACES = "view/places.json";
    public static final String LINES = "view/lines/";
    private static final String TILE_INDEX = "tiles/index.json";
    private static final String UNITS = "admin/units.json";
    private static final String FRAGMENTS = "tiles/fragments.json";
    private static final String GRID = GridSpec.EU3035_HEX5K_V1.id();

    private MapView() {
    }

    @FunctionalInterface
    public interface FileSink {
        void write(String path, Object json) throws IOException;
    }

    public static boolean isSidecar(String path) {
        return path.equals(PLACES) || path.startsWith(LINES);
    }

    /**
     * Writes sidecars to a sink one layer at a time and returns the index for manifest.extensions.mapView.
     * Regional uses the publisher's reproducible regional LOD and detail uses the canonical line file.
     */
    public static Map<String, Object> derive(Path release, Collection<String> files, String gridId,
            Set<String> fullCountries, FileSink sink) throws IOException {
        if (!GRID.equals(gridId)) {
            throw new IllegalArgumentException("map view requires grid " + GRID);
        }
        for (String path : List.of(TILE_INDEX, UNITS, FRAGMENTS, LineLod.CATALOGUE)) {
            requireListed(files, path);
        }
        int tileCount = read(release, TILE_INDEX).path("count").intValue();
        sink.write(PLACES, MapViewPlaces.derive(tileCount, read(release, UNITS), read(release, FRAGMENTS),
                fullCountries));

        Map<String, Object> levels = new LinkedHashMap<>();
        ChunkExtent extent = new ChunkExtent();
        List<String> canonical = files.stream().filter(p -> p.matches("lines/[a-z0-9-]+\\.json")).sorted().toList();
        for (String lod : List.of("regional", "detail")) {
            Map<String, List<String>> layers = new TreeMap<>();
            for (String path : canonical) {
                String name = path.substring("lines/".length(), path.length() - ".json".length());
                String source = "detail".equals(lod) ? path : LineLod.PREFIX + "regional/" + name + ".json";
                requireListed(files, source);
                var chunks = MapViewLines.split(read(release, source));
                for (var entry : chunks.entrySet()) {
                    var chunk = entry.getKey();
                    extent.include(chunk);
                    Map<String, Object> body = new LinkedHashMap<>();
                    body.put("layer", name);
                    body.put("features", entry.getValue());
                    sink.write(LINES + lod + "/" + name + "/" + chunk.key() + ".json", body);
                }
                layers.put(name, chunks.keySet().stream().map(MapViewLines.Chunk::key).toList());
            }
            levels.put(lod, layers);
        }
        Map<String, Object> lines = new LinkedHashMap<>();
        lines.put("scheme", "offset-rect-v1");
        lines.put("chunkSize", MapViewLines.CHUNK_SIZE);
        lines.put("bounds", extent.bounds());
        lines.put("levels", levels);

        Map<String, Object> extension = new LinkedHashMap<>();
        extension.put("grid", GRID);
        extension.put("places", PLACES);
        extension.put("lines", lines);
        return extension;
    }

    private static void requireListed(Collection<String> files, String path) {
        if (!files.contains(path)) {
            throw new IllegalArgumentException("map view requires manifest.files entry for " + path);
        }
    }

    private static JsonNode read(Path release, String path) throws IOException {
        return Mappers.JSON.readTree(SafeNames.within(release, path));
    }

    private static final class ChunkExtent {
        private int minX = Integer.MAX_VALUE;
        private int minY = Integer.MAX_VALUE;
        private int maxX = Integer.MIN_VALUE;
        private int maxY = Integer.MIN_VALUE;

        void include(MapViewLines.Chunk chunk) {
            minX = Math.min(minX, chunk.x());
            minY = Math.min(minY, chunk.y());
            maxX = Math.max(maxX, chunk.x());
            maxY = Math.max(maxY, chunk.y());
        }

        List<Integer> bounds() {
            return minX > maxX ? null : List.of(minX, minY, maxX, maxY);
        }
    }
}
