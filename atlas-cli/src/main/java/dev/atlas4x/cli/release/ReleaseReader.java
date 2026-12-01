package dev.atlas4x.cli.release;

import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.common.SafeNames;
import dev.atlas4x.cli.country.CountryModule;
import dev.atlas4x.cli.country.CountryModules;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import dev.atlas4x.cli.release.Model.AdminUnit;
import dev.atlas4x.cli.release.Model.Category;
import dev.atlas4x.cli.release.Model.CountryRole;
import dev.atlas4x.cli.release.Model.CountryShares;
import dev.atlas4x.cli.release.Model.Credit;
import dev.atlas4x.cli.release.Model.Fragments;
import dev.atlas4x.cli.release.Model.Label;
import dev.atlas4x.cli.release.Model.Lens;
import dev.atlas4x.cli.release.Model.LineFeature;
import dev.atlas4x.cli.release.Model.LineLayer;
import dev.atlas4x.cli.release.Model.Manifest;
import dev.atlas4x.cli.release.Model.Metric;
import dev.atlas4x.cli.release.Model.ReferenceArea;
import dev.atlas4x.cli.release.Model.Scale;
import dev.atlas4x.core.grid.GridSpec;
import dev.atlas4x.core.grid.HexGrid;
import dev.atlas4x.core.grid.Hex;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import org.locationtech.jts.geom.Envelope;

/**
 * Loads and validates a release directory per docs/release-format.md (format version 1). Only the release files are
 * read: no database, no pipeline.
 *
 * <p>Required: {@code manifest.json}, {@code tiles/index.json}, {@code metrics.json}, {@code lenses.json},
 * {@code credits.json} and one {@code tiles/<metricId>.json} per catalogued metric. Optional files are loaded
 * only when listed in {@code manifest.files}. Problems are reported together in one {@link ReleaseFormatException}.
 */
public final class ReleaseReader {

    /** Format versions this reader understands. */
    public static final Set<Integer> SUPPORTED_FORMAT_VERSIONS = Set.of(1);

    public static final Set<String> STATUS_CODES = Set.of("suppressed", "not_reported", "missing", "outside");
    static final Set<String> KINDS = Set.of("extensive", "intensive", "categorical");
    static final Set<String> METHODS = Set.of("measured", "modelled", "rule");
    static final Set<String> COMPARABILITY = Set.of("EU", "NATIONAL");
    static final Set<String> SCALE_TYPES = Set.of("quantile", "linear", "categorical");
    static final Set<String> PALETTES = Set.of("categorical", "sequential", "diverging");
    static final Set<String> LEVELS = Set.of("country", "state", "district", "municipality", "nuts3");
    private static final Set<String> TILE_ROLES = Set.of("full", "fog");
    private static final Set<String> MUNICIPALITY_STATUSES = Set.of("statutory-city", "town", "market", "municipality");
    private static final Pattern METRIC_ID = Pattern.compile("[a-z0-9]+(\\.[a-z0-9]+)*");
    private static final Pattern LAYER_ID = Pattern.compile("[a-z0-9][a-z0-9_-]*");
    private static final Pattern COLOR = Pattern.compile("#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})");
    private static final Pattern SHA256 = Pattern.compile("sha256:([0-9a-f]{64})");
    private static final Pattern TILE_INDEX = Pattern.compile("0|[1-9][0-9]*");

    private final ObjectMapper mapper = new ObjectMapper();
    private final Path dir;
    private final List<String> errors = new ArrayList<>();
    private final List<String> warnings = new ArrayList<>();
    private final List<String> integrityProblems = new ArrayList<>();

    private ReleaseReader(Path dir) {
        this.dir = dir;
    }

    /** Reads and validates the release in {@code dir}. */
    public static Release read(Path dir) throws ReleaseFormatException {
        return new ReleaseReader(dir.toAbsolutePath().normalize()).load();
    }

    private Release load() throws ReleaseFormatException {
        if (!Files.isDirectory(dir)) {
            throw new ReleaseFormatException(dir, List.of("not a directory"));
        }
        JsonNode manifestNode = readRequired("manifest.json");
        failIfErrors();
        try {
            manifestNode = ReliefInventory.expand(dir, manifestNode);
        } catch (IOException | JacksonException | IllegalArgumentException e) {
            throw new ReleaseFormatException(dir, List.of(e.getMessage()));
        }
        Manifest manifest = manifest(manifestNode);
        failIfErrors(); // an unknown format version makes everything else meaningless

        JsonNode indexNode = readRequired("tiles/index.json");
        JsonNode metricsNode = readRequired("metrics.json");
        JsonNode lensesNode = readRequired("lenses.json");
        failIfErrors();

        String ctx = "tiles/index.json";
        int count = intField(indexNode, "count", ctx);
        int[] q = intArray(indexNode, "q", ctx);
        int[] r = intArray(indexNode, "r", ctx);
        String[] country = stringArray(indexNode, "country", ctx);
        String[] role = stringArray(indexNode, "role", ctx);
        failIfErrors();
        checkLength(ctx, "q", q.length, count);
        checkLength(ctx, "r", r.length, count);
        checkLength(ctx, "country", country.length, count);
        checkLength(ctx, "role", role.length, count);
        failIfErrors();
        Map<Hex, Integer> seen = new HashMap<>();
        for (int i = 0; i < count; i++) {
            if ((country[i] == null) != (role[i] == null)) {
                errors.add(ctx + ": country and role must both be null or both be set at tile " + i);
            } else if (country[i] != null && (!country[i].matches("[A-Z]{2}") || !TILE_ROLES.contains(role[i]))) {
                errors.add(ctx + ": invalid country or role at tile " + i);
            }
            Integer prev = seen.put(new Hex(q[i], r[i]), i);
            if (prev != null) {
                errors.add(ctx + ": tile " + q[i] + "_" + r[i] + " appears twice (indices " + prev + " and " + i + ")");
            }
        }

        List<Metric> metrics = metrics(metricsNode);
        Map<String, MetricValues> values = new LinkedHashMap<>();
        for (Metric m : metrics) {
            MetricValues v = metricValues(m, count);
            if (v != null) {
                values.put(m.id(), v);
            }
        }
        List<Lens> lenses = lenses(lensesNode, metrics);
        if (manifest.defaultLens() != null && lenses.stream().noneMatch(l -> l.id().equals(manifest.defaultLens()))) {
            errors.add("manifest.json: defaultLens '" + manifest.defaultLens() + "' is not in lenses.json");
        }

        CountryShares shares = countryShares(manifest, count);
        Fragments fragments = fragments(manifest, count);
        List<AdminUnit> units = units(manifest, count);
        List<Credit> credits = credits(metrics);
        Map<String, LineLayer> lines = lines(manifest);
        List<LakeFeature> lakes = lakes(manifest, count, values.get("terrain.class"));
        List<LakeShape> lakeShapes = lakeShapes(manifest, q, r, lakes, credits, values.get("terrain.class"));
        List<UnescoFeature> unesco = unesco(manifest, q, r);
        List<WonderFeature> wonders = wonders(manifest, q, r, units, credits, unesco);
        Explorer explorer = null;
        try {
            explorer = new ExplorerReader(manifest.files(), this::readRequired, count).load();
        } catch (IllegalArgumentException e) {
            errors.add(e.getMessage());
        }
        checkManifestFiles(manifest);
        failIfErrors();
        warnings.addAll(integrityProblems);
        return new Release(dir, manifest, q, r, country, role, metrics, values, lenses, shares, units, fragments,
                credits, lines, explorer, lakes, lakeShapes, unesco, wonders, warnings, integrityProblems);
    }

