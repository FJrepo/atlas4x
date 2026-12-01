package dev.atlas4x.cli.verify;

import dev.atlas4x.cli.common.AtlasPaths;
import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.common.InputLineage;
import dev.atlas4x.cli.common.SafeNames;
import dev.atlas4x.cli.common.Workspace;
import dev.atlas4x.cli.country.CountryModules;
import dev.atlas4x.cli.facts.FactsSchema;
import dev.atlas4x.cli.fetch.LockFile;
import dev.atlas4x.cli.publish.FactsDigest;
import dev.atlas4x.cli.publish.FactsRegistry;
import dev.atlas4x.cli.publish.JsonText;
import dev.atlas4x.cli.publish.LicenceGate;
import dev.atlas4x.cli.publish.LineLod;
import dev.atlas4x.cli.publish.MapView;
import dev.atlas4x.cli.publish.LakeShapeData;
import dev.atlas4x.cli.release.LakeShape;
import dev.atlas4x.cli.release.ReliefInventory;
import dev.atlas4x.cli.publish.Relief;
import dev.atlas4x.cli.registry.Registry;
import dev.atlas4x.cli.release.Explorer;
import dev.atlas4x.cli.release.MetricValues;
import dev.atlas4x.cli.release.Model.Label;
import dev.atlas4x.cli.release.WonderFeature;
import dev.atlas4x.cli.release.Model.AdminUnit;
import dev.atlas4x.cli.release.Model.CountryShares;
import dev.atlas4x.cli.release.Model.Fragments;
import dev.atlas4x.cli.release.Model.Metric;
import dev.atlas4x.cli.release.Release;
import dev.atlas4x.cli.release.ReleaseAliases;
import dev.atlas4x.cli.release.ReleaseFormatException;
import dev.atlas4x.cli.release.ReleaseId;
import dev.atlas4x.cli.release.ReleaseReader;
import dev.atlas4x.cli.rules.Ruleset;
import dev.atlas4x.cli.rules.YieldInputs;
import dev.atlas4x.cli.rules.YieldRule;
import dev.atlas4x.cli.stage.Db;
import dev.atlas4x.cli.world.World;
import dev.atlas4x.core.grid.Direction;
import dev.atlas4x.core.grid.GridSpec;
import dev.atlas4x.core.grid.Hex;
import dev.atlas4x.core.grid.HexGrid;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.function.Consumer;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * Checks of {@code atlas verify}: contract validity (the same {@link ReleaseReader} as {@code atlas render}), file
 * integrity, and the invariants of a facts release. Each check yields PASS or FAIL with a short detail.
 */
public final class Verifier {

    /** Relative tolerance of conservation per source zone. */
    static final double CONSERVATION_TOLERANCE = 1e-6;
    // UTF-8 punctuation and Latin-1 letters decoded as Windows-1252 (or ISO-8859-1).
    private static final Pattern MOJIBAKE = Pattern.compile("â€|Ã[\u0080-\u00bf€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]");

    // These immutable editions predate the municipal coverage and missing-value policy.
    private static final Pattern LEGACY_MUNICIPAL_YIELDS =
            Pattern.compile("at-2026\\.(?:[0-9]|1[0-5])|fixture(?:-at)?-2026\\.[0-4]");
    private static final Set<String> SEASONAL_NIGHTS = Set.of("tourism.summer.nights", "tourism.winter.nights");

    public record Check(String name, boolean ok, String detail) {
    }

    private final List<Check> checks = new ArrayList<>();
    private final Consumer<Check> sink;
    private final ObjectMapper mapper = new ObjectMapper();

    public Verifier(Consumer<Check> sink) {
        this.sink = sink;
    }

    public List<Check> checks() {
        return checks;
    }

    public boolean ok() {
        return checks.stream().allMatch(Check::ok);
    }

    void add(String name, boolean ok, String detail) {
        Check c = new Check(name, ok, detail);
        checks.add(c);
        sink.accept(c);
    }

    void fail(String name, String detail) {
        add(name, false, detail);
    }

    /** A legacy finding: not a failure, printed as {@code LEGACY} (detail prefix {@value #LEGACY}). */
    void legacy(String name, String detail) {
        add(name, true, LEGACY + detail);
    }

    /** Detail prefix of a check that passes with a legacy warning. */
    public static final String LEGACY = "legacy: ";

    // ------------------------------------------------------------------------------------------ release files

    ReleaseId verifyReleaseId(Path dir) {
        try {
            ReleaseId id = ReleaseId.fromManifest(mapper.readTree(dir.resolve("manifest.json")));
            add("release id", true, id.toString());
            return id;
        } catch (Exception e) {
            fail("release id", e.getMessage());
            return null;
        }
    }

    void verifyAliases(Path releases, Path root) {
        if (releases == null) {
            return;
        }
        guard("release aliases", () -> {
            var errors = ReleaseAliases.check(releases, AtlasPaths.resolve(root));
            if (errors.isEmpty()) {
                add("release aliases", true, "all alias targets are installed rules editions");
            } else {
                fail("release aliases", String.join("; ", errors));
            }
        });
    }

    /** Contract and file invariants; returns the release (null if it is not readable). */
    public Release verifyFiles(Path dir) {
        return verifyFiles(dir, false);
    }

    public Release verifyFiles(Path dir, boolean strict) {
        Release rel;
        try {
            rel = ReleaseReader.read(dir);
        } catch (ReleaseFormatException e) {
            fail("contract", e.getMessage());
            return null;
        }
        add("contract", true, "format v" + rel.manifest().formatVersion() + ", " + rel.tileCount() + " tiles, "
                + rel.metrics().size() + " metrics, " + rel.lenses().size() + " lenses"
                + (rel.warnings().isEmpty() ? "" : "; reader warnings: " + rel.warnings()));
        var integrityProblems = rel.integrityProblems();
        add("integrity", integrityProblems.isEmpty(), integrityProblems.isEmpty()
                ? rel.manifest().files().size() + " files, all hashes match" : String.join("; ", integrityProblems));
        guard("file sizes", () -> sizes(dir, rel));
        guard("line LOD", () -> lineLod(dir, rel));
        guard("map view", () -> mapView(dir, rel));
        guard("relief", () -> relief(dir));
        guard("country shares", () -> countryShares(rel));
        guard("lake tiles", () -> lakeTiles(rel));
        if (rel.manifest().files().containsKey(LakeShape.FILE)) {
            add("lake shapes", true, rel.lakeShapes().size() + " named lakes with valid overview and detail polygons");
        }
        guard("rounding", () -> rounding(rel));
        guard("admin units", () -> units(rel));
        guard("name encoding", () -> nameEncoding(rel));
        guard("edges", () -> edges(dir, rel));
        if (strict) {
            guard("municipal yields", () -> municipalYields(rel));
        }
        guard("world view", () -> worldView(dir, rel, strict));
        guard("credits", () -> credits(dir, rel));
        MunicipalStructureVerification.profile(rel).ifPresent(profile -> guard("municipal structure", () -> {
            MunicipalStructureVerification.check(dir, rel, profile);
            add("municipal structure", true, profile.municipalityCount() + " rows for " + profile.iso()
                    + ", " + profile.topics().size() + " complete distributions, national comparisons and aligned trend");
        }));
        return rel;
    }

    void verifyMunicipalStructureFacts(Path dir, Release rel, Db db, String schema) {
        MunicipalStructureVerification.profile(rel).ifPresent(profile -> guard("municipal structure facts", () -> {
            MunicipalStructureVerification.checkDatabase(dir, rel, db, schema, profile);
            add("municipal structure facts", true, "all published counts, median ages and trends match the facts");
        }));
    }

    void verifyLakeShapeFacts(Path dir, Release rel, Db db, String schema) {
        if (!rel.manifest().files().containsKey(LakeShape.FILE)) {
            return;
        }
        guard("lake shape facts", () -> {
            boolean matches = Files.readString(dir.resolve(LakeShape.FILE))
                    .equals(LakeShapeData.read(db, schema, rel.manifest().ruleset()));
            add("lake shape facts", matches, matches ? "both LODs match the derived OSM geometry"
                    : "lake shapes differ from the derived OSM geometry");
        });
    }

