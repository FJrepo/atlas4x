package dev.atlas4x.cli.publish;

import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.registry.Registry;
import dev.atlas4x.cli.release.UnescoFeature;
import dev.atlas4x.cli.release.WonderFeature;
import java.io.IOException;
import java.math.BigDecimal;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.function.Function;
import tools.jackson.databind.JsonNode;

/**
 * The facts digest ({@code manifest.factsDigest}): one hash that identifies the tile facts basis of a release, the
 * same in its facts-only release ({@code <facts>+facts}) and in every world view ({@code <facts>+<ruleset>},
 * {@code …-public}) published from it. It covers what the values are, what they measure and where they come from.
 *
 * <p>Definition (version 2). The digest is {@code "sha256:" + sha256(UTF-8 text)} of the <em>canonical projection</em>
 * below ({@link #projection}), one line per item, each line ending in {@code \n}:
 * <ol>
 *   <li>{@code atlas4x-facts-digest 2}</li>
 *   <li>grid identity: {@code grid } + canonical JSON of {@code manifest.grid} with the members {@code id, crs,
 *       orientation, widthMeters, originX, originY} (in this order);</li>
 *   <li>one line {@code file <path> <sha256 hex>} per <em>facts file</em>, sorted by path: the files of
 *       {@code manifest.files} named {@code tiles/index.json}, {@code tiles/country-shares.json},
 *       {@code tiles/fragments.json}, {@code admin/units.json}, {@code edges/crossings.json},
 *       {@code lines/<layer>.json}, and {@code tiles/<metricId>.json} for every metric whose {@code method} is not
 *       {@code rule}, plus the UNESCO and wonder facts files when present (hashes as recorded in
 *       {@code manifest.files}, which {@code atlas verify} checks against the bytes);</li>
 *   <li>measurement semantics: one line {@code metric } + canonical JSON of {@code {id, unit, kind, method,
 *       comparability, referencePeriod, sources}} per metric of {@code metrics.json} whose {@code method} is not
 *       {@code rule}, sorted by id, {@code sources} sorted. Not included (presentation): {@code label},
 *       {@code methodText}, {@code scale} (type, breaks), lenses and colours;</li>
 *   <li>provenance: one line {@code input <source> <asset> <file> <sha256>} per consumed input of
 *       {@code manifest.inputs}, sorted;</li>
 *   <li>licence basis: one line {@code licence <source> } + canonical JSON of {@code {licence, redistribution,
 *       shareAlike}} per distinct source of those inputs, sorted, from {@code sources.yaml} (licence name,
 *       {@code redistribution}, {@code shareAlike}; null when not set).</li>
 * </ol>
 * Canonical JSON: no whitespace, members in the order given, strings with JSON escapes (non-ASCII as is), numbers as
 * plain decimals without trailing zeros ({@code 5000}, {@code 0}, {@code 2886.75}).
 *
 * <p>Not included: {@code manifest.json} itself (release id, title, audience, toolchain), {@code lenses.json},
 * {@code credits.json}, {@code edges/corridors.json}, lake features and the rule metrics:
 * they belong to the view. Definition 2 also excludes Explorer, including its primary municipal observations.
 * Its files are covered by the release inventory.
 */
public final class FactsDigest {

    /** Version of the projection, the first line of the digested text. */
    public static final int VERSION = 2;

    /** Facts files with fixed names (besides {@code lines/*.json} and the non-rule metric files). */
    public static final Set<String> FIXED = Set.of("tiles/index.json", "tiles/country-shares.json",
            "tiles/fragments.json", "admin/units.json", "edges/crossings.json", UnescoFeature.FILE, WonderFeature.FILE);

    /** The licence flags of a source that the digest covers. */
    public record LicenceFlags(String licence, String redistribution, String shareAlike) {

        public static LicenceFlags of(Registry.Source s) {
            return new LicenceFlags(s.licence() == null ? null : s.licence().name(), s.redistribution(),
                    s.shareAlike());
        }
    }

    /**
     * What the digest is computed from.
     *
     * @param files       {@code manifest.files} (path → {@code sha256:<hex>})
     * @param metrics     {@code metrics.json} (array of metric objects)
     * @param grid        {@code manifest.grid}
     * @param inputs      {@code manifest.inputs} (array of {source, asset, file, sha256})
     */
    public record Basis(Map<String, String> files, JsonNode metrics, JsonNode grid, JsonNode inputs) {

        /** The file paths of the non-rule metrics in the catalogue. */
        Set<String> metricFiles() {
            Set<String> paths = new TreeSet<>();
            for (JsonNode x : metrics) {
                if (!isRule(x)) {
                    paths.add("tiles/" + x.path("id").asString() + ".json");
                }
            }
            return paths;
        }
    }

