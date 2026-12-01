package dev.atlas4x.cli.common;

import dev.atlas4x.cli.fetch.LockFile;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.HashSet;
import java.util.Set;
import java.util.TreeMap;
import tools.jackson.databind.JsonNode;

/** Raw inputs consumed by each published facts layer, persisted in the reconcile run. */
public record InputLineage(Map<String, List<Input>> layers) {

    /** The immutable identity shared by the lock, reconcile run and release manifest. */
    public record Input(String source, String asset, String file, String sha256) {

        public Input {
            SafeNames.id(source, "source id");
            SafeNames.id(asset, "asset id");
            SafeNames.basename(file);
            if (sha256 == null || !sha256.matches("[0-9a-f]{64}")) {
                throw new IllegalArgumentException("invalid SHA-256 for " + source + "/" + asset + "/" + file);
            }
        }

        public static Input from(LockFile.Entry e) {
            return new Input(e.source(), e.asset(), e.file(), e.sha256());
        }

        private String key() {
            return source + "/" + asset + "/" + file;
        }

        public String tuple() {
            return key() + " " + sha256;
        }

        public Map<String, Object> manifestEntry() {
            Map<String, Object> out = new LinkedHashMap<>();
            out.put("source", source);
            out.put("asset", asset);
            out.put("file", file);
            out.put("sha256", sha256);
            return out;
        }
    }

    /** Builds the run record from the pinned files actually read by each published layer. */
    public static InputLineage record(Map<String, ? extends Collection<LockFile.Entry>> byLayer) {
        Map<String, List<Input>> layers = new TreeMap<>();
        byLayer.forEach((layer, entries) -> layers.put(layer, entries.stream().sorted(LockFile.ORDER)
                .map(Input::from).toList()));
        return new InputLineage(layers);
    }

    public static InputLineage read(JsonNode recorded) {
        JsonNode layers = recorded.path("layers");
        if (!layers.isObject()) {
            throw new IllegalArgumentException("reconcile run has no recorded input layers");
        }
        Map<String, List<Input>> out = new TreeMap<>();
        layers.properties().forEach(e -> out.put(e.getKey(), readEntries(e.getValue())));
        return new InputLineage(out);
    }

    public static List<Input> readEntries(JsonNode entries) {
        if (!entries.isArray()) {
            throw new IllegalArgumentException("input lineage must contain an array of tuples");
        }
        List<Input> out = new ArrayList<>();
        for (JsonNode entry : entries) {
            out.add(new Input(entry.path("source").asString(null), entry.path("asset").asString(null),
                    entry.path("file").asString(null), entry.path("sha256").asString(null)));
        }
        return out;
    }

    public List<String> sourcesFor(String path) {
        List<Input> layer = layers.get(path);
        if (layer == null) {
            throw new IllegalStateException("Reconcile run has no input lineage for " + path + " (re-run atlas reconcile)");
        }
        return layer.stream().map(Input::source).distinct().toList();
    }

    /** Deduplicates and sorts input tuples shared by multiple layers. */
    public List<Input> consumed() {
        Map<String, Input> unique = new TreeMap<>();
        for (List<Input> inputs : layers.values()) {
            for (Input input : inputs) {
                Input previous = unique.putIfAbsent(input.key(), input);
                if (previous != null && !previous.equals(input)) {
                    throw new IllegalArgumentException("different digests recorded for " + input.key());
                }
            }
        }
        return List.copyOf(unique.values());
    }

    public List<String> check(JsonNode listed) {
        List<Input> expected = consumed();
        Set<Input> known = Set.copyOf(expected);
        Set<Input> seen = new HashSet<>();
        List<String> problems = new ArrayList<>();
        for (Input actual : readEntries(listed)) {
            if (!seen.add(actual)) {
                problems.add("duplicate manifest input: " + actual.tuple());
            }
            if (!known.contains(actual)) {
                problems.add("unaccounted manifest input: " + actual.tuple());
            }
        }
        expected.stream().filter(input -> !seen.contains(input))
                .forEach(input -> problems.add("missing consumed input: " + input.tuple()));
        return problems;
    }
}