    private void failIfErrors() throws ReleaseFormatException {
        if (!errors.isEmpty()) {
            throw new ReleaseFormatException(dir, errors);
        }
    }

    // ---------------------------------------------------------------- files

    private JsonNode readRequired(String rel) {
        Path p = dir.resolve(rel);
        if (!Files.isRegularFile(p)) {
            errors.add(rel + ": required file is missing");
            return null;
        }
        return parse(rel, p);
    }

    private JsonNode readOptional(Manifest manifest, String rel) {
        if (!manifest.files().containsKey(rel)) {
            return null;
        }
        Path p = dir.resolve(rel);
        return Files.isRegularFile(p) ? parse(rel, p) : null; // Missing listed files are reported by checkManifestFiles.
    }

    private JsonNode parse(String rel, Path p) {
        try {
            JsonNode n = mapper.readTree(p);
            if (n == null || n.isMissingNode()) {
                errors.add(rel + ": file is empty");
                return null;
            }
            return n;
        } catch (JacksonException e) {
            String where = e.getLocation() != null ? " (line " + e.getLocation().getLineNr() + ")" : "";
            errors.add(rel + ": invalid JSON: " + e.getOriginalMessage() + where);
        }
        return null;
    }

    // ---------------------------------------------------------------- manifest

    private Manifest manifest(JsonNode n) {
        String ctx = "manifest.json";
        if (!n.isObject()) {
            errors.add(ctx + ": must be a JSON object");
            return null;
        }
        JsonNode fv = n.get("formatVersion");
        if (fv == null || !fv.canConvertToInt() || !fv.isIntegralNumber()) {
            errors.add(ctx + ": formatVersion must be an integer");
            return null;
        }
        int formatVersion = fv.intValue();
        if (!SUPPORTED_FORMAT_VERSIONS.contains(formatVersion)) {
            errors.add(ctx + ": unsupported formatVersion " + formatVersion + " (this atlas reads formatVersion "
                    + SUPPORTED_FORMAT_VERSIONS.stream().sorted().map(String::valueOf).toList() + ")");
            return null;
        }
        String releaseId = requiredText(n, "releaseId", ctx);
        Label title = label(n, "title", ctx, true);
        String gridId = null;
        JsonNode grid = n.get("grid");
        if (grid == null || !grid.isObject()) {
            errors.add(ctx + ": grid must be an object");
        } else {
            gridId = requiredText(grid, "id", ctx + " grid");
            if (gridId != null && !gridId.equals(GridSpec.EU3035_HEX5K_V1.id())) {
                errors.add(ctx + ": grid.id '" + gridId + "' is not supported (expected '"
                        + GridSpec.EU3035_HEX5K_V1.id() + "')");
            }
            var spec = GridSpec.EU3035_HEX5K_V1;
            if (!GridSpec.EU3035_CRS.equals(grid.path("crs").asString(null))) {
                errors.add(ctx + ": grid.crs must be " + GridSpec.EU3035_CRS);
            }
            if (!"pointy".equals(grid.path("orientation").asString(null))
                    || !numberEquals(grid.path("widthMeters"), spec.widthMeters())
                    || !numberEquals(grid.path("originX"), spec.originX())
                    || !numberEquals(grid.path("originY"), spec.originY())) {
                errors.add(ctx + ": grid orientation, width and origin must match " + spec.id());
            }
        }
        double[] bbox = doubleArray(n, "bbox", ctx);
        if (bbox != null && (bbox.length != 4 || bbox[0] >= bbox[2] || bbox[1] >= bbox[3])) {
            errors.add(ctx + ": bbox must be [minX, minY, maxX, maxY] with min < max");
        }
        List<CountryRole> countries = new ArrayList<>();
        JsonNode cs = n.get("countries");
        if (cs != null && cs.isArray()) {
            for (JsonNode c : cs) {
                countries.add(new CountryRole(requiredText(c, "iso", ctx + " countries"),
                        requiredText(c, "role", ctx + " countries")));
            }
        } else if (cs != null || n.path("extensions").has("mapView")) {
            errors.add(ctx + ": countries must be an array");
        }
        Map<String, String> files = new TreeMap<>();
        JsonNode fs = n.get("files");
        if (fs != null && fs.isObject()) {
            fs.properties().forEach(e -> files.put(e.getKey(),
                    e.getValue().isString() ? e.getValue().stringValue() : ""));
        } else {
            integrityProblems.add("manifest.json: files must be an object of SHA-256 hashes");
        }
        return new Manifest(formatVersion, releaseId, title, gridId, optionalText(n, "facts", ctx),
                optionalText(n, "ruleset", ctx), optionalText(n, "audience", ctx), bbox, countries,
                requiredText(n, "defaultLens", ctx), files);
    }