    void verifyYields(Release rel, AtlasPaths paths, Db db, String schema) {
        String id = rel.manifest().ruleset();
        boolean hasOutputs = rel.manifest().files().keySet().stream().anyMatch(p -> p.startsWith("yields/"))
                || rel.metrics().stream().anyMatch(m -> m.id().startsWith("yield."));
        guard("yield lineage", () -> {
            Ruleset ruleset = id == null || FactsSchema.FACTS_ONLY_RULESET.equals(id) ? null : Ruleset.findById(paths, id);
            if (ruleset == null || ruleset.yields().isEmpty()) {
                if (hasOutputs) {
                    throw new IllegalArgumentException("no yield ruleset installed for " + id);
                }
                return;
            }
            int pips = YieldLineage.check(rel, ruleset, db, schema);
            add("yield lineage", true, pips + " pips match rules and input values across " + rel.tileCount() + " tiles");
        });
    }

    /** Completeness and accounting checks for a pipeline build of the entire world bbox. */
    public void verifyPublishedFiles(Path dir, Release rel) {
        guard("file inventory", () -> fileInventory(rel));
        guard("grid", () -> grid(rel));
        guard("fragments", () -> fragments(rel));
        guard("allocation columns", () -> allocationColumns(rel));
        guard("edge endpoints", () -> edgeEndpoints(dir, rel));
    }

    @FunctionalInterface
    interface Body {
        void run() throws Exception;
    }

    private void guard(String name, Body b) {
        try {
            b.run();
        } catch (Exception e) {
            fail(name, e.getClass().getSimpleName() + ": " + e.getMessage());
        }
    }

    private void fileInventory(Release rel) throws IOException {
        List<String> unlisted = rel.unlistedFiles();
        add("file inventory", unlisted.isEmpty(), unlisted.isEmpty() ? "every file is listed"
                : "not in manifest.files: " + unlisted);
    }

    private void sizes(Path dir, Release rel) throws Exception {
        JsonNode sizes = ReliefInventory.expand(dir, mapper.readTree(dir.resolve("manifest.json"))).get("sizes");
        if (sizes == null) {
            return; // optional in format v1
        }
        Set<String> files = rel.manifest().files().keySet();
        if (!sizes.isObject() || !Set.copyOf(sizes.propertyNames()).equals(files)) {
            fail("file sizes", "manifest.sizes must name exactly the files in manifest.files");
            return;
        }
        List<String> bad = new ArrayList<>();
        for (String file : files) {
            JsonNode size = sizes.get(file);
            if (!size.isIntegralNumber() || !size.canConvertToLong()
                    || size.longValue() != Files.size(SafeNames.within(dir, file))) {
                bad.add(file);
            }
        }
        add("file sizes", bad.isEmpty(), bad.isEmpty() ? files.size() + " byte counts match"
                : "byte count differs for " + bad);
    }

    private void lineLod(Path dir, Release rel) throws Exception {
        Map<String, String> files = rel.manifest().files();
        List<String> sidecars = files.keySet().stream().filter(p -> p.startsWith(LineLod.PREFIX)).toList();
        if (!files.containsKey(LineLod.CATALOGUE) && sidecars.isEmpty()) {
            return; // optional in format v1
        }
        Map<String, Object> expected = LineLod.derive(dir, files.keySet());
        List<String> bad = new ArrayList<>();
        for (var file : expected.entrySet()) {
            String hash = "sha256:" + Files2.sha256(JsonText.write(file.getValue()));
            if (!hash.equals(files.get(file.getKey()))) {
                bad.add("missing or differs: " + file.getKey());
            }
        }
        sidecars.stream().filter(p -> !expected.containsKey(p)).forEach(p -> bad.add("unexpected: " + p));
        add("line LOD", bad.isEmpty(), bad.isEmpty() ? expected.size() + " files reproduced from canonical lines"
                : String.join("; ", bad));
    }

    private void mapView(Path dir, Release rel) throws Exception {
        JsonNode manifest = mapper.readTree(dir.resolve("manifest.json"));
        JsonNode extension = manifest.path("extensions").get(MapView.EXTENSION);
        Map<String, String> listed = rel.manifest().files();
        List<String> problems = new ArrayList<>();
        Set<String> sidecars = new java.util.TreeSet<>();
        listed.keySet().stream().filter(MapView::isSidecar).forEach(sidecars::add);
        if (Files.exists(dir.resolve(MapView.PLACES)) && !sidecars.contains(MapView.PLACES)) {
            problems.add("unlisted: " + MapView.PLACES);
        }
        Path lines = dir.resolve(MapView.LINES);
        if (Files.exists(lines)) {
            try (Stream<Path> paths = Files.walk(lines)) {
                paths.filter(Files::isRegularFile).map(p -> dir.relativize(p).toString().replace('\\', '/'))
                        .filter(p -> !sidecars.contains(p)).sorted().forEach(p -> problems.add("unlisted: " + p));
            }
        }
        if (extension == null) {
            if (!sidecars.isEmpty()) {
                problems.add("sidecars require manifest.extensions." + MapView.EXTENSION);
            }
            if (!problems.isEmpty()) {
                fail("map view", String.join("; ", problems));
            }
            return;
        }
        if (!manifest.path("sizes").isObject()) {
            problems.add("sidecars require manifest.sizes");
        }
        Set<String> fullCountries = rel.manifest().countries().stream().filter(c -> "full".equals(c.role()))
                .map(c -> c.iso()).collect(java.util.stream.Collectors.toSet());
        int fileCount = sidecars.size();
        var expected = MapView.derive(dir, listed.keySet(), rel.manifest().gridId(), fullCountries, (path, json) -> {
            String hash = "sha256:" + Files2.sha256(JsonText.write(json));
            if (!hash.equals(listed.get(path))) {
                problems.add("missing or differs: " + path);
            }
            sidecars.remove(path);
        });
        sidecars.forEach(path -> problems.add("unexpected: " + path));
        if (!extension.equals(mapper.readTree(JsonText.write(expected)))) {
            problems.add("manifest.extensions." + MapView.EXTENSION + " differs from the derived index");
        }
        add("map view", problems.isEmpty(), problems.isEmpty()
                ? (fileCount - 1) + " line chunks cover their source LODs and places match canonical fragments"
                : String.join("; ", problems));
    }

    private void relief(Path dir) throws Exception {
        JsonNode manifest = mapper.readTree(dir.resolve("manifest.json"));
        manifest = ReliefInventory.expand(dir, manifest);
        List<String> problems = Relief.verify(dir, manifest);
        boolean present = manifest.path("extensions").has(Relief.EXTENSION);
        if (!present && problems.isEmpty()) {
            return; // optional in format v1
        }
        add("relief", problems.isEmpty(), problems.isEmpty()
                ? "index, tile grid, " + manifest.path("files").propertyNames().stream().filter(Relief::isSidecar)
                        .count() + " listed files, WebP headers and the " + Relief.SOURCE + " credit agree"
                : String.join("; ", problems));
    }

    /** Verify the committed relief pin for this release revision, also in file-only mode. */
    public void reliefPin(Path dir, ReleaseId id, AtlasPaths paths, boolean strict) {
        guard("relief pin", () -> {
            JsonNode manifest = mapper.readTree(dir.resolve("manifest.json"));
            String world = manifest.path("world").asString(null);
            Path path = world == null ? null : paths.worldFile(world);
            if (path == null || !Files.isRegularFile(path)) {
                String detail = "policy unavailable: "
                        + (path == null ? "manifest.world is missing" : path + " is missing");
                boolean required = strict || manifest.path("extensions").has(Relief.EXTENSION);
                add("relief pin", !required, required ? detail : "skipped: " + detail);
                return;
            }
            World policy = World.load(path);
            if (!world.equals(policy.id())) {
                fail("relief pin", "policy unavailable: " + path + " defines world " + policy.id());
                return;
            }
            String pin = policy.reliefDigest(id.facts(), id.revision(), id.publicRelease());
            String problem = Relief.pinProblem(ReliefInventory.expand(dir, manifest), pin);
            if (problem != null) {
                fail("relief pin", problem);
            } else {
                add("relief pin", true, pin == null ? "no relief for this revision" : pin);
            }
        });
    }

