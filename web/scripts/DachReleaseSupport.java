import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.publish.FactsDigest;
import dev.atlas4x.cli.publish.JsonText;
import dev.atlas4x.cli.publish.LineLod;
import dev.atlas4x.cli.publish.MapView;
import dev.atlas4x.cli.registry.Registry;
import dev.atlas4x.core.grid.HexGrid;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import java.util.TreeMap;
import java.util.TreeSet;
import tools.jackson.databind.node.ObjectNode;

/** Reuse the publisher's byte-exact derivations in the synthetic release generator. */
class DachReleaseSupport {
    public static void main(String[] args) throws Exception {
        switch (args[0]) {
            case "grid" -> {
                var hexes = HexGrid.eu3035().hexesIntersecting(Double.parseDouble(args[1]),
                        Double.parseDouble(args[2]), Double.parseDouble(args[3]), Double.parseDouble(args[4]));
                System.out.print(Mappers.toJson(Map.of("q", hexes.stream().map(h -> h.q()).toList(),
                        "r", hexes.stream().map(h -> h.r()).toList())));
            }
            case "complete" -> complete(Path.of(args[1]), Path.of(args[2]), args[3].equals("r2"));
            default -> throw new IllegalArgumentException("Expected grid or complete");
        }
    }

    private static void complete(Path release, Path sources, boolean mapView) throws Exception {
        Path path = release.resolve("manifest.json");
        ObjectNode manifest = (ObjectNode) Mappers.JSON.readTree(path);
        Map<String, String> files = new TreeMap<>();
        Map<String, Long> sizes = new TreeMap<>();
        try (var paths = Files.walk(release)) {
            for (Path file : paths.filter(Files::isRegularFile).filter(p -> !p.equals(path)).toList()) {
                String key = release.relativize(file).toString();
                files.put(key, "sha256:" + Files2.sha256(file));
                sizes.put(key, Files.size(file));
            }
        }
        for (var entry : LineLod.derive(release, files.keySet()).entrySet()) {
            write(release, files, sizes, entry.getKey(), entry.getValue());
        }
        Map<String, Object> view = null;
        if (mapView) {
            var full = new TreeSet<String>();
            for (var country : manifest.path("countries")) {
                if (country.path("role").asString().equals("full")) full.add(country.path("iso").asString());
            }
            view = MapView.derive(release, files.keySet(), manifest.path("grid").path("id").asString(), full,
                    (name, body) -> write(release, files, sizes, name, body));
        }
        manifest.set("files", Mappers.JSON.valueToTree(files));
        manifest.set("sizes", Mappers.JSON.valueToTree(sizes));
        var basis = new FactsDigest.Basis(files, Mappers.JSON.readTree(release.resolve("metrics.json")),
                manifest.path("grid"), manifest.path("inputs"));
        manifest.put("factsDigest", FactsDigest.of(basis, FactsDigest.licences(Registry.load(sources))));
        if (view != null) {
            manifest.set("extensions", Mappers.JSON.valueToTree(Map.of(MapView.EXTENSION, view)));
            manifest.put("releaseRevision", 2);
        }
        Files2.writeAtomic(path, Mappers.toJson(manifest));
    }

    private static void write(Path release, Map<String, String> files, Map<String, Long> sizes,
            String name, Object value) throws IOException {
        String body = JsonText.write(value);
        Path output = release.resolve(name);
        Files2.writeAtomic(output, body);
        files.put(name, "sha256:" + Files2.sha256(body));
        sizes.put(name, Files.size(output));
    }
}