    private static boolean numberEquals(JsonNode n, double value) {
        return n.isNumber() && n.doubleValue() == value;
    }

    private void checkManifestFiles(Manifest m) {
        for (Map.Entry<String, String> e : m.files().entrySet()) {
            String rel = e.getKey();
            Path p;
            try {
                if ("manifest.json".equals(rel)) {
                    throw new IllegalArgumentException("manifest.json cannot list itself");
                }
                p = SafeNames.within(dir, rel);
            } catch (IllegalArgumentException ex) {
                errors.add("manifest.json: invalid files entry '" + rel + "': " + ex.getMessage());
                continue;
            }
            if (!Files.isRegularFile(p)) {
                errors.add("manifest.json: listed file '" + rel + "' is missing");
                continue;
            }
            var mt = SHA256.matcher(e.getValue());
            if (!mt.matches()) {
                integrityProblems.add("manifest.json: hash of '" + rel + "' is not 'sha256:<64 hex>', not verified");
                continue;
            }
            try {
                String actual = Files2.sha256(p);
                if (!mt.group(1).equals(actual)) {
                    integrityProblems.add("manifest.json: sha256 mismatch for '" + rel + "' (manifest " + mt.group(1)
                            + ", file " + actual + ")");
                }
            } catch (IOException ex) {
                integrityProblems.add("manifest.json: unreadable file '" + rel + "': " + ex.getMessage());
            }
        }
    }

    // ---------------------------------------------------------------- metrics and lenses

    private List<Metric> metrics(JsonNode n) {
        String ctx = "metrics.json";
        List<Metric> out = new ArrayList<>();
        if (!n.isArray()) {
            errors.add(ctx + ": must be a JSON array");
            return out;
        }
        Set<String> ids = new HashSet<>();
        int i = 0;
        for (JsonNode m : n) {
            String c = ctx + "[" + i++ + "]";
            String id = requiredText(m, "id", c);
            if (id == null) {
                continue;
            }
            c = ctx + " metric '" + id + "'";
            if (!METRIC_ID.matcher(id).matches()) {
                errors.add(c + ": id must be dotted lowercase (for example pop.total)");
                continue;
            }
            if (!ids.add(id)) {
                errors.add(c + ": duplicate id");
                continue;
            }
            String kind = enumText(m, "kind", c, KINDS, true);
            String method = enumText(m, "method", c, METHODS, false);
            String comparability = enumText(m, "comparability", c, COMPARABILITY, false);
            List<String> sources = new ArrayList<>();
            JsonNode s = m.get("sources");
            if (s != null && s.isArray() && s.valueStream().allMatch(JsonNode::isString)) {
                s.forEach(x -> sources.add(x.stringValue()));
            } else {
                errors.add(c + ": sources must be an array of source IDs");
            }
            Scale scale = scale(m.get("scale"), c, "categorical".equals(kind));
            out.add(new Metric(id, label(m, "label", c, true), optionalText(m, "unit", c), kind, comparability, method,
                    label(m, "methodText", c, true), optionalText(m, "referencePeriod", c),
                    referenceAreas(m.get("referencePeriodByArea"), c), List.copyOf(sources), scale));
        }
        return out;
    }