    private void nameEncoding(Release rel) {
        List<String> problems = new ArrayList<>();
        name(problems, "release title", rel.manifest().title());
        rel.units().forEach(u -> name(problems, "admin unit " + u.id(), u.name()));
        rel.lakes().forEach(l -> name(problems, "lake at tile " + l.tile(), l.name()));
        rel.lines().forEach((layer, lines) ->
                lines.features().forEach(f -> name(problems, "line layer " + layer, f.name())));
        rel.unesco().forEach(u -> name(problems, "UNESCO component " + u.id(), u.name()));
        rel.wonders().forEach(w -> {
            name(problems, "wonder " + w.id(), w.name());
            w.sites().forEach(s -> name(problems, "wonder site " + s.id(), s.name()));
        });
        if (rel.explorer() != null) {
            rel.explorer().levels().forEach(level ->
                    level.units().forEach(u -> name(problems, "Explorer unit " + u.id(), u.name())));
        }
        add("name encoding", problems.isEmpty(), problems.isEmpty() ? "no common mojibake sequences in names"
                : "suspected mojibake in " + String.join("; ", problems.stream().limit(10).toList())
                        + (problems.size() > 10 ? " (" + problems.size() + " affected labels in total)" : ""));
    }

    private static void name(List<String> problems, String context, Label label) {
        if (label != null) {
            name(problems, context + " (de)", label.de());
            name(problems, context + " (en)", label.en());
        }
    }

    private static void name(List<String> problems, String context, String name) {
        if (name != null && MOJIBAKE.matcher(name).find()) {
            problems.add(context + " '" + name + "'");
        }
    }

    /** The relief's recorded input digest against the DEM of the facts run (only with the extension). */
    public void reliefInput(Path dir, java.util.concurrent.Callable<Path> stagedDem) {
        guard("relief input", () -> {
            String recorded = Relief.inputSha256(dir, mapper.readTree(dir.resolve("manifest.json")));
            if (recorded == null) {
                return;
            }
            Path dem = stagedDem.call();
            String staged = Files2.sha256(dem);
            add("relief input", recorded.equals(staged), recorded.equals(staged)
                    ? "rendered from the facts run's DEM (" + dem.getFileName() + " sha256 " + staged.substring(0, 12) + "…)"
                    : "relief rendered from sha256 " + recorded + ", facts run DEM " + dem + " is " + staged);
        });
    }

    private void grid(Release rel) {
        double[] b = rel.manifest().bbox();
        if (b == null || !GridSpec.EU3035_HEX5K_V1.id().equals(rel.manifest().gridId())) {
            fail("grid", "manifest needs grid " + GridSpec.EU3035_HEX5K_V1.id() + " and a bbox");
            return;
        }
        List<Hex> expected = HexGrid.eu3035().hexesIntersecting(b[0], b[1], b[2], b[3]);
        boolean ok = expected.size() == rel.tileCount();
        for (int i = 0; ok && i < expected.size(); i++) {
            ok = expected.get(i).equals(rel.hex(i));
        }
        add("grid", ok, ok ? "tile count " + rel.tileCount() + " = grid count for the bbox, grid order"
                : "release has " + rel.tileCount() + " tiles, the bbox " + expected.size() + " (or order differs)");
    }

    private void countryShares(Release rel) {
        if (!rel.manifest().files().containsKey(SHARES)) {
            add("country shares", true, "skipped: no " + SHARES);
            return;
        }
        CountryShares s = rel.countryShares();
        double[] sum = new double[rel.tileCount()];
        for (int i = 0; i < s.tile().length; i++) {
            sum[s.tile()[i]] += s.share()[i];
        }
        double max = 0;
        int worst = -1;
        for (int t = 0; t < sum.length; t++) {
            if (sum[t] > max) {
                max = sum[t];
                worst = t;
            }
        }
        add("country shares", max <= 1 + 1e-9, String.format(Locale.ROOT,
                "%d rows; max Σ share per tile = %.6f (tile %d), limit 1 + 1e-9", s.tile().length, max, worst));
    }

    private void fragments(Release rel) {
        Fragments f = rel.fragments();
        CountryShares s = rel.countryShares();
        int n = rel.tileCount();
        boolean hasShares = rel.manifest().files().containsKey(SHARES);
        boolean hasFragments = rel.manifest().files().containsKey(FRAGMENTS);
        if (!hasShares || !hasFragments) {
            // the area check compares the two files; with one of them absent there is nothing to compare
            add("fragments", true, "skipped: Σ areaShare vs country shares needs both " + SHARES + " and " + FRAGMENTS
                    + " (" + (hasShares ? FRAGMENTS : SHARES) + " not in the release)");
            return;
        }
        double[] covered = new double[n];
        for (int i = 0; i < s.tile().length; i++) {
            if (!"undetermined".equals(s.iso()[i])) {
                covered[s.tile()[i]] += s.share()[i];
            }
        }
        double[] area = new double[n];
        double[] pop = new double[n];
        int[] rows = new int[n];
        int[] shareRows = new int[n];
        for (int i = 0; i < s.tile().length; i++) {
            shareRows[s.tile()[i]]++;
        }
        for (int i = 0; i < f.tile().length; i++) {
            area[f.tile()[i]] += f.areaShare()[i];
            pop[f.tile()[i]] += f.popWeight()[i];
            rows[f.tile()[i]]++;
        }
        List<String> bad = new ArrayList<>();
        double maxDiff = 0;
        for (int t = 0; t < n; t++) {
            double tol = 1e-4 * (rows[t] + shareRows[t] + 1);
            double d = Math.abs(area[t] - covered[t]);
            maxDiff = Math.max(maxDiff, d);
            if (d > tol) {
                bad.add("tile " + t + ": Σ areaShare " + area[t] + " vs covered " + covered[t]);
            }
            if (rows[t] > 0 && Math.abs(pop[t]) > 1e-9 && Math.abs(pop[t] - 1) > 1e-9) {
                bad.add("tile " + t + ": Σ popWeight " + pop[t]);
            }
        }
        add("fragments", bad.isEmpty(), bad.isEmpty() ? String.format(Locale.ROOT,
                "%d fragments; Σ areaShare = covered share per tile (max |diff| %.5f, rounding to 4 decimals); "
                        + "Σ popWeight ∈ {0, 1}", f.tile().length, maxDiff)
                : bad.size() + " tiles: " + String.join("; ", bad.subList(0, Math.min(5, bad.size()))));
    }

    static final String SHARES = "tiles/country-shares.json";
    static final String FRAGMENTS = "tiles/fragments.json";
    static final String UNITS = "admin/units.json";
    static final String CROSSINGS = "edges/crossings.json";
    static final String CORRIDORS = "edges/corridors.json";
    /** Per-country metrics: null with status outside on tiles without a known country or of majority lake. */
    static final List<String> PER_COUNTRY = List.of("pop.total", "pop.density", "gdp.total");
    /** Published shares have 4 decimals: lake and known shares closer than this are not judged (rounding). */
    static final double SHARE_MARGIN = 1e-3;