    private FactsDigest() {
    }

    /** The facts files and their {@code sha256:<hex>} hashes, sorted by path. */
    private static Map<String, String> factsFiles(Basis basis) {
        Set<String> metricFiles = basis.metricFiles();
        Map<String, String> out = new TreeMap<>();
        basis.files().forEach((path, hash) -> {
            if (FIXED.contains(path) || metricFiles.contains(path)
                    || (path.startsWith("lines/") && path.endsWith(".json") && path.indexOf('/', 6) < 0)) {
                out.put(path, hash);
            }
        });
        return out;
    }

    /** The licence flags of every source in {@code registry}. */
    public static Function<String, LicenceFlags> licences(Registry registry) {
        Map<String, LicenceFlags> m = new TreeMap<>();
        registry.sources().forEach(s -> m.put(s.id(), LicenceFlags.of(s)));
        return m::get;
    }

    /**
     * The canonical projection (see the class comment) whose sha256 is the digest.
     *
     * @param licences licence flags by source id; a consumed source without flags is an error
     */
    public static String projection(Basis b, Function<String, LicenceFlags> licences) {
        StringBuilder t = new StringBuilder();
        t.append("atlas4x-facts-digest ").append(VERSION).append('\n');
        JsonNode g = b.grid() == null ? Mappers.JSON.missingNode() : b.grid();
        Map<String, Object> grid = new java.util.LinkedHashMap<>();
        for (String k : List.of("id", "crs", "orientation", "widthMeters", "originX", "originY")) {
            grid.put(k, g.get(k));
        }
        t.append("grid ").append(canonical(grid)).append('\n');
        factsFiles(b).forEach((p, h) -> t.append("file ").append(p).append(' ')
                .append(h.startsWith("sha256:") ? h.substring(7) : h).append('\n'));
        Map<String, String> metrics = new TreeMap<>();
        for (JsonNode x : b.metrics()) {
            if (isRule(x)) {
                continue;
            }
            List<String> sources = new ArrayList<>();
            x.path("sources").forEach(s -> sources.add(s.asString()));
            sources.sort(null);
            Map<String, Object> o = new java.util.LinkedHashMap<>();
            for (String k : List.of("id", "unit", "kind", "method", "comparability", "referencePeriod")) {
                o.put(k, x.get(k));
            }
            o.put("sources", sources);
            String id = x.path("id").asString();
            if (metrics.put(id, canonical(o)) != null) {
                throw new IllegalArgumentException("metrics.json lists metric " + id + " twice");
            }
        }
        metrics.values().forEach(m -> t.append("metric ").append(m).append('\n'));
        Set<String> inputs = new TreeSet<>();
        Set<String> sources = new TreeSet<>();
        if (b.inputs() != null) {
            for (JsonNode e : b.inputs()) {
                String source = e.path("source").asString();
                inputs.add("input " + token(source) + " " + token(e.path("asset").asString()) + " "
                        + token(e.path("file").asString()) + " " + token(e.path("sha256").asString()));
                sources.add(source);
            }
        }
        inputs.forEach(l -> t.append(l).append('\n'));
        for (String s : sources) {
            LicenceFlags f = licences.apply(s);
            if (f == null) {
                throw new IllegalArgumentException("input source " + s + " is not in sources.yaml: its licence flags "
                        + "are part of the facts digest");
            }
            Map<String, Object> o = new java.util.LinkedHashMap<>();
            o.put("licence", f.licence());
            o.put("redistribution", f.redistribution());
            o.put("shareAlike", f.shareAlike());
            t.append("licence ").append(token(s)).append(' ').append(canonical(o)).append('\n');
        }
        return t.toString();
    }

    /** The digest {@code sha256:<hex>} of {@link #projection}. */
    public static String of(Basis b, Function<String, LicenceFlags> licences) {
        return "sha256:" + Files2.sha256(projection(b, licences));
    }

    /**
     * The digest of definition 1 (the first hardening, before this one): sha256 over the lines
     * {@code "<path> <hex>\n"} of the facts files only. Releases that recorded it are legacy ({@code atlas verify}).
     */
    public static String version1(Basis b) {
        StringBuilder text = new StringBuilder();
        factsFiles(b).forEach((p, h) -> text.append(p).append(' ')
                .append(h.startsWith("sha256:") ? h.substring(7) : h).append('\n'));
        return "sha256:" + Files2.sha256(text.toString());
    }

    /** The digest of a release directory (manifest.json, metrics.json) with the licence flags of {@code registry}. */
    public static String of(Path releaseDir, Registry registry) throws IOException {
        return of(read(releaseDir), licences(registry));
    }

