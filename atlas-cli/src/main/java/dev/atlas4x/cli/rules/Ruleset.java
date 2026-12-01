package dev.atlas4x.cli.rules;

import dev.atlas4x.cli.common.AtlasPaths;
import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.core.rules.CorridorRules;
import dev.atlas4x.core.rules.TerrainClass;
import dev.atlas4x.core.rules.TerrainClassifier;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.stream.Stream;

/**
 * A ruleset: {@code rulesets/<name>/ruleset.yaml} (schema 1), parsed strictly (unknown keys fail). The logic lives in
 * {@code atlas-core} ({@link TerrainClassifier}, {@link CorridorRules}); this class only carries the parameters,
 * category colours and labels, and the sha256 of the file so that {@code atlas publish} can refuse stale derivations.
 *
 * @param id         ruleset id, {@code rules-<semver>} (part of the release id)
 * @param name       {de, en}
 * @param file       the YAML file
 * @param sha256     sha256 of the YAML text
 * @param terrain    terrain thresholds
 * @param corridors  corridor costs
 * @param tertiaryImpassableCost optional cost of a tertiary crossing touching impassable terrain
 * @param lakeMinAreaKm2 optional minimum area for named lake features
 * @param lakeTotalArea apply the threshold to the total area of touching lake fragments of the same name
 * @param terrainCategories  per terrain class code (legend order = {@link TerrainClass} order)
 * @param passableCategories {@code yes}, {@code no}
 * @param yields optional yield rules, keyed by name
 */