    /**
     * Lake rule on <b>every</b> tile (release-format.md "Mostly-lake tiles"): a tile whose {@code undetermined} share is
     * greater than the sum of all known countries' shares publishes {@code pop.total}, {@code pop.density} and
     * {@code gdp.total} as null with status {@code outside}, and its units' contributions stay in
     * {@code tiles/fragments.json} (a value in {@code pop} for every fragment). Conversely {@code outside} appears only
     * on such tiles and on tiles without a known country. Decided from the published (rounded) shares; tiles whose
     * shares are within {@link #SHARE_MARGIN} of the threshold are counted, not judged.
     */
    private void lakeTiles(Release rel) {
        int n = rel.tileCount();
        if (!rel.manifest().files().containsKey(SHARES)) {
            add("lake tiles", true, "skipped: no " + SHARES);
            return;
        }
        double[] und = new double[n];
        double[] known = new double[n];
        CountryShares s = rel.countryShares();
        for (int i = 0; i < s.tile().length; i++) {
            if ("undetermined".equals(s.iso()[i])) {
                und[s.tile()[i]] += s.share()[i];
            } else {
                known[s.tile()[i]] += s.share()[i];
            }
        }
        Fragments f = rel.fragments();
        boolean[] fragmentPopMissing = new boolean[n];
        boolean[] hasFragment = new boolean[n];
        for (int i = 0; i < f.tile().length; i++) {
            hasFragment[f.tile()[i]] = true;
            if (f.pop() == null || Double.isNaN(f.pop()[i])) {
                fragmentPopMissing[f.tile()[i]] = true;
            }
        }
        List<String> bad = new ArrayList<>();
        List<String> lake = new ArrayList<>();
        int ambiguous = 0;
        for (int t = 0; t < n; t++) {
            boolean isLake = dev.atlas4x.core.stats.TileState.majorityUnassignedWater(und[t], known[t]);
            // not judged from rounded shares: lake and known share at the threshold, or a known share that rounds to
            // (almost) nothing although the tile has fragments
            boolean near = (und[t] > 0 && known[t] > 0 && Math.abs(und[t] - known[t]) <= SHARE_MARGIN)
                    || (known[t] <= SHARE_MARGIN && hasFragment[t]);
            if (near) {
                ambiguous++;
                continue;
            }
            boolean outsideExpected = known[t] <= 0 || isLake;
            if (isLake && known[t] > 0) {
                lake.add(rel.hex(t).key());
                if (hasFragment[t] && fragmentPopMissing[t]) {
                    bad.add(rel.hex(t).key() + ": lake tile without fragment pop (contributions lost)");
                }
            }
            for (String m : PER_COUNTRY) {
                MetricValues v = rel.values(m);
                if (v == null) {
                    continue;
                }
                boolean outside = v.isNull(t) && "outside".equals(v.status(t));
                if (outsideExpected && !outside) {
                    bad.add(rel.hex(t).key() + " " + m + ": " + (v.isNull(t) ? "status " + v.status(t)
                            : "value " + v.number(t)) + ", expected null/outside (undetermined " + und[t] + ", known "
                            + known[t] + ")");
                } else if (!outsideExpected && "outside".equals(v.status(t))) {
                    bad.add(rel.hex(t).key() + " " + m + ": outside, but known countries hold " + known[t]
                            + " (undetermined " + und[t] + ")");
                }
            }
        }
        add("lake tiles", bad.isEmpty(), bad.isEmpty() ? String.format(Locale.ROOT,
                "%d majority-unassigned-water tiles with a known share %s: %s null/outside, fragments keep pop; "
                        + "outside nowhere else; %d tiles within %.0e of the threshold not judged", lake.size(), lake,
                PER_COUNTRY, ambiguous, SHARE_MARGIN)
                : bad.size() + " problems: " + String.join("; ", bad.subList(0, Math.min(6, bad.size()))));
    }

    /**
     * Rounding rules (release-format.md): a published 0 is a real zero — {@code pop.total} 0 needs no positive fragment
     * {@code pop} or {@code popWeight}, {@code gdp.total} 0 no positive fragment {@code gdp}; and the fragments'
     * {@code pop} / {@code gdp} sum exactly (in units of the metric's decimals) to the published tile value.
     */
    private void rounding(Release rel) throws Exception {
        Fragments f = rel.fragments();
        if (!rel.manifest().files().containsKey(FRAGMENTS)) {
            add("rounding", true, "skipped: no " + FRAGMENTS);
            return;
        }
        int n = rel.tileCount();
        List<String> bad = new ArrayList<>();
        StringBuilder detail = new StringBuilder();
        double[] weight = new double[n];
        for (int i = 0; i < f.tile().length; i++) {
            weight[f.tile()[i]] += f.popWeight()[i];
        }
        for (String[] mc : new String[][] {{"pop.total", "pop"}, {"gdp.total", "gdp"}}) {
            MetricValues v = rel.values(mc[0]);
            double[] col = mc[1].equals("pop") ? f.pop()
                    : dev.atlas4x.cli.compare.ReleaseComparison.fragmentColumn(rel, mc[1]);
            if (v == null) {
                detail.append(mc[0]).append(": not in the release; ");
                continue;
            }
            if (col == null) {
                detail.append(mc[0]).append(": comparison skipped (").append(FRAGMENTS)
                        .append(" has no optional column ").append(mc[1]).append("); ");
                continue;
            }
            double scale = Math.pow(10, dev.atlas4x.cli.facts.MetricCatalog.metric(mc[0]).decimals());
            long[] units = new long[n];
            boolean[] incomplete = new boolean[n];
            boolean[] positive = new boolean[n];
            int[] rows = new int[n];
            // pop: null = an allocation without value (the tile has none either); gdp: null = a unit without GDP
            // with no GDP coverage, which contributes nothing
            boolean nullIsIncomplete = mc[1].equals("pop");
            for (int i = 0; i < f.tile().length; i++) {
                int t = f.tile()[i];
                if (Double.isNaN(col[i])) {
                    incomplete[t] |= nullIsIncomplete;
                } else {
                    units[t] += Math.round(col[i] * scale);
                    positive[t] |= col[i] > 0;
                    rows[t]++;
                }
            }
            int zeros = 0;
            int summed = 0;
            int noLineage = 0;
            for (int t = 0; t < n; t++) {
                if (v.isNull(t)) {
                    continue;
                }
                boolean contributions = positive[t] || (mc[1].equals("pop") && weight[t] > 0);
                if (v.number(t) == 0) {
                    zeros++;
                    if (contributions) {
                        bad.add(rel.hex(t).key() + " " + mc[0] + " = 0 but its fragments contribute (" + mc[1]
                                + " " + units[t] / scale + (mc[1].equals("pop") ? ", Σ popWeight " + weight[t] : "")
                                + ")");
                    }
                }
                if (rows[t] == 0) {
                    noLineage++;
                } else if (!incomplete[t]) {
                    summed++;
                    if (units[t] != Math.round(v.number(t) * scale)) {
                        bad.add(rel.hex(t).key() + ": Σ fragment " + mc[1] + " " + units[t] / scale + " ≠ " + mc[0]
                                + " " + v.number(t));
                    }
                }
            }
            detail.append(String.format(Locale.ROOT, "%s: %d zeros, none with contributions; Σ fragment %s = tile "
                    + "value on %d tiles (%d tiles without fragment %s); ", mc[0], zeros, mc[1], summed, noLineage,
                    mc[1]));
        }
        add("rounding", bad.isEmpty(), bad.isEmpty() ? detail.toString().replaceAll("; $", "")
                : bad.size() + " problems: " + String.join("; ", bad.subList(0, Math.min(6, bad.size()))));
    }

    private void allocationColumns(Release rel) throws Exception {
        if (!rel.manifest().files().containsKey(FRAGMENTS)) {
            add("allocation columns", true, "skipped: no " + FRAGMENTS);
            return;
        }
        List<String> missing = new ArrayList<>();
        if (rel.values("pop.total") != null && rel.fragments().pop() == null) {
            missing.add("pop");
        }
        if (rel.values("gdp.total") != null && dev.atlas4x.cli.compare.ReleaseComparison.fragmentColumn(rel, "gdp") == null) {
            missing.add("gdp");
        }
        add("allocation columns", missing.isEmpty(), missing.isEmpty() ? "columns for allocated metrics are present"
                : FRAGMENTS + " is missing columns for allocated metrics: " + missing);
    }