    /** The facts files and their hashes of a release directory (from its manifest and metrics.json). */
    public static Map<String, String> factsFiles(Path releaseDir) throws IOException {
        return factsFiles(read(releaseDir));
    }

    /** {@code manifest.factsDigest} of a release, or null when the manifest has none. */
    public static String recorded(Path releaseDir) throws IOException {
        JsonNode m = Mappers.JSON.readTree(Files.readString(releaseDir.resolve("manifest.json")));
        return m.path("factsDigest").isString() ? m.path("factsDigest").asString() : null;
    }

    /** The digest basis of a release directory: its manifest ({@code files}, {@code grid}, {@code inputs}) and metrics. */
    public static Basis read(Path dir) throws IOException {
        JsonNode m;
        JsonNode metrics;
        try {
            m = Mappers.JSON.readTree(Files.readString(dir.resolve("manifest.json")));
            metrics = Mappers.JSON.readTree(Files.readString(dir.resolve("metrics.json")));
        } catch (tools.jackson.core.JacksonException e) {
            throw new IOException(dir + ": cannot read manifest.json/metrics.json: " + e.getOriginalMessage(), e);
        }
        if (!metrics.isArray()) {
            throw new IOException(dir + ": metrics.json is not an array");
        }
        Map<String, String> files = new TreeMap<>();
        m.path("files").properties().forEach(e -> files.put(e.getKey(), e.getValue().asString()));
        return new Basis(files, metrics, m.get("grid"), m.get("inputs"));
    }

    private static boolean isRule(JsonNode metric) {
        return "rule".equals(metric.path("method").asString(null));
    }

    /** A token of an {@code input}/{@code licence} line: no whitespace (ids, file names and hashes have none). */
    private static String token(String s) {
        if (s == null || s.isEmpty() || s.chars().anyMatch(Character::isWhitespace)) {
            throw new IllegalArgumentException("manifest.inputs: empty or whitespace in \"" + s + "\"");
        }
        return s;
    }

    // ------------------------------------------------------------------------------------------ canonical JSON

    /** Canonical JSON (see the class comment) of maps, lists, strings, numbers, booleans, nulls and JSON nodes. */
    static String canonical(Object v) {
        StringBuilder b = new StringBuilder();
        canonical(b, v);
        return b.toString();
    }

    private static void canonical(StringBuilder b, Object v) {
        switch (v) {
            case null -> b.append("null");
            case JsonNode n -> node(b, n);
            case String s -> string(b, s);
            case Boolean bo -> b.append(bo);
            case Number n -> b.append(number(new BigDecimal(n.toString())));
            case Map<?, ?> m -> {
                b.append('{');
                int i = 0;
                for (Map.Entry<?, ?> e : m.entrySet()) {
                    if (i++ > 0) {
                        b.append(',');
                    }
                    string(b, String.valueOf(e.getKey()));
                    b.append(':');
                    canonical(b, e.getValue());
                }
                b.append('}');
            }
            case List<?> l -> {
                b.append('[');
                for (int i = 0; i < l.size(); i++) {
                    if (i > 0) {
                        b.append(',');
                    }
                    canonical(b, l.get(i));
                }
                b.append(']');
            }
            default -> throw new IllegalArgumentException("not canonical JSON: " + v.getClass().getName());
        }
    }

    private static void node(StringBuilder b, JsonNode n) {
        if (n.isMissingNode() || n.isNull()) {
            b.append("null");
        } else if (n.isString()) {
            string(b, n.asString());
        } else if (n.isNumber()) {
            b.append(number(n.decimalValue()));
        } else if (n.isBoolean()) {
            b.append(n.asBoolean());
        } else if (n.isArray()) {
            List<Object> l = new ArrayList<>();
            n.forEach(l::add);
            canonical(b, l);
        } else {
            Map<String, Object> m = new java.util.LinkedHashMap<>();
            n.properties().forEach(e -> m.put(e.getKey(), e.getValue()));
            canonical(b, m);
        }
    }

    private static String number(BigDecimal d) {
        BigDecimal s = d.stripTrailingZeros();
        return s.signum() == 0 ? "0" : s.toPlainString();
    }

    private static void string(StringBuilder b, String s) {
        b.append('"');
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"' -> b.append("\\\"");
                case '\\' -> b.append("\\\\");
                case '\n' -> b.append("\\n");
                case '\r' -> b.append("\\r");
                case '\t' -> b.append("\\t");
                default -> {
                    if (c < 0x20) {
                        b.append(String.format("\\u%04x", (int) c));
                    } else {
                        b.append(c);
                    }
                }
            }
        }
        b.append('"');
    }
}