    private List<ReferenceArea> referenceAreas(JsonNode areas, String ctx) {
        if (areas == null) {
            return List.of();
        }
        String c = ctx + " referencePeriodByArea";
        if (!areas.isArray() || areas.isEmpty()) {
            errors.add(c + ": must be a non-empty array");
            return List.of();
        }
        List<ReferenceArea> out = new ArrayList<>();
        for (JsonNode area : areas) {
            String scope = enumText(area, "scope", c, Set.of("full", "fog"), true);
            String iso = requiredText(area, "iso", c);
            String date = requiredText(area, "date", c);
            if (iso != null && !iso.matches("[A-Z]{2}")) {
                errors.add(c + ": iso must be a two-letter uppercase country code");
            }
            if (date != null) {
                try {
                    if (!date.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}")) {
                        errors.add(c + ": date must be YYYY-MM-DD");
                    } else {
                        out.add(new ReferenceArea(scope, iso, LocalDate.parse(date)));
                    }
                } catch (DateTimeParseException e) {
                    errors.add(c + ": invalid calendar date " + date);
                }
            }
        }
        return List.copyOf(out);
    }

    private Scale scale(JsonNode s, String ctx, boolean categorical) {
        if (s == null || !s.isObject()) {
            errors.add(ctx + ": scale must be an object (categorical metrics need scale.categories)");
            return new Scale(categorical ? "categorical" : "linear", new double[0], List.of());
        }
        String c = ctx + " scale";
        String type = enumText(s, "type", c, SCALE_TYPES, true);
        double[] breaks = new double[0];
        if (s.has("breaks") && !s.get("breaks").isNull()) {
            double[] b = doubleArray(s, "breaks", c);
            if (b != null) {
                for (int i = 1; i < b.length; i++) {
                    if (!(b[i] > b[i - 1])) {
                        errors.add(c + ": breaks must be strictly increasing");
                        break;
                    }
                }
                breaks = b;
            }
        }
        List<Category> categories = new ArrayList<>();
        JsonNode cats = s.get("categories");
        if (cats != null && cats.isArray()) {
            Set<String> codes = new HashSet<>();
            for (JsonNode cat : cats) {
                String code = requiredText(cat, "code", c + " category");
                String color = requiredText(cat, "color", c + " category '" + code + "'");
                if (code == null || color == null) {
                    continue;
                }
                if (!codes.add(code)) {
                    errors.add(c + ": duplicate category code '" + code + "'");
                }
                if (!COLOR.matcher(color).matches()) {
                    errors.add(c + " category '" + code + "': color '" + color + "' is not #rrggbb");
                    continue;
                }
                Label l = label(cat, "label", c + " category '" + code + "'", true);
                categories.add(new Category(code, l != null ? l : Label.of(code), parseColor(color)));
            }
        }
        if (categorical && categories.isEmpty()) {
            errors.add(ctx + ": a categorical metric needs scale.categories");
        }
        if (categorical && type != null && !"categorical".equals(type)) {
            errors.add(ctx + ": kind categorical needs scale.type categorical, not " + type);
        }
        return new Scale(type, breaks, List.copyOf(categories));
    }

    static int parseColor(String color) {
        String hex = color.substring(1);
        if (hex.length() == 3) {
            hex = "" + hex.charAt(0) + hex.charAt(0) + hex.charAt(1) + hex.charAt(1) + hex.charAt(2) + hex.charAt(2);
        }
        return Integer.parseInt(hex, 16);
    }

    private MetricValues metricValues(Metric m, int count) {
        String rel = "tiles/" + m.id() + ".json";
        JsonNode n = readRequired(rel);
        if (n == null) {
            return null;
        }
        if (!n.isObject()) {
            errors.add(rel + ": must be a JSON object");
            return null;
        }
        String metric = requiredText(n, "metric", rel);
        if (metric != null && !metric.equals(m.id())) {
            errors.add(rel + ": field metric is '" + metric + "', expected '" + m.id() + "'");
        }
        JsonNode vs = n.get("values");
        if (vs == null || !vs.isArray()) {
            errors.add(rel + ": values must be an array");
            return null;
        }
        if (vs.size() != count) {
            errors.add(rel + ": values has " + vs.size() + " entries, tiles/index.json has " + count + " tiles");
            return null;
        }
        Map<Integer, String> status = new TreeMap<>();
        JsonNode st = n.get("status");
        if (st != null && !st.isNull()) {
            if (!st.isObject()) {
                errors.add(rel + ": status must be an object keyed by tile index");
            } else {
                st.properties().forEach(e -> {
                    if (!TILE_INDEX.matcher(e.getKey()).matches()) {
                        errors.add(rel + ": status key '" + e.getKey() + "' is not a tile index");
                        return;
                    }
                    int idx;
                    try {
                        idx = Integer.parseInt(e.getKey());
                    } catch (NumberFormatException ex) {
                        errors.add(rel + ": status key '" + e.getKey() + "' is not a tile index");
                        return;
                    }
                    if (idx >= count) {
                        errors.add(rel + ": status key " + idx + " is outside 0.." + (count - 1));
                        return;
                    }
                    JsonNode code = e.getValue();
                    String text = code.isString() ? code.stringValue() : null;
                    if (text == null || !STATUS_CODES.contains(text)) {
                        errors.add(rel + ": status '" + (text != null ? text : code) + "' of tile " + idx
                                + " is not one of " + sorted(STATUS_CODES));
                        return;
                    }
                    status.put(idx, text);
                });
            }
        }
        if (m.categorical()) {
            String[] codes = new String[count];
            for (int i = 0; i < count; i++) {
                JsonNode v = vs.get(i);
                if (v.isNull()) {
                    continue;
                }
                if (!v.isString()) {
                    errors.add(rel + ": value " + i + " must be a category code (string) or null, got " + v);
                    return null;
                }
                codes[i] = v.stringValue();
                if (m.scale().category(codes[i]) == null) {
                    errors.add(rel + ": value " + i + " '" + codes[i] + "' is not a category of " + m.id());
                    return null;
                }
            }
            return MetricValues.categorical(m.id(), codes, status);
        }
        double[] numbers = new double[count];
        boolean[] present = new boolean[count];
        for (int i = 0; i < count; i++) {
            JsonNode v = vs.get(i);
            if (v.isNull()) {
                continue;
            }
            if (!v.isNumber() || !Double.isFinite(v.doubleValue())) {
                errors.add(rel + ": value " + i + " must be a finite number or null, got " + v);
                return null;
            }
            numbers[i] = v.doubleValue();
            present[i] = true;
        }
        for (int idx : status.keySet()) {
            if (present[idx]) {
                warnings.add(rel + ": tile " + idx + " has a value and status '" + status.get(idx) + "'");
            }
        }
        return MetricValues.numeric(m.id(), numbers, present, status);
    }

    private List<Lens> lenses(JsonNode n, List<Metric> metrics) {
        String ctx = "lenses.json";
        List<Lens> out = new ArrayList<>();
        if (!n.isArray()) {
            errors.add(ctx + ": must be a JSON array");
            return out;
        }
        Set<String> metricIds = new HashSet<>();
        metrics.forEach(m -> metricIds.add(m.id()));
        Set<String> ids = new HashSet<>();
        int i = 0;
        for (JsonNode l : n) {
            String c = ctx + "[" + i++ + "]";
            String id = requiredText(l, "id", c);
            if (id == null) {
                continue;
            }
            c = ctx + " lens '" + id + "'";
            if (!ids.add(id)) {
                errors.add(c + ": duplicate id");
            }
            String metric = requiredText(l, "metric", c);
            if (metric != null && !metricIds.contains(metric)) {
                errors.add(c + ": unknown metric '" + metric + "' (not in metrics.json)");
            }
            String palette = enumText(l, "palette", c, PALETTES, true);
            String perCapitaOf = optionalText(l, "perCapitaOf", c);
            Metric m = metrics.stream().filter(x -> x.id().equals(metric)).findFirst().orElse(null);
            if (perCapitaOf != null) {
                Metric denominator = metrics.stream().filter(x -> x.id().equals(perCapitaOf)).findFirst().orElse(null);
                if (denominator == null) {
                    errors.add(c + ": perCapitaOf refers to unknown metric '" + perCapitaOf + "'");
                } else if (denominator.categorical() || (m != null && m.categorical())) {
                    errors.add(c + ": per-capita lenses require two numeric metrics");
                }
            }
            if (m != null && palette != null && m.categorical() != "categorical".equals(palette)) {
                errors.add(c + ": palette '" + palette + "' does not fit " + m.kind() + " metric '" + metric + "'");
            }
            out.add(new Lens(id, label(l, "label", c, true), metric, palette, perCapitaOf));
        }
        return out;
    }

    // ---------------------------------------------------------------- optional files

    private List<LakeFeature> lakes(Manifest manifest, int count, MetricValues terrain) {
        String path = LakeFeature.path(manifest.files());
        JsonNode data = readOptional(manifest, path);
        if (data == null) {
            return List.of();
        }
        if (!data.isArray() || terrain == null || !terrain.categorical() || terrain.size() != count) {
            errors.add(path + ": expected an array of lake features and a terrain.class metric");
            return List.of();
        }
        List<LakeFeature> features = new ArrayList<>();
        Map<Integer, Set<String>> names = new HashMap<>();
        for (int i = 0; i < data.size(); i++) {
            JsonNode row = data.get(i);
            String ctx = path + "[" + i + "]";
            int tile = intField(row, "tile", ctx);
            String name = requiredText(row, "name", ctx);
            JsonNode area = row.path("areaKm2");
            if (tile < 0 || tile >= count || terrain.code(tile) == null || "water".equals(terrain.code(tile))
                    || name == null || name.isBlank() || !area.isNumber() || !Double.isFinite(area.asDouble())
                    || area.asDouble() <= 0) {
                errors.add(ctx + ": expected a classified land tile, a lake name and positive areaKm2");
            } else if (!names.computeIfAbsent(tile, ignored -> new HashSet<>()).add(name)) {
                errors.add(ctx + ": duplicate lake name on tile " + tile);
            } else {
                features.add(new LakeFeature(tile, name, area.decimalValue()));
            }
        }
        return features;
    }

    private List<LakeShape> lakeShapes(Manifest manifest, int[] q, int[] r, List<LakeFeature> lakes,
            List<Credit> credits, MetricValues terrain) {
        String path = LakeShape.FILE;
        if (manifest.files().containsKey(LakeOverview.FILE) && !manifest.files().containsKey(path)) {
            errors.add(LakeOverview.FILE + " requires " + path);
        }
        if (!manifest.files().containsKey(path)) {
            return List.of();
        }
        try {
            if (!manifest.files().containsKey(LakeFeature.FILE) || credits.stream().noneMatch(c -> "osm".equals(c.source())
                    && c.licence() != null && c.licence().contains("ODbL"))) {
                throw new IllegalArgumentException("requires " + LakeFeature.FILE + " and the OSM ODbL credit");
            }
            if (terrain == null || !terrain.categorical() || terrain.size() != q.length) {
                throw new IllegalArgumentException("requires the categorical terrain.class metric");
            }
            if (Files.size(dir.resolve(path)) > LakeShape.MAX_BYTES) {
                throw new IllegalArgumentException("exceeds 2 MiB");
            }
            JsonNode data = readRequired(path);
            if (data != null) {
                Envelope extent = new Envelope();
                var grid = HexGrid.eu3035();
                for (int i = 0; i < q.length; i++) {
                    grid.vertices(new Hex(q[i], r[i])).forEach(p -> extent.expandToInclude(p.x(), p.y()));
                }
                var shapes = LakeShape.read(data, lakes.stream().map(LakeFeature::name).collect(Collectors.toSet()), extent,
                        terrain);
                if (manifest.files().containsKey(LakeOverview.FILE)) {
                    if (Files.size(dir.resolve(LakeOverview.FILE)) > LakeShape.MAX_BYTES
                            || !LakeOverview.from(data).equals(readRequired(LakeOverview.FILE))) {
                        throw new IllegalArgumentException("overview or hit-test rings differ from canonical shorelines");
                    }
                }
                return shapes;
            }
        } catch (IOException | IllegalArgumentException | ArithmeticException e) {
            errors.add(path + ": " + e.getMessage());
        }
        return List.of();
    }

    private List<UnescoFeature> unesco(Manifest manifest, int[] q, int[] r) {
        String path = UnescoFeature.FILE;
        JsonNode data = readOptional(manifest, path);
        if (data == null) {
            return List.of();
        }
        if (!data.isArray()) {
            errors.add(path + ": expected an array of UNESCO features");
            return List.of();
        }
        List<UnescoFeature> features = new ArrayList<>();
        Set<String> ids = new HashSet<>();
        Set<String> qids = new HashSet<>();
        HexGrid grid = HexGrid.eu3035();
        for (int i = 0; i < data.size(); i++) {
            var row = data.get(i);
            String ctx = path + "[" + i + "]";
            String id = requiredText(row, "id", ctx);
            String qid = requiredText(row, "qid", ctx);
            Label name = label(row, "name", ctx, true);
            int tile = intField(row, "tile", ctx);
            double x = row.path("x").asDouble(Double.NaN);
            double y = row.path("y").asDouble(Double.NaN);
            if (id == null || !id.matches("[0-9]+[a-z]*(-[0-9]{3})?") || !ids.add(id)
                    || qid == null || !qid.matches("Q[1-9][0-9]*") || !qids.add(qid)
                    || tile < 0 || tile >= q.length || name == null || name.de().isBlank() || name.en().isBlank()
                    || !row.path("x").isNumber() || !row.path("y").isNumber()
                    || !pointInTile(grid, x, y, new Hex(q[tile], r[tile]))) {
                errors.add(ctx + ": expected unique UNESCO and Wikidata ids, a name and a point in the tile");
            } else {
                features.add(new UnescoFeature(id, qid, tile, name, x, y));
            }
        }
        return features;
    }

    private List<WonderFeature> wonders(Manifest manifest, int[] q, int[] r, List<AdminUnit> units,
            List<Credit> credits, List<UnescoFeature> unesco) {
        String path = WonderFeature.FILE;
        JsonNode data = readOptional(manifest, path);
        if (data == null) return List.of();
        if (!data.isArray() || data.isEmpty()) {
            errors.add(path + ": expected a nonempty array");
            return List.of();
        }
        Set<String> credited = new HashSet<>();
        credits.forEach(c -> credited.add(c.source()));
        var wonderCountries = CountryModules.all().stream().filter(CountryModule::supportsWonders)
                .map(CountryModule::iso).collect(java.util.stream.Collectors.toSet());
        Set<String> municipalities = new HashSet<>();
        units.stream().filter(u -> "municipality".equals(u.level()) && wonderCountries.contains(u.iso()))
                .forEach(u -> municipalities.add(u.id()));
        Map<String, UnescoFeature> heritage = new HashMap<>();
        unesco.forEach(site -> heritage.put(site.id(), site));
        Set<String> seenHeritage = new HashSet<>();
        List<WonderFeature> out = new ArrayList<>();
        HexGrid grid = HexGrid.eu3035();
        String last = "";
        for (int i = 0; i < data.size(); i++) {
            JsonNode row = data.get(i);
            try {
                WonderFeature feature = mapper.treeToValue(row, WonderFeature.class);
                var stat = feature.statistic();
                String kind = feature.kind();
                boolean curated = "curated".equals(kind);
                boolean serial = "unesco".equals(kind);
                boolean valid = feature.id().matches("[a-z][a-z0-9-]+") && feature.id().compareTo(last) > 0
                        && Set.of("peak", "lake", "glacier", "park", "unesco", "curated").contains(kind)
                        && hasLabel(feature.name()) && !feature.sources().isEmpty()
                        && credited.containsAll(feature.sources()) && !feature.sites().isEmpty()
                        && (serial || feature.sites().size() == 1)
                        && (curated ? stat == null && hasLabel(feature.reason())
                                : stat != null && row.path("statistic").path("value").isNumber()
                                && stat.value().signum() > 0 && hasLabel(stat.name()) && hasLabel(stat.method())
                                && hasLabel(stat.resolution()) && String.valueOf(stat.unit()).equals(switch (kind) {
                                    case "peak" -> "m";
                                    case "unesco" -> "sites";
                                    default -> "km²";
                                }));
                Set<String> siteIds = new HashSet<>();
                for (int j = 0; j < feature.sites().size(); j++) {
                    var site = feature.sites().get(j);
                    JsonNode raw = row.path("sites").get(j);
                    int tile = site.tile();
                    valid &= site.id().matches("[a-z0-9][a-z0-9-]+") && siteIds.add(site.id())
                            && (site.qid() == null ? !curated && !serial : site.qid().matches("Q[1-9][0-9]*"))
                            && hasLabel(site.name()) && tile >= 0 && tile < q.length
                            && raw.path("tile").isIntegralNumber() && raw.path("x").isNumber()
                            && raw.path("y").isNumber() && pointInTile(grid, site.x(), site.y(), new Hex(q[tile], r[tile]))
                            && !site.municipalities().isEmpty() && municipalities.containsAll(site.municipalities())
                            && new HashSet<>(site.municipalities()).size() == site.municipalities().size();
                    if (serial) {
                        UnescoFeature component = heritage.get(site.id());
                        valid &= component != null && seenHeritage.add(site.id()) && site.qid().equals(component.qid())
                                && site.name().equals(component.name()) && tile == component.tile()
                                && site.x() == component.x() && site.y() == component.y()
                                && feature.id().equals("unesco-" + site.id().split("-")[0]);
                    }
                }
                if (serial) valid &= stat.value().compareTo(java.math.BigDecimal.valueOf(feature.sites().size())) == 0;
                if (!valid) throw new IllegalArgumentException("invalid feature fields");
                out.add(feature);
                last = feature.id();
            } catch (RuntimeException e) {
                errors.add(path + "[" + i + "]: invalid wonder, statistic, source or marker");
            }
        }
        if (!seenHeritage.equals(heritage.keySet())) {
            errors.add(path + ": UNESCO properties must cover all published components");
        }
        return out;
    }

    private static boolean hasLabel(Label label) {
        return label != null && label.de() != null && !label.de().isBlank()
                && label.en() != null && !label.en().isBlank();
    }

    private static boolean pointInTile(HexGrid grid, double x, double y, Hex tile) {
        try {
            return tile.equals(grid.hexAt(x, y));
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    private CountryShares countryShares(Manifest manifest, int count) {
        String rel = "tiles/country-shares.json";
        JsonNode n = readOptional(manifest, rel);
        if (n == null) {
            return CountryShares.EMPTY;
        }
        int[] tile = intArray(n, "tile", rel);
        String[] iso = stringArray(n, "iso", rel);
        double[] share = doubleArray(n, "share", rel);
        if (tile == null || iso == null || share == null) {
            return CountryShares.EMPTY;
        }
        checkLength(rel, "iso", iso.length, tile.length);
        checkLength(rel, "share", share.length, tile.length);
        checkTileRefs(rel, tile, count);
        double[] sum = new double[count];
        for (int i = 0; i < iso.length; i++) {
            if (iso[i] == null) {
                errors.add(rel + ": iso " + i + " must be a string");
            }
        }
        for (int i = 0; i < Math.min(tile.length, share.length); i++) {
            if (!(share[i] > 0 && share[i] <= 1)) {
                errors.add(rel + ": share " + i + " = " + share[i] + " is not in (0, 1]");
            } else if (tile[i] >= 0 && tile[i] < count) {
                sum[tile[i]] += share[i];
            }
        }
        for (int t = 0; t < count; t++) {
            if (sum[t] > 1 + 1e-6) {
                errors.add(rel + ": shares of tile " + t + " sum to " + sum[t] + " > 1");
            }
        }
        return new CountryShares(tile, iso, share);
    }

    private Fragments fragments(Manifest manifest, int count) {
        String rel = "tiles/fragments.json";
        JsonNode n = readOptional(manifest, rel);
        if (n == null) {
            return Fragments.EMPTY;
        }
        int[] tile = intArray(n, "tile", rel);
        String[] unit = stringArray(n, "unit", rel);
        double[] area = doubleArray(n, "areaShare", rel);
        double[] pop = doubleArray(n, "popWeight", rel);
        if (tile == null || unit == null || area == null || pop == null) {
            return Fragments.EMPTY;
        }
        checkLength(rel, "unit", unit.length, tile.length);
        checkLength(rel, "areaShare", area.length, tile.length);
        checkLength(rel, "popWeight", pop.length, tile.length);
        checkTileRefs(rel, tile, count);
        double[] persons = null;
        JsonNode pc = n.get("pop");
        if (pc != null) {
            if (!pc.isArray() || pc.size() != tile.length) {
                errors.add(rel + ": pop must be an array of " + tile.length + " numbers or nulls");
            } else {
                persons = new double[tile.length];
                for (int i = 0; i < tile.length; i++) {
                    JsonNode x = pc.get(i);
                    if (x.isNull()) {
                        persons[i] = Double.NaN;
                    } else if (x.isNumber() && x.doubleValue() >= 0) {
                        persons[i] = x.doubleValue();
                    } else {
                        errors.add(rel + ": pop[" + i + "] must be a non-negative number or null");
                        break;
                    }
                }
            }
        }
        return new Fragments(tile, unit, area, pop, persons);
    }

    private List<AdminUnit> units(Manifest manifest, int count) {
        String rel = "admin/units.json";
        JsonNode n = readOptional(manifest, rel);
        List<AdminUnit> out = new ArrayList<>();
        if (n == null) {
            return out;
        }
        if (!n.isArray()) {
            errors.add(rel + ": must be a JSON array");
            return out;
        }
        int i = 0;
        for (JsonNode u : n) {
            String c = rel + "[" + i++ + "]";
            String id = requiredText(u, "id", c);
            String name = requiredText(u, "name", c);
            String level = enumText(u, "level", c, LEVELS, true);
            String status = enumText(u, "status", c, MUNICIPALITY_STATUSES, false);
            if (status != null && !"municipality".equals(level)) {
                errors.add(c + ": status requires level municipality");
            }
            List<String> parents = new ArrayList<>();
            JsonNode ps = u.get("parents");
            if (ps != null && ps.isArray()) {
                ps.forEach(p -> parents.add(p.asString()));
            }
            dev.atlas4x.core.grid.Point centroid = null;
            JsonNode ce = u.get("centroid");
            if (ce != null && !ce.isNull()) {
                if (ce.isArray() && ce.size() == 2 && ce.get(0).isNumber() && ce.get(1).isNumber()
                        && Double.isFinite(ce.get(0).doubleValue()) && Double.isFinite(ce.get(1).doubleValue())) {
                    centroid = new dev.atlas4x.core.grid.Point(ce.get(0).doubleValue(), ce.get(1).doubleValue());
                } else {
                    errors.add(c + ": centroid must be [x, y]");
                }
            }
            Integer tile = null;
            JsonNode t = u.get("tile");
            if (t != null && !t.isNull()) {
                if (!t.isIntegralNumber() || t.intValue() < 0 || t.intValue() >= count) {
                    errors.add(c + ": tile " + t + " is not a tile index in 0.." + (count - 1));
                } else {
                    tile = t.intValue();
                }
            }
            if (id != null && name != null) {
                out.add(new AdminUnit(id, optionalText(u, "iso", c), level, optionalText(u, "code", c), name,
                        List.copyOf(parents), centroid, tile, status));
            }
        }
        return out;
    }

    private List<Credit> credits(List<Metric> metrics) {
        String rel = "credits.json";
        JsonNode n = readRequired(rel);
        List<Credit> out = new ArrayList<>();
        if (n == null) {
            return out;
        }
        if (!n.isArray()) {
            errors.add(rel + ": must be a JSON array");
            return out;
        }
        int i = 0;
        for (JsonNode c : n) {
            String ctx = rel + "[" + i++ + "]";
            String source = requiredText(c, "source", ctx);
            if (source != null) {
                out.add(new Credit(source, optionalText(c, "name", ctx), optionalText(c, "licence", ctx),
                        optionalText(c, "attribution", ctx), optionalText(c, "url", ctx),
                        creditNotices(c.path("notices"), ctx)));
            }
        }
        Set<String> known = new HashSet<>();
        out.forEach(c -> known.add(c.source()));
        for (Metric m : metrics) {
            for (String s : m.sources()) {
                if (!known.contains(s)) {
                    errors.add("credits.json: source '" + s + "' of metric '" + m.id() + "' has no credit entry");
                }
            }
        }
        return out;
    }

    private List<String> creditNotices(JsonNode notices, String ctx) {
        List<String> out = new ArrayList<>();
        if (!notices.isMissingNode() && !notices.isNull()) {
            if (!notices.isArray()) {
                errors.add(ctx + ": notices must be an array");
            } else {
                for (JsonNode notice : notices) {
                    if (notice.isString() && !notice.asString().isBlank()) {
                        out.add(notice.asString());
                    } else {
                        errors.add(ctx + ": notices must contain non-empty strings");
                    }
                }
            }
        }
        return List.copyOf(out);
    }

    private Map<String, LineLayer> lines(Manifest manifest) {
        Map<String, LineLayer> out = new TreeMap<>();
        String prefix = "lines/";
        for (String rel : manifest.files().keySet()) {
            if (!rel.startsWith(prefix) || !rel.endsWith(".json") || rel.indexOf('/', prefix.length()) != -1) {
                continue;
            }
            String name = rel.substring(prefix.length(), rel.length() - ".json".length());
            if (!LAYER_ID.matcher(name).matches()) {
                errors.add(rel + ": layer file name must be lowercase kebab-case");
                continue;
            }
            JsonNode n = readOptional(manifest, rel);
            if (n == null) {
                continue;
            }
            String layer = requiredText(n, "layer", rel);
            if (layer != null && !layer.equals(name)) {
                errors.add(rel + ": field layer is '" + layer + "', expected '" + name + "'");
            }
            JsonNode fs = n.get("features");
            if (fs == null || !fs.isArray()) {
                errors.add(rel + ": features must be an array");
                continue;
            }
            List<LineFeature> features = new ArrayList<>();
            int i = 0;
            for (JsonNode f : fs) {
                String c = rel + " feature " + i++;
                JsonNode coords = f.get("coords");
                if (coords == null || !coords.isArray() || coords.size() < 2) {
                    errors.add(c + ": coords must be an array of at least 2 [x, y] points");
                    continue;
                }
                double[] xy = new double[coords.size() * 2];
                boolean ok = true;
                for (int k = 0; k < coords.size(); k++) {
                    JsonNode pt = coords.get(k);
                    if (!pt.isArray() || pt.size() != 2 || !pt.get(0).isNumber() || !pt.get(1).isNumber()) {
                        errors.add(c + ": point " + k + " is not [x, y]");
                        ok = false;
                        break;
                    }
                    xy[2 * k] = pt.get(0).doubleValue();
                    xy[2 * k + 1] = pt.get(1).doubleValue();
                    if (!Double.isFinite(xy[2 * k]) || !Double.isFinite(xy[2 * k + 1])) {
                        errors.add(c + ": point " + k + " is not finite");
                        ok = false;
                        break;
                    }
                }
                JsonNode cls = f.get("class");
                if (cls == null || !cls.isIntegralNumber() || !cls.canConvertToInt() || cls.intValue() < 1) {
                    errors.add(c + ": class must be a positive integer");
                } else if (ok) {
                    features.add(new LineFeature(optionalText(f, "name", c), cls.intValue(), xy));
                }
            }
            out.put(name, new LineLayer(name, List.copyOf(features)));
        }
        return out;
    }

    // ---------------------------------------------------------------- helpers

    private void checkLength(String ctx, String field, int actual, int expected) {
        if (actual != expected) {
            errors.add(ctx + ": " + field + " has " + actual + " entries, expected " + expected);
        }
    }

    private void checkTileRefs(String ctx, int[] tiles, int count) {
        for (int i = 0; i < tiles.length; i++) {
            if (tiles[i] < 0 || tiles[i] >= count) {
                errors.add(ctx + ": tile " + tiles[i] + " (row " + i + ") is not a tile index in 0.." + (count - 1));
                return;
            }
        }
    }

    private String requiredText(JsonNode n, String field, String ctx) {
        JsonNode v = n == null ? null : n.get(field);
        if (v == null || v.isNull() || !v.isString() || v.stringValue().isEmpty()) {
            errors.add(ctx + ": " + field + " must be a non-empty string");
            return null;
        }
        return v.stringValue();
    }

    private String optionalText(JsonNode n, String field, String ctx) {
        JsonNode v = n == null ? null : n.get(field);
        if (v == null || v.isNull()) {
            return null;
        }
        if (!v.isString()) {
            errors.add(ctx + ": " + field + " must be a string");
            return null;
        }
        return v.stringValue();
    }

    private String enumText(JsonNode n, String field, String ctx, Set<String> allowed, boolean required) {
        String v = required ? requiredText(n, field, ctx) : optionalText(n, field, ctx);
        if (v != null && !allowed.contains(v)) {
            errors.add(ctx + ": " + field + " '" + v + "' is not one of " + sorted(allowed));
            return null;
        }
        return v;
    }

    private Label label(JsonNode n, String field, String ctx, boolean required) {
        JsonNode v = n == null ? null : n.get(field);
        if (v == null || v.isNull()) {
            if (required) {
                errors.add(ctx + ": " + field + " must be a label {\"de\": …, \"en\": …}");
            }
            return null;
        }
        if (v.isString()) {
            return Label.of(v.stringValue());
        }
        String de = v.path("de").isString() ? v.get("de").stringValue() : null;
        String en = v.path("en").isString() ? v.get("en").stringValue() : null;
        if (de == null && en == null) {
            errors.add(ctx + ": " + field + " must be a label {\"de\": …, \"en\": …}");
            return null;
        }
        if (de == null || en == null) {
            warnings.add(ctx + ": " + field + " lacks '" + (de == null ? "de" : "en") + "'");
        }
        return new Label(de != null ? de : en, en != null ? en : de);
    }

    private int intField(JsonNode n, String field, String ctx) {
        JsonNode v = n.get(field);
        if (v == null || !v.isIntegralNumber() || !v.canConvertToInt() || v.intValue() < 0) {
            errors.add(ctx + ": " + field + " must be a non-negative integer");
            return -1;
        }
        return v.intValue();
    }

    private int[] intArray(JsonNode n, String field, String ctx) {
        JsonNode v = n.get(field);
        if (v == null || !v.isArray()) {
            errors.add(ctx + ": " + field + " must be an array of integers");
            return null;
        }
        int[] out = new int[v.size()];
        for (int i = 0; i < out.length; i++) {
            JsonNode e = v.get(i);
            if (!e.isIntegralNumber() || !e.canConvertToInt()) {
                errors.add(ctx + ": " + field + "[" + i + "] must be an integer, got " + e);
                return null;
            }
            out[i] = e.intValue();
        }
        return out;
    }

    private double[] doubleArray(JsonNode n, String field, String ctx) {
        JsonNode v = n.get(field);
        if (v == null || !v.isArray()) {
            errors.add(ctx + ": " + field + " must be an array of numbers");
            return null;
        }
        double[] out = new double[v.size()];
        for (int i = 0; i < out.length; i++) {
            JsonNode e = v.get(i);
            if (!e.isNumber()) {
                errors.add(ctx + ": " + field + "[" + i + "] must be a number, got " + e);
                return null;
            }
            out[i] = e.doubleValue();
        }
        return out;
    }

    /** Array of strings; JSON null elements stay null. */
    private String[] stringArray(JsonNode n, String field, String ctx) {
        JsonNode v = n.get(field);
        if (v == null || !v.isArray()) {
            errors.add(ctx + ": " + field + " must be an array of strings");
            return null;
        }
        String[] out = new String[v.size()];
        for (int i = 0; i < out.length; i++) {
            JsonNode e = v.get(i);
            if (e.isNull()) {
                continue;
            }
            if (!e.isString()) {
                errors.add(ctx + ": " + field + "[" + i + "] must be a string or null, got " + e);
                return null;
            }
            out[i] = e.stringValue();
        }
        return out;
    }

    private static List<String> sorted(Set<String> s) {
        return s.stream().sorted().toList();
    }
}