public record Ruleset(String id, Map<String, String> name, Path file, String sha256, TerrainClassifier.Params terrain,
        CorridorRules.Params corridors, List<Category> terrainCategories, List<Category> passableCategories,
        Integer tertiaryImpassableCost, Double lakeMinAreaKm2, boolean lakeTotalArea, Map<String, YieldRule> yields) {

    public static final String FILE_NAME = "ruleset.yaml";
    public static final List<String> PASSABLE_CODES = List.of("yes", "no");

    /** A category of a categorical metric: code, colour {@code #rrggbb}, label {de, en}. */
    public record Category(String code, String color, Map<String, String> label) {
    }

    // ------------------------------------------------------------------ YAML model (schema 1)

    record Yaml(Integer schemaVersion, String id, Map<String, String> name, TerrainYaml terrain,
            CorridorsYaml corridors, PassabilityYaml passability, LakesYaml lakes, Map<String, YieldRule> yields) {
    }

    record TerrainYaml(WaterYaml water, GlacierYaml glacier, ValleyYaml valley, MountainsYaml mountains,
            HillsYaml hills, PlainsYaml plains, Map<String, CategoryYaml> categories) {
    }

    record WaterYaml(Double minShare, Double settledLandMinBuiltShare) {
    }

    record GlacierYaml(Double minShare) {
    }

    /** Since rules-0.2.0 optional: broadMinRelief (default minRelief), broadMinSteepShare (0),
     *  narrowMinEnclosingNeighbours (0 = off), enclosingTolerance (0). The defaults are the rules-0.1.0 logic. */
    record ValleyYaml(Double maxFloorElevation, Double minRelief, Double broadMinLowlandShare,
            Double narrowMinLowlandShare, Double narrowMinSteepShare, Double broadMinRelief, Double broadMinSteepShare,
            Integer narrowMinEnclosingNeighbours, Double enclosingTolerance) {
    }

    /** Since rules-0.2.0 optional, both or neither: ruggedMinMeanSlope, ruggedMinMedianElevation (no rugged rule). */
    record MountainsYaml(Double minSteepShare, Double minMedianElevation, Double ruggedMinMeanSlope,
            Double ruggedMinMedianElevation) {
    }

    record HillsYaml(Double minMeanSlope) {
    }

    record PlainsYaml(Double minFlatShare, Double maxMedianElevation) {
    }

    record CategoryYaml(String color, Map<String, String> label) {
    }

    record CorridorsYaml(Map<String, Integer> roadCost, Integer railCost, Integer tertiaryImpassableCost) {
    }

    record LakesYaml(Double minAreaKm2, Boolean totalArea) {
    }

    record PassabilityYaml(Map<String, CategoryYaml> categories) {
    }

    // ------------------------------------------------------------------ loading

    /**
     * Resolves {@code --ruleset}: a directory name under {@code rulesets/} (e.g. {@code default}), or a path to a
     * ruleset directory or YAML file.
     */
    public static Path resolve(AtlasPaths paths, String ruleset) {
        Path named = paths.root().resolve("rulesets").resolve(ruleset);
        Path p = Files.isDirectory(named) || Files.isRegularFile(named) ? named : Path.of(ruleset);
        if (Files.isDirectory(p)) {
            p = p.resolve(FILE_NAME);
        }
        if (!Files.isRegularFile(p)) {
            throw new IllegalArgumentException("ruleset not found: " + ruleset + " (looked for rulesets/" + ruleset
                    + "/" + FILE_NAME + " and " + p + ")");
        }
        return p.toAbsolutePath().normalize();
    }

    /** Loads a ruleset by name or path (see {@link #resolve}). */
    public static Ruleset load(AtlasPaths paths, String ruleset) throws IOException {
        return load(resolve(paths, ruleset));
    }

    /** Finds the ruleset with this id under {@code rulesets/*}{@code /ruleset.yaml}, or null. */
    public static Ruleset findById(AtlasPaths paths, String id) throws IOException {
        Path dir = paths.root().resolve("rulesets");
        if (!Files.isDirectory(dir)) {
            return null;
        }
        List<Path> files;
        try (Stream<Path> s = Files.list(dir)) {
            files = s.map(d -> d.resolve(FILE_NAME)).filter(Files::isRegularFile).sorted().toList();
        }
        for (Path f : files) {
            Ruleset r = load(f);
            if (r.id().equals(id)) {
                return r;
            }
        }
        return null;
    }

    public static Ruleset load(Path file) throws IOException {
        String text = Files.readString(file);
        Yaml y;
        try {
            y = Mappers.YAML_STRICT.readValue(text, Yaml.class);
        } catch (RuntimeException e) {
            throw new IOException(file + ": " + e.getMessage(), e);
        }
        try {
            return parse(y, file, Files2.sha256(text));
        } catch (RuntimeException e) {
            throw new IOException(file + ": " + e.getMessage(), e);
        }
    }

    static Ruleset parse(Yaml y, Path file, String sha256) {
        if (y == null) {
            throw new IllegalArgumentException("empty ruleset");
        }
        if (!Integer.valueOf(1).equals(y.schemaVersion())) {
            throw new IllegalArgumentException("schemaVersion must be 1, not " + y.schemaVersion());
        }
        if (y.id() == null || !y.id().matches("rules-[0-9]+\\.[0-9]+\\.[0-9]+")) {
            throw new IllegalArgumentException("id must be rules-<major>.<minor>.<patch>: " + y.id());
        }
        label(y.name(), "name");
        TerrainYaml t = req(y.terrain(), "terrain");
        WaterYaml w = req(t.water(), "terrain.water");
        ValleyYaml v = req(t.valley(), "terrain.valley");
        MountainsYaml m = req(t.mountains(), "terrain.mountains");
        PlainsYaml pl = req(t.plains(), "terrain.plains");
        if ((m.ruggedMinMeanSlope() == null) != (m.ruggedMinMedianElevation() == null)) {
            throw new IllegalArgumentException(
                    "terrain.mountains.ruggedMinMeanSlope and ruggedMinMedianElevation go together");
        }
        double minRelief = req(v.minRelief(), "terrain.valley.minRelief");
        TerrainClassifier.Params tp = new TerrainClassifier.Params(
                req(w.minShare(), "terrain.water.minShare"),
                req(w.settledLandMinBuiltShare(), "terrain.water.settledLandMinBuiltShare"),
                req(req(t.glacier(), "terrain.glacier").minShare(), "terrain.glacier.minShare"),
                req(v.maxFloorElevation(), "terrain.valley.maxFloorElevation"),
                minRelief,
                req(v.broadMinLowlandShare(), "terrain.valley.broadMinLowlandShare"),
                req(v.narrowMinLowlandShare(), "terrain.valley.narrowMinLowlandShare"),
                req(v.narrowMinSteepShare(), "terrain.valley.narrowMinSteepShare"),
                req(m.minSteepShare(), "terrain.mountains.minSteepShare"),
                req(m.minMedianElevation(), "terrain.mountains.minMedianElevation"),
                req(req(t.hills(), "terrain.hills").minMeanSlope(), "terrain.hills.minMeanSlope"),
                req(pl.minFlatShare(), "terrain.plains.minFlatShare"),
                req(pl.maxMedianElevation(), "terrain.plains.maxMedianElevation"),
                opt(v.broadMinRelief(), minRelief),
                opt(v.broadMinSteepShare(), 0.0),
                v.narrowMinEnclosingNeighbours() == null ? 0 : v.narrowMinEnclosingNeighbours(),
                opt(v.enclosingTolerance(), 0.0),
                opt(m.ruggedMinMeanSlope(), TerrainClassifier.OFF),
                opt(m.ruggedMinMedianElevation(), 0.0));
        CorridorsYaml c = req(y.corridors(), "corridors");
        CorridorRules.Params cp = new CorridorRules.Params(req(c.roadCost(), "corridors.roadCost"),
                req(c.railCost(), "corridors.railCost"));
        Integer passCost = c.tertiaryImpassableCost();
        if (passCost != null && (passCost < 1 || cp.roadCost().containsKey("tertiary"))) {
            throw new IllegalArgumentException("corridors.tertiaryImpassableCost must be positive and requires "
                    + "tertiary to be absent from corridors.roadCost");
        }
        Double lakeMinArea = y.lakes() == null ? null : req(y.lakes().minAreaKm2(), "lakes.minAreaKm2");
        if (lakeMinArea != null && (!Double.isFinite(lakeMinArea) || lakeMinArea <= 0)) {
            throw new IllegalArgumentException("lakes.minAreaKm2 must be finite and positive");
        }
        List<String> terrainCodes = Stream.of(TerrainClass.values()).map(TerrainClass::code).toList();
        List<Category> terrainCats = categories(t.categories(), terrainCodes, "terrain.categories");
        List<Category> passCats = categories(req(y.passability(), "passability").categories(), PASSABLE_CODES,
                "passability.categories");
        Map<String, YieldRule> yields = y.yields() == null ? Map.of() : Map.copyOf(y.yields());
        if (y.yields() != null && !yields.keySet().equals(new java.util.HashSet<>(YieldRule.NAMES))) {
            throw new IllegalArgumentException("yields must have exactly the names " + YieldRule.NAMES);
        }
        return new Ruleset(y.id(), Map.copyOf(y.name()), file, sha256, tp, cp, terrainCats, passCats, passCost,
                lakeMinArea, y.lakes() != null && Boolean.TRUE.equals(y.lakes().totalArea()), yields);
    }

    private static List<Category> categories(Map<String, CategoryYaml> m, List<String> codes, String ctx) {
        req(m, ctx);
        if (!m.keySet().equals(new java.util.HashSet<>(codes))) {
            throw new IllegalArgumentException(ctx + " must have exactly the codes " + codes + ", not " + m.keySet());
        }
        List<Category> out = new ArrayList<>();
        for (String code : codes) {
            CategoryYaml c = m.get(code);
            if (c == null || c.color() == null || !c.color().matches("#[0-9a-f]{6}")) {
                throw new IllegalArgumentException(ctx + "." + code + ".color must be #rrggbb (lower case)");
            }
            label(c.label(), ctx + "." + code + ".label");
            Map<String, String> label = new LinkedHashMap<>();
            label.put("de", c.label().get("de"));
            label.put("en", c.label().get("en"));
            out.add(new Category(code, c.color(), java.util.Collections.unmodifiableMap(label)));
        }
        return List.copyOf(out);
    }

    static void label(Map<String, String> l, String ctx) {
        if (l == null || l.get("de") == null || l.get("en") == null || l.size() != 2) {
            throw new IllegalArgumentException(ctx + " needs exactly {de, en}");
        }
    }

    private static double opt(Double v, double dflt) {
        return v == null ? dflt : v;
    }

    private static <T> T req(T v, String name) {
        return Objects.requireNonNull(v, () -> "missing " + name);
    }

    /** The category with this code. */
    public Category terrainCategory(String code) {
        return terrainCategories.stream().filter(c -> c.code().equals(code)).findFirst().orElseThrow();
    }
}