    private void units(Release rel) {
        Set<String> ids = new HashSet<>();
        rel.units().forEach(u -> ids.add(u.id()));
        List<String> bad = new ArrayList<>();
        for (AdminUnit u : rel.units()) {
            for (String p : u.parents()) {
                if (!ids.contains(p)) {
                    bad.add(u.id() + " → " + p);
                }
            }
        }
        add("admin units", bad.isEmpty(), bad.isEmpty() ? rel.units().size() + " units, parents resolve"
                : String.join("; ", bad.subList(0, Math.min(5, bad.size()))));

        if (!rel.manifest().files().keySet().containsAll(List.of(UNITS, FRAGMENTS))) {
            add("fragment ownership", true, "skipped: unit references need both " + UNITS + " and " + FRAGMENTS);
            return;
        }
        List<String> missing = Stream.of(rel.fragments().unit()).distinct().filter(u -> !ids.contains(u))
                .limit(5).toList();
        add("fragment ownership", missing.isEmpty(), missing.isEmpty() ? "all fragment units resolve"
                : "fragment units absent from " + UNITS + ": " + missing);
    }

    private void municipalYields(Release rel) throws IOException {
        if (rel.explorer() == null) {
            return;
        }
        List<String> bad = new ArrayList<>();
        int checked = 0;
        String facts = rel.manifest().facts();
        boolean legacy = facts != null && LEGACY_MUNICIPAL_YIELDS.matcher(facts).matches();
        Map<String, String> unitCountries = new HashMap<>();
        for (var unit : rel.units()) {
            if (unit.iso() != null) {
                unitCountries.put(unit.id(), unit.iso());
            }
        }
        Set<String> fullCountries = rel.manifest().countries().stream().filter(c -> "full".equals(c.role()))
                .map(c -> c.iso()).collect(Collectors.toSet());
        for (var level : rel.explorer().levels()) {
            if (!"municipality".equals(level.id())) {
                continue;
            }
            for (var column : level.columns()) {
                if (!column.id().startsWith("yield.")) {
                    continue;
                }
                var pips = rel.values(column.id());
                if (pips == null) {
                    bad.add(column.id() + ": missing tile metric");
                    continue;
                }
                var nationalInputs = legacy ? List.<String>of() : nationalYieldInputs(rel, column.id());
                var seasonalObservations = nationalInputs.stream().anyMatch(SEASONAL_NIGHTS::contains)
                        ? level.columns().stream().filter(c -> SEASONAL_NIGHTS.contains(c.id())).toList()
                        : List.<Explorer.Column>of();
                for (int i = 0; i < level.units().size(); i++) {
                    var unit = level.units().get(i);
                    Object total = column.values().get(i);
                    String iso = unitCountries.get(unit.id());
                    if (!nationalInputs.isEmpty() && iso == null) {
                        bad.add(unit.id() + ": " + column.id() + " cannot resolve the municipality's country");
                        continue;
                    }
                    var country = iso == null ? null : CountryModules.find(iso).orElse(null);
                    if (!nationalInputs.isEmpty() && (!fullCountries.contains(iso)
                            || country == null || !nationalInputs.stream().allMatch(country::reportsMetric))) {
                        checked++;
                        if (total != null || !"not_reported".equals(column.status().get(i))) {
                            bad.add(unit.id() + ": " + column.id() + " expected null with not_reported");
                        }
                        continue;
                    }
                    var scored = unit.tiles().stream().distinct().filter(t -> !pips.isNull(t)).toList();
                    String expected = !seasonalObservations.isEmpty()
                            && (country == null || !country.usesJointTourismReport(unit.id()))
                            ? tourismGap(seasonalObservations, i) : null;
                    if (!legacy && (expected != null || scored.isEmpty() || total == null)) {
                        checked++;
                        if (expected == null && scored.isEmpty()) {
                            expected = YieldInputs.municipalMissingStatus(unit.tiles().stream().map(pips::status).toList());
                        }
                        if (expected == null) {
                            bad.add(unit.id() + ": " + column.id() + " expected a numeric total from scored tiles");
                        } else if (total != null || !expected.equals(column.status().get(i))) {
                            bad.add(unit.id() + ": " + column.id() + " expected null with " + expected);
                        }
                        continue;
                    }
                    if (!(total instanceof Number number)) {
                        continue;
                    }
                    double upper = scored.stream().mapToDouble(pips::number).sum();
                    double value = number.doubleValue();
                    checked++;
                    if (value < 0 || value != Math.rint(value) || value > upper) {
                        bad.add(unit.id() + ": " + column.id() + " " + value + " outside [0, " + upper + "]");
                    }
                }
            }
        }
        if (checked > 0 || !bad.isEmpty()) {
            add("municipal yields", bad.isEmpty(), bad.isEmpty() ? checked + " totals checked against tile pips and coverage"
                    : String.join("; ", bad.subList(0, Math.min(5, bad.size()))));
        }
    }

    /** A missing total can reflect unavailable municipal reports even if a shared tile scored. */
    private static String tourismGap(List<Explorer.Column> seasons, int row) {
        if (seasons.size() != SEASONAL_NIGHTS.size() || seasons.stream().anyMatch(season -> season.values().get(row) != null)) {
            return null;
        }
        return seasons.stream().anyMatch(season -> "suppressed".equals(season.status().get(row)))
                ? "suppressed" : "missing";
    }

    private List<String> nationalYieldInputs(Release rel, String metric) throws IOException {
        String name = metric.substring("yield.".length());
        if (!YieldRule.NAMES.contains(name)) {
            return List.of();
        }
        String path = YieldRule.lineagePath(name);
        if (!rel.manifest().files().containsKey(path)) {
            return List.of();
        }
        List<String> inputs = new ArrayList<>();
        // verifyYields checks these operands against the installed ruleset.
        for (JsonNode input : mapper.readTree(SafeNames.within(rel.dir(), path)).path("inputs")) {
            inputs.add(YieldRule.sourceMetric(input.path("metric").asString()));
        }
        return CountryModules.nationalMetricInputs(inputs);
    }

    private void edges(Path dir, Release rel) throws Exception {
        if (!rel.manifest().files().containsKey(CROSSINGS)) {
            add("edges", true, "skipped: no " + CROSSINGS);
            return;
        }
        Path p = SafeNames.within(dir, CROSSINGS);
        JsonNode n = mapper.readTree(p.toFile());
        JsonNode tile = n.path("tile");
        int len = tile.size();
        List<String> bad = new ArrayList<>();
        if (!tile.isArray()) {
            bad.add("tile must be an array");
        }
        for (String col : List.of("dir", "road", "rail", "tunnel", "bridge", "count")) {
            if (!n.path(col).isArray() || n.path(col).size() != len) {
                bad.add("column " + col + " has " + n.path(col).size() + " entries, tile has " + len);
            }
        }
        Set<String> seen = new HashSet<>();
        boolean columnsOk = bad.isEmpty();
        for (int i = 0; i < len && columnsOk; i++) {
            var count = n.path("count").get(i);
            var road = n.path("road").get(i);
            if (!count.isIntegralNumber() || !count.canConvertToLong() || count.longValue() < 0
                    || count.longValue() > 9_007_199_254_740_991L || !(road.isNull() || road.isString())
                    || !n.path("rail").get(i).isBoolean() || !n.path("tunnel").get(i).isBoolean()
                    || !n.path("bridge").get(i).isBoolean()) {
                bad.add("row " + i + ": invalid crossing count, road or flags");
            }
            int t = tile.get(i).asInt();
            String d = n.path("dir").get(i).asString();
            if (!tile.get(i).isIntegralNumber() || !tile.get(i).canConvertToInt() || t < 0 || t >= rel.tileCount()) {
                bad.add("row " + i + ": tile " + t + " out of range");
                continue;
            }
            Direction dir2;
            try {
                dir2 = Direction.valueOf(d);
            } catch (IllegalArgumentException e) {
                bad.add("row " + i + ": dir " + d);
                continue;
            }
            if (!dir2.isCanonical()) {
                bad.add("row " + i + ": dir " + d + " is not canonical");
            }
            if (!seen.add(t + "/" + d)) {
                bad.add("duplicate canonical edge " + rel.hex(t).key() + " " + d);
            }
        }
        add("edges", bad.isEmpty(), bad.isEmpty() ? len + " canonical edges with crossings, no duplicates"
                : String.join("; ", bad.subList(0, Math.min(5, bad.size()))));
    }

    /**
     * Ruleset output: {@code terrain.passable} agrees with the
     * terrain class, and {@code edges/corridors.json} is canonical, unique, of a known kind with
     * cost ≥ 1. Every corridor edge has a crossing when both files are listed.
     */
    private void worldView(Path dir, Release rel, boolean strict) throws Exception {
        MetricValues terrain = rel.values("terrain.class");
        List<String> bad = new ArrayList<>();
        MetricValues pass = rel.values("terrain.passable");
        boolean hasCorridors = rel.manifest().files().containsKey(CORRIDORS);
        String ruleset = rel.manifest().ruleset();
        if (strict && (rel.manifest().releaseId().contains("+rules-") || ruleset != null && ruleset.startsWith("rules-"))) {
            for (String id : List.of("terrain.class", "terrain.passable")) {
                Metric metric = rel.metric(id);
                if (metric == null || !"rule".equals(metric.method()) || !"categorical".equals(metric.kind())
                        || !rel.manifest().files().containsKey("tiles/" + id + ".json")) {
                    bad.add("missing categorical rule output " + id);
                }
            }
            if (!hasCorridors) {
                bad.add("missing " + CORRIDORS);
            }
        }
        boolean compareTerrain = terrain != null && pass != null;
        int passable = 0;
        for (int t = 0; compareTerrain && t < rel.tileCount(); t++) {
            String c = terrain.code(t);
            String expected = c == null ? null
                    : dev.atlas4x.core.rules.TerrainClass.ofCode(c).passable() ? "yes" : "no";
            String actual = pass.code(t);
            if (!java.util.Objects.equals(expected, actual)) {
                bad.add("tile " + rel.hex(t).key() + ": terrain " + c + " but passable " + actual);
            }
            if ("yes".equals(actual)) {
                passable++;
            }
        }
        boolean compareCrossings = hasCorridors && rel.manifest().files().containsKey(CROSSINGS);
        int corridors = 0;
        if (hasCorridors) {
            JsonNode n = mapper.readTree(SafeNames.within(dir, CORRIDORS));
            JsonNode tile = n.path("tile");
            int len = tile.size();
            corridors = len;
            for (String col : List.of("tile", "dir", "kind", "cost")) {
                if (!n.path(col).isArray() || n.path(col).size() != len) {
                    bad.add("corridors column " + col + " must be an array of length " + len);
                }
            }
            Set<String> crossed = new HashSet<>();
            JsonNode cr = compareCrossings
                    ? mapper.readTree(SafeNames.within(dir, CROSSINGS)) : null;
            for (int i = 0; cr != null && i < cr.path("tile").size(); i++) {
                crossed.add(cr.path("tile").path(i).asInt() + "/" + cr.path("dir").path(i).asString());
            }
            Set<String> seen = new HashSet<>();
            boolean aligned = List.of("tile", "dir", "kind", "cost").stream()
                    .allMatch(col -> n.path(col).isArray() && n.path(col).size() == len);
            for (int i = 0; i < len && aligned && bad.size() < 5; i++) {
                int t = tile.get(i).asInt();
                String d = n.path("dir").get(i).asString();
                String kind = n.path("kind").get(i).asString();
                JsonNode cost = n.path("cost").get(i);
                if (!tile.get(i).isIntegralNumber() || !tile.get(i).canConvertToInt()
                        || t < 0 || t >= rel.tileCount() || !Set.of("E", "NE", "NW").contains(d)) {
                    bad.add("corridor row " + i + ": tile " + t + " dir " + d);
                    continue;
                }
                if (!seen.add(t + "/" + d)) {
                    bad.add("duplicate corridor " + rel.hex(t).key() + " " + d);
                }
                if (!Set.of("road", "rail", "road+rail").contains(kind)
                        || !cost.isNumber() || !Double.isFinite(cost.doubleValue()) || cost.doubleValue() < 1) {
                    bad.add("corridor " + rel.hex(t).key() + " " + d + ": kind " + kind + ", cost " + cost);
                }
                if (compareCrossings && !crossed.contains(t + "/" + d)) {
                    bad.add("corridor " + rel.hex(t).key() + " " + d + " has no crossing in edges/crossings.json");
                }
            }
        }
        String terrainDetail = compareTerrain ? "terrain.passable agrees with terrain.class (" + passable
                + " passable tiles)"
                : "terrain comparison skipped (needs both terrain.class and terrain.passable)";
        String crossingsDetail = compareCrossings ? "corridors backed by crossings"
                : "crossing comparison skipped (needs both " + CORRIDORS + " and " + CROSSINGS + ")";
        add("world view", bad.isEmpty(), bad.isEmpty() ? terrainDetail + "; " + corridors
                + " corridors canonical and unique; " + crossingsDetail
                : String.join("; ", bad.subList(0, Math.min(5, bad.size()))));
    }

    /** Pipeline releases only publish edges between two tiles in the bbox grid. */
    private void edgeEndpoints(Path dir, Release rel) throws Exception {
        for (String file : List.of(CROSSINGS, CORRIDORS)) {
            if (!rel.manifest().files().containsKey(file)) {
                continue;
            }
            JsonNode n = mapper.readTree(SafeNames.within(dir, file));
            for (int i = 0; i < n.path("tile").size(); i++) {
                Hex from = rel.hex(n.path("tile").get(i).asInt());
                Direction direction = Direction.valueOf(n.path("dir").get(i).asString());
                if (rel.indexOf(from.neighbour(direction)).isEmpty()) {
                    fail("edge endpoints", file + ": " + from.key() + " " + direction + " leads outside the release");
                    return;
                }
            }
        }
        add("edge endpoints", true, "all published edges connect two tiles");
    }

    private void credits(Path dir, Release rel) {
        Set<String> needed = new java.util.TreeSet<>();
        for (Metric m : rel.metrics()) {
            needed.addAll(m.sources());
        }
        if (rel.explorer() != null) {
            rel.explorer().levels().forEach(level -> level.columns().forEach(column -> needed.addAll(column.sources())));
        }
        try {
            for (JsonNode in : mapper.readTree(dir.resolve("manifest.json").toFile()).path("inputs")) {
                if (in.path("source").isString()) {
                    needed.add(in.path("source").asString());
                }
            }
        } catch (Exception e) {
            fail("credits", "cannot read manifest inputs: " + e.getMessage());
            return;
        }
        List<String> missing = needed.stream().filter(s -> rel.credit(s) == null).toList();
        List<String> noAttribution = rel.credits().stream()
                .filter(c -> c.attribution() == null || c.attribution().isBlank()).map(c -> c.source()).toList();
        boolean ok = missing.isEmpty() && noAttribution.isEmpty();
        add("credits", ok, ok ? needed.size() + " sources (metrics, Explorer and manifest inputs), all credited with attribution"
                : "missing credits " + missing + ", empty attribution " + noAttribution);
    }

    /**
     * The licence gate for {@code public} releases (same checks as {@code atlas publish --audience public}); local
     * releases pass with a note. An unknown audience fails.
     */
    public void licenceGate(Path dir, Release rel, Registry registry) {
        String audience = rel.manifest().audience();
        if (LicenceGate.LOCAL.equals(audience)) {
            add("licence gate", true, "audience local: the gate applies to public releases only");
            return;
        }
        if (!LicenceGate.PUBLIC.equals(audience)) {
            fail("licence gate", "manifest.audience must be local or public, not " + audience);
            return;
        }
        guard("licence gate", () -> {
            List<String> problems = LicenceGate.check(dir, registry);
            add("licence gate", problems.isEmpty(), problems.isEmpty()
                    ? "audience public: " + rel.credits().size() + " credited sources redistributable, verified, "
                            + "attributions, required notices and change notes present; no GISCO boundaries"
                    : String.join("; ", problems));
        });
    }

    // ------------------------------------------------------------------------------------------ facts database

    /** Conservation per source zone and consistency of the release with the facts schema. */
    public void verifyFacts(Release rel, Db db, String schema) {
        FactsSchema.check(schema);
        boolean reconciled;
        try {
            reconciled = db.tableExists(schema, "run");
        } catch (Exception e) {
            fail("facts schema", "database not reachable: " + e.getMessage());
            return;
        }
        add("facts schema", reconciled, reconciled ? schema
                : "schema " + schema + " has no reconciled facts (run atlas reconcile)");
        if (!reconciled) {
            return;
        }
        guard("population conservation", () -> conservation(db, schema, "pop.total", "population conservation",
                "o.zone_id NOT LIKE 'census:%'", "municipalities"));
        guard("gdp conservation", () -> conservation(db, schema, "gdp.total", "gdp conservation", "true",
                "NUTS-3 regions"));
        if (rel != null) {
            guard("release vs facts", () -> releaseVsFacts(rel, db, schema));
            if (rel.manifest().files().containsKey(WonderFeature.FILE)) {
                guard("wonder facts", () -> {
                    String stored = (String) db.scalar("SELECT payload FROM " + schema + ".wonder_features");
                    boolean same = Files.readString(rel.dir().resolve(WonderFeature.FILE))
                            .equals(stored);
                    add("wonder facts", same, same ? "matches reconciled wonder facts" : "differs from reconciled facts");
                });
            }
        }
    }

    private void conservation(Db db, String schema, String metric, String name, String zoneFilter, String what)
            throws Exception {
        List<Map<String, Object>> rows = db.query("""
                SELECT o.zone_id, o.value AS source, coalesce(sum(a.value), 0) AS allocated, count(a.*) AS rows
                FROM S.observation o LEFT JOIN S.allocation a ON a.metric_id = o.metric_id AND a.zone_id = o.zone_id
                WHERE o.metric_id = ? AND FILTER
                GROUP BY o.zone_id, o.value ORDER BY o.zone_id
                """.replace("S.", schema + ".").replace("FILTER", zoneFilter), metric);
        List<String> bad = new ArrayList<>();
        double worst = 0;
        double source = 0;
        double allocated = 0;
        for (Map<String, Object> r : rows) {
            double s = ((Number) r.get("source")).doubleValue();
            double a = ((Number) r.get("allocated")).doubleValue();
            source += s;
            allocated += a;
            double rel = s == 0 ? Math.abs(a) : Math.abs(a - s) / s;
            worst = Math.max(worst, rel);
            if (((Number) r.get("rows")).longValue() == 0 || rel > CONSERVATION_TOLERANCE) {
                bad.add(r.get("zone_id") + ": source " + s + ", allocated " + a);
            }
        }
        boolean ok = !rows.isEmpty() && bad.isEmpty();
        add(name, ok, ok ? String.format(Locale.ROOT, "%d %s, Σ source %.2f = Σ allocated %.2f; max relative "
                + "deviation %.1e (limit %.0e)", rows.size(), what, source, allocated, worst, CONSERVATION_TOLERANCE)
                : rows.isEmpty() ? "no observations for " + metric : String.join("; ", bad.subList(0,
                        Math.min(5, bad.size()))));
    }

    private void releaseVsFacts(Release rel, Db db, String schema) throws Exception {
        List<String> bad = new ArrayList<>();
        long tiles = db.count("SELECT count(*) FROM " + schema + ".tile");
        if (tiles != rel.tileCount()) {
            bad.add("tiles: facts " + tiles + ", release " + rel.tileCount());
        }
        long frags = db.count("SELECT count(*) FROM " + schema + ".fragment");
        if (frags != rel.fragments().tile().length) {
            bad.add("fragments: facts " + frags + ", release " + rel.fragments().tile().length);
        }
        StringBuilder detail = new StringBuilder();
        // per tile address: the published value is the facts value under the release rounding (roundPositive), and
        // the status is the same; so swapping values between tiles or losing a status fails
        List<String> comparedMetrics = List.of("gdp.total", "pop.density", "pop.total");
        for (String metric : comparedMetrics) {
            MetricValues v = rel.values(metric);
            if (v == null) {
                bad.add(metric + " missing in the release");
                continue;
            }
            int decimals = dev.atlas4x.cli.facts.MetricCatalog.metric(metric).decimals();
            List<String> diffs = new ArrayList<>();
            double sum = 0;
            int present = 0;
            int compared = 0;
            for (Map<String, Object> r : db.query("SELECT t.q, t.r, m.value, m.status FROM " + schema + ".tile t JOIN "
                    + schema + ".tile_metric m ON m.tile_idx = t.idx AND m.metric_id = ? ORDER BY t.idx", metric)) {
                compared++;
                Hex h = new Hex(((Number) r.get("q")).intValue(), ((Number) r.get("r")).intValue());
                var idx = rel.indexOf(h);
                if (idx.isEmpty()) {
                    diffs.add(h.key() + " not in the release");
                    continue;
                }
                int t = idx.getAsInt();
                Object fv = r.get("value");
                String fs = (String) r.get("status");
                if (!java.util.Objects.equals(fs, v.status(t)) || (fv == null) != v.isNull(t)) {
                    diffs.add(h.key() + ": facts " + fv + "/" + fs + ", release "
                            + (v.isNull(t) ? "null" : v.number(t)) + "/" + v.status(t));
                    continue;
                }
                if (fv == null) {
                    continue;
                }
                double expected = dev.atlas4x.core.stats.Rounding.roundPositive(((Number) fv).doubleValue(), decimals)
                        .doubleValue();
                if (expected != v.number(t)) {
                    diffs.add(h.key() + ": facts " + fv + " → " + expected + ", release " + v.number(t));
                }
                sum += v.number(t);
                present++;
            }
            if (compared != rel.tileCount()) {
                diffs.add("facts have " + compared + " tiles, the release " + rel.tileCount());
            }
            if (!diffs.isEmpty()) {
                bad.add(metric + ": " + diffs.size() + " tiles differ: " + String.join("; ",
                        diffs.subList(0, Math.min(5, diffs.size()))));
            }
            detail.append(String.format(Locale.ROOT, "%s Σ %.2f (%d tiles); ", metric, sum, present));
        }
        add("release vs facts", bad.isEmpty(), bad.isEmpty() ? detail + String.join(", ", comparedMetrics)
                + " values (after release rounding) and statuses match by tile address; tile and fragment counts match"
                : String.join("; ", bad));
    }

    // ------------------------------------------------------------------------------------------ facts identity

    /**
     * One facts id = one data state.
     * <ul>
     *   <li>{@code facts digest}: {@code manifest.factsDigest} equals the digest computed from the release
     *       ({@link FactsDigest}, licence flags from {@code sources}). A release without {@code factsDigest} (legacy
     *       format v1, published before facts digests) or with a digest of definition 1 ({@link
     *       FactsDigest#version1}) is reported as {@code LEGACY} (a warning) unless {@code strict}, where it
     *       fails.</li>
     *   <li>{@code facts registry}: the facts id is registered in {@code facts} as active, for the release's world,
     *       with this digest. A retired, unregistered or differently registered id fails (a legacy release: LEGACY
     *       unless {@code strict}).</li>
     *   <li>{@code facts id}: every release in {@code releasesDir} with the same {@code manifest.facts} has the same
     *       digest (computed from its files).</li>
     * </ul>
     */
    public void factsIdentity(Path dir, Release rel, Path releasesDir, Registry sources, FactsRegistry facts,
            boolean strict) {
        String recorded;
        String computed;
        String version1;
        try {
            recorded = FactsDigest.recorded(dir);
            FactsDigest.Basis basis = FactsDigest.read(dir);
            computed = FactsDigest.of(basis, FactsDigest.licences(sources));
            version1 = FactsDigest.version1(basis);
        } catch (Exception e) {
            fail("facts digest", e.getClass().getSimpleName() + ": " + e.getMessage());
            return;
        }
        // legacy: no digest (format v1 before facts digests) or the digest of definition 1 (facts files only)
        boolean legacy = recorded == null || recorded.equals(version1) && !recorded.equals(computed);
        guard("facts digest", () -> {
            int n = FactsDigest.factsFiles(dir).size();
            if (legacy) {
                String text = (recorded == null
                        ? "manifest.json has no factsDigest (legacy v1, published before facts digests)"
                        : "manifest.factsDigest " + recorded + " is of digest definition 1 (facts files only)")
                        + "; computed " + computed + " over " + n
                        + " facts files, metric semantics, grid, inputs and licences";
                if (strict) {
                    fail("facts digest", text + " (--strict)");
                } else {
                    legacy("facts digest", text);
                }
            } else {
                add("facts digest", recorded.equals(computed), recorded.equals(computed)
                        ? recorded + " = digest of the " + n + " facts files, metric semantics, grid, inputs and "
                                + "licence flags"
                        : "manifest " + recorded + ", computed " + computed + " (facts files, metric semantics, grid, "
                                + "inputs or licence flags in sources.yaml changed)");
            }
        });
        guard("facts registry", () -> {
            String factsId = rel.manifest().facts();
            String world = mapper.readTree(dir.resolve("manifest.json").toFile()).path("world").asString(null);
            if (factsId == null) {
                fail("facts registry", "manifest.json has no facts id");
                return;
            }
            String digest = legacy ? computed : recorded;
            FactsRegistry.Decision d = facts.check(factsId, world, digest);
            if (d == FactsRegistry.Decision.OK) {
                add("facts registry", true, "facts id " + factsId + " is registered as active for world " + world
                        + " with this digest");
            } else if (legacy && !strict) {
                legacy("facts registry", d + ": " + facts.explain(d, factsId, world, digest, null));
            } else {
                fail("facts registry", d + ": " + facts.explain(d, factsId, world, digest, null));
            }
        });
        guard("facts id", () -> {
            String factsId = rel.manifest().facts();
            if (factsId == null) {
                fail("facts id", "manifest.json has no facts id");
                return;
            }
            List<String> same = new ArrayList<>();
            List<String> other = new ArrayList<>();
            List<Path> siblings;
            try (Stream<Path> s = Files.list(releasesDir)) {
                siblings = s.filter(p -> !p.getFileName().toString().startsWith("."))
                        .filter(p -> Files.isRegularFile(p.resolve("manifest.json"))).sorted().toList();
            }
            for (Path p : siblings) {
                JsonNode m = mapper.readTree(p.resolve("manifest.json").toFile());
                if (!factsId.equals(m.path("facts").asString(null))) {
                    continue;
                }
                String d;
                try {
                    d = FactsDigest.of(p, sources);
                } catch (Exception e) {
                    d = "unreadable (" + e.getMessage() + ")";
                }
                (computed.equals(d) ? same : other).add(p.getFileName() + (computed.equals(d) ? "" : " " + d));
            }
            add("facts id", other.isEmpty(), other.isEmpty()
                    ? "facts " + factsId + ": " + same.size() + " release(s) in " + releasesDir.getFileName()
                            + " share the digest (" + String.join(", ", same) + ")"
                    : "facts " + factsId + " identifies different data states: this release " + computed + ", "
                            + String.join("; ", other));
        });
    }

    /**
     * Manifest inputs must equal the consumed tuples in the reconcile run and appear in the lock or curation pins.
     * Older runs have only source-level lineage in {@code run.stage_snapshots}.
     */
    public void inputsLineage(Path dir, Release rel, Db db, String schema, Workspace ws) {
        FactsSchema.check(schema);
        Path lockFile = ws.paths().lockFile(ws.world().stagingWorldId());
        guard("inputs lineage", () -> {
            Map<String, Object> run = db.one("SELECT inputs::text AS inputs, stage_snapshots::text AS s FROM "
                    + schema + ".run");
            JsonNode recorded = mapper.readTree((String) run.get("inputs"));
            JsonNode manifestInputs = mapper.readTree(dir.resolve("manifest.json")).path("inputs");
            if (recorded.isObject()) {
                InputLineage lineage = InputLineage.read(recorded);
                List<String> problems = new ArrayList<>(lineage.check(manifestInputs));
                String stagingId = ws.world().stagingWorldId();
                World staging = stagingId.equals(ws.world().id()) ? ws.world()
                        : World.load(ws.paths().worldFile(stagingId));
                Set<InputLineage.Input> pinned = new HashSet<>();
                LockFile.withReusedInputs(staging, LockFile.read(lockFile, stagingId).byKey()).values()
                        .forEach(entry -> pinned.add(InputLineage.Input.from(entry)));
                var consumed = lineage.consumed();
                int lockCount = pinned.size();
                for (var country : CountryModules.full(ws.world())) {
                    pinned.addAll(country.curatedInputPins(ws.paths().root(), consumed));
                }
                for (InputLineage.Input input : consumed) {
                    if (!pinned.contains(input)) {
                        problems.add("no matching input pin: " + input.tuple());
                    }
                    if (rel.credit(input.source()) == null) {
                        problems.add("not credited: " + input.source());
                    }
                }
                add("inputs lineage", problems.isEmpty(), problems.isEmpty() ? consumed.size()
                        + " inputs match the consumed tuples and " + lockFile.getFileName()
                        + (pinned.size() > lockCount ? " plus the repository curation pins" : "")
                        : String.join("; ", problems.subList(0, Math.min(8, problems.size()))));
                return;
            }
            Set<String> consumed = new java.util.TreeSet<>();
            mapper.readTree((String) run.get("s")).propertyNames().forEach(consumed::add);
            Set<String> expected = new java.util.TreeSet<>();
            Set<String> pinned = new java.util.TreeSet<>();
            for (JsonNode e : mapper.readTree(lockFile.toFile()).path("inputs")) {
                String key = e.path("source").asString() + "/" + e.path("asset").asString() + "/"
                        + e.path("file").asString() + " " + e.path("sha256").asString();
                pinned.add(key);
                if (consumed.contains(e.path("source").asString())) {
                    expected.add(key);
                }
            }
            Set<String> listed = new java.util.TreeSet<>();
            Set<String> sources = new java.util.TreeSet<>();
            for (JsonNode e : manifestInputs) {
                listed.add(e.path("source").asString() + "/" + e.path("asset").asString() + "/"
                        + e.path("file").asString() + " " + e.path("sha256").asString());
                sources.add(e.path("source").asString());
            }
            List<String> bad = new ArrayList<>();
            listed.stream().filter(k -> !pinned.contains(k)).forEach(k -> bad.add("no lock entry: " + k));
            listed.stream().filter(k -> pinned.contains(k) && !expected.contains(k))
                    .forEach(k -> bad.add("not read by reconcile: " + k));
            expected.stream().filter(k -> !listed.contains(k)).forEach(k -> bad.add("unaccounted input: " + k));
            sources.stream().filter(s -> rel.credit(s) == null).forEach(s -> bad.add("not credited: " + s));
            add("inputs lineage", bad.isEmpty(), bad.isEmpty() ? listed.size() + " manifest inputs = the lock entries "
                    + "of the " + consumed.size() + " sources reconcile read (" + lockFile.getFileName()
                    + "), all credited" : String.join("; ", bad.subList(0, Math.min(8, bad.size()))));
        });
    }

    // ------------------------------------------------------------------------------------------ rebuild

    /** Compares the file set and sha256 of two releases. */
    public void compareReleases(Path published, Path rebuilt) throws Exception {
        Map<String, String> a = hashes(published);
        Map<String, String> b = hashes(rebuilt);
        List<String> diff = new ArrayList<>();
        Set<String> all = new java.util.TreeSet<>(a.keySet());
        all.addAll(b.keySet());
        for (String f : all) {
            if (!a.containsKey(f)) {
                diff.add("only in rebuild: " + f);
            } else if (!b.containsKey(f)) {
                diff.add("only in release: " + f);
            } else if (!a.get(f).equals(b.get(f))) {
                diff.add("differs: " + f);
            }
        }
        add("rebuild reproducible", diff.isEmpty(), diff.isEmpty() ? all.size()
                + " files byte-identical after reconcile + publish from scratch" : String.join("; ", diff));
    }

    static Map<String, String> hashes(Path dir) throws Exception {
        Map<String, String> m = new HashMap<>();
        try (Stream<Path> s = Files.walk(dir)) {
            for (Path p : s.filter(Files::isRegularFile).toList()) {
                m.put(dir.relativize(p).toString().replace('\\', '/'), Files2.sha256(p));
            }
        }
        return m;
    }
}
