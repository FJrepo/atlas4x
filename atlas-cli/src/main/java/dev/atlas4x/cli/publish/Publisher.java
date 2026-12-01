package dev.atlas4x.cli.publish;

import dev.atlas4x.cli.country.CountryModules;
import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.common.InputLineage;
import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.release.LakeOverview;
import dev.atlas4x.cli.release.ReliefInventory;
import dev.atlas4x.cli.common.Workspace;
import dev.atlas4x.cli.facts.FactsSchema;
import dev.atlas4x.cli.facts.EnvironmentMetrics;
import dev.atlas4x.cli.facts.MetricCatalog;
import dev.atlas4x.cli.facts.MetricCatalog.LensDef;
import dev.atlas4x.cli.facts.MetricCatalog.MetricDef;
import dev.atlas4x.cli.publish.explorer.ExplorerWriter;
import dev.atlas4x.cli.registry.Registry;
import dev.atlas4x.cli.release.LakeFeature;
import dev.atlas4x.cli.release.LakeShape;
import dev.atlas4x.cli.release.UnescoFeature;
import dev.atlas4x.cli.release.WonderFeature;
import dev.atlas4x.cli.release.ReleaseAliases.RulesetStamp;
import dev.atlas4x.cli.release.ReleaseId;
import dev.atlas4x.cli.release.ReleaseReader;
import dev.atlas4x.cli.rules.Ruleset;
import dev.atlas4x.cli.stage.Db;
import dev.atlas4x.cli.stage.DbLease;
import dev.atlas4x.cli.world.World;
import dev.atlas4x.core.grid.GridSpec;
import dev.atlas4x.core.grid.Hex;
import dev.atlas4x.core.grid.HexGrid;
import dev.atlas4x.core.stats.ClassBreaks;
import dev.atlas4x.core.stats.Rounding;
import java.io.IOException;
import java.math.BigDecimal;
import java.math.BigInteger;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.function.Consumer;
import java.util.stream.Stream;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * {@code atlas publish}: facts schema {@code w_<world>} → release directory per docs/release-format.md. Output is
 * deterministic (stable ordering, fixed decimals, no timestamps), so the same facts give byte-identical files.
 * The facts id is the world's {@code release.facts}; its {@link FactsDigest} must match the committed
 * {@link FactsRegistry} ({@code worlds/facts-registry.json}: one facts id = one data state, independent of what is
 * already in the releases directory), and the release is installed by {@link ReleaseInstaller}: written to a
 * temporary sibling directory, validated with {@link ReleaseReader}, renamed into a new directory (never over a live
 * one) and only then listed in {@code index.json}, all under the {@link ReleaseLock} of the releases directory.
 */
public final class Publisher {

    /** Coordinates in release files: 0.1 m. */
    static final int COORD_DECIMALS = 1;
    static final int SHARE_DECIMALS = 4;
    static final int CLASSES = 6;
    static final String OSM_COPYRIGHT = LicenceGate.OSM_COPYRIGHT;

    private final Workspace ws;
    private final World world;
    private final Db db;
    private final String schema;
    private final Consumer<String> log;
    private final Ruleset ruleset;
    private final String audience;
    private String factsIdOverride;
    private BigInteger releaseRevision;
    private boolean mapView = true;
    private boolean lakeShapes = true;
    private boolean lakeOverview = true;
    private boolean reliefInventory = true;

    /** A facts-only publisher ({@code <facts>+facts}). */
    public Publisher(Workspace ws, Db db, String schema, Consumer<String> log) {
        this(ws, db, schema, null, log);
    }

    /**
     * A publisher of the world view {@code <facts>+<ruleset id>} when {@code ruleset} is not null: all facts plus the
     * derived terrain, passability and corridors ({@code atlas derive} must have run with the same ruleset file).
     */
    public Publisher(Workspace ws, Db db, String schema, Ruleset ruleset, Consumer<String> log) {
        this(ws, db, schema, ruleset, LicenceGate.LOCAL, log);
    }

    /**
     * @param audience {@code local} (may use every lawfully obtained source) or {@code public} (licence gate, release
     *                 id suffix {@code -public}); recorded in {@code manifest.audience}
     */
    public Publisher(Workspace ws, Db db, String schema, Ruleset ruleset, String audience, Consumer<String> log) {
        if (!LicenceGate.AUDIENCES.contains(audience)) {
            throw new IllegalArgumentException("audience must be local or public: " + audience);
        }
        this.ws = ws;
        this.world = ws.world();
        this.db = db;
        this.schema = FactsSchema.check(schema);
        this.ruleset = ruleset;
        this.audience = audience;
        this.log = log;
        this.releaseRevision = world.releaseRevision();
    }

    /**
     * Uses {@code factsId} instead of choosing one ({@code atlas verify --rebuild} rebuilds a release under the facts
     * id it was published with). Returns this.
     */
    public Publisher factsId(String factsId) {
        this.factsIdOverride = factsId;
        return this;
    }

    /** Rebuilds a release with its original revision, even when the world has advanced. */
    public Publisher releaseRevision(BigInteger revision) {
        this.releaseRevision = revision;
        return this;
    }

    /** Rebuilds a pre-extension release without adding presentation files it did not advertise. */
    public Publisher mapView(boolean enabled) {
        this.mapView = enabled;
        return this;
    }

    /** Rebuilds an older lake edition without adding the optional geometry file. */
    public Publisher lakeShapes(boolean enabled) {
        this.lakeShapes = enabled;
        return this;
    }

    /** The release id for the world's base facts id. */
    public String releaseId() {
        return releaseId(FactsSchema.factsId(world));
    }

    /** {@code <factsId>+<edition>[.r<N>][-public]}. */
    public String releaseId(String factsId) {
        return new ReleaseId(factsId, ruleset == null ? "facts" : ruleset.id(), releaseRevision,
                LicenceGate.PUBLIC.equals(audience)).toString();
    }

    /**
     * How {@link #publish} checks the facts id against the facts registry.
     *
     * @param file     the registry file ({@code worlds/facts-registry.json})
     * @param register add the facts id (status active, with this digest) when it is not registered yet
     * @param note     the note of a new entry (may be null)
     */
    public record Registration(Path file, boolean register, String note) {

        /** The registry of the workspace's repository, without registering. */
        public static Registration of(Workspace ws) {
            return new Registration(FactsRegistry.file(ws.paths().root()), false, null);
        }
    }

    /** As {@link #publish(Path, Registration)} with the workspace's facts registry, without registering. */
    public Path publish(Path releasesDir) throws Exception {
        return publish(releasesDir, Registration.of(ws));
    }

    /**
     * Writes the release into a temporary directory, computes its facts digest, checks the facts id against the facts
     * registry (refused with {@link FactsRegistry.Refused} when it is retired, registered with another digest or for
     * another world, or not registered and {@code registration.register()} is false),
     * and installs it as {@code <releasesDir>/<releaseId>/} ({@link ReleaseInstaller}). Returns that directory.
     */
    public Path publish(Path releasesDir, Registration registration) throws Exception {
        return publish(releasesDir, registration, stage -> { });
    }

    Path publish(Path releasesDir, Registration registration, ReleaseInstaller.Hook hook) throws Exception {
        Files.createDirectories(releasesDir);
        String factsId = factsIdOverride != null ? factsIdOverride : FactsSchema.factsId(world);
        String releaseId = releaseId(factsId);
        ReleaseId.parse(releaseId);
        Path tmp = releasesDir.resolve("." + releaseId + ".tmp-" + ProcessHandle.current().pid() + "-"
                + Thread.currentThread().threadId());
        deleteTree(tmp);
        try {
            Content c;
            try (var lease = DbLease.shared(db, schema)) {
                c = writeContent(tmp, factsId, false);
            }
            String digest = digest(c);
            try (ReleaseLock lock = ReleaseLock.acquire(releasesDir);
                    ReleaseLock registryLock = registration.register()
                            ? ReleaseLock.acquireRegistry(registration.file()) : null) {
                FactsRegistry pending = checkRegistry(registration, factsId, digest);
                writeManifest(tmp, c, factsId, digest);
                log.accept("Facts " + factsId + " (" + digest + ") → release " + releaseId);
                Path defaultFile = ws.paths().root().resolve("rulesets/default").resolve(Ruleset.FILE_NAME);
                RulesetStamp stamp = ruleset == null ? null : new RulesetStamp(ruleset.sha256(),
                        Files.isRegularFile(defaultFile) && Files.isSameFile(defaultFile, ruleset.file()));
                var update = pending == null ? null : new ReleaseInstaller.RegistryUpdate(registration.file(), pending);
                ReleaseInstaller.install(tmp, releasesDir, releaseId, indexTitle(), LicenceGate.PUBLIC.equals(audience)
                        ? ws.registry() : null, log, hook, c.lineage(), world.id(), stamp, update);
                if (pending != null) {
                    log.accept("Registered facts id " + factsId + " (" + digest + ") in "
                            + registration.file() + ": commit this file");
                }
                try {
                    ReleaseInstaller.removeStaleTemporaries(releasesDir, log);
                } catch (IOException e) {
                    log.accept("Cannot clean stale publish directories: " + e.getMessage());
                }
                return releasesDir.resolve(releaseId);
            }
        } finally {
            deleteTree(tmp);
        }
    }

    /**
     * The facts registry decision for {@code factsId} with {@code digest}: OK when registered as active with this
     * digest; a new id is prepared for registration only with {@code registration.register()}; everything
     * else is refused. A registration holds the registry lock from this read through validation and the atomic
     * save, which follows release installation.
     */
    private FactsRegistry checkRegistry(Registration registration, String factsId, String digest) throws IOException {
        Path file = registration.file();
        FactsRegistry registry = FactsRegistry.load(file);
        FactsRegistry.Decision d = registry.check(factsId, world.id(), digest);
        if (d == FactsRegistry.Decision.OK) {
            log.accept("Facts id " + factsId + " is registered with this digest (" + file.getFileName() + ")"
                    + (registration.register() ? "; --register: nothing to do" : ""));
            return null;
        }
        if (d == FactsRegistry.Decision.UNREGISTERED && registration.register()) {
            return registry.with(new FactsRegistry.Entry(factsId, world.id(), digest, FactsRegistry.ACTIVE,
                    registration.note()));
        }
        throw new FactsRegistry.Refused(d, registry.explain(d, factsId, world.id(), digest, file));
    }

    /** The facts digest of written content ({@link FactsDigest}; licence flags from the workspace's sources.yaml). */
    String digest(Content c) {
        ObjectMapper plain = new ObjectMapper();
        return FactsDigest.of(new FactsDigest.Basis(c.files(), plain.valueToTree(c.metrics()),
                plain.valueToTree(grid()), plain.valueToTree(inputs(c.lineage()))),
                FactsDigest.licences(ws.registry()));
    }

    /** The release files except the manifest, and what the manifest needs. */
    record Content(Map<String, String> files, List<Map<String, Object>> metrics,
            InputLineage lineage, String toolchainJson, Map<String, Object> mapView, Map<String, Object> relief) {
    }

    /**
     * Writes all release files into {@code dir} (created; must be empty or missing), the manifest with the facts id
     * set by {@link #factsId(String)} or else the world's base facts id. Returns the file hashes (without the
     * manifest).
     */
    public Map<String, String> writeTo(Path dir) throws Exception {
        return writeTo(dir, false);
    }

    /** Rebuild an installed edition in scratch, including the device field for earlier public bundles that had it. */
    public Map<String, String> writeTo(Path dir, boolean legacyReliefDevice) throws Exception {
        String factsId = factsIdOverride != null ? factsIdOverride : FactsSchema.factsId(world);
        Content c;
        try (var lease = DbLease.shared(db, schema)) {
            c = writeContent(dir, factsId, legacyReliefDevice);
        }
        writeManifest(dir, c, factsId, digest(c));
        return c.files();
    }

    /** Rebuild with the exact optional presentation indexes of the installed edition. */
    public Publisher presentationIndexes(boolean overview, boolean inventory) {
        this.lakeOverview = overview;
        this.reliefInventory = inventory;
        return this;
    }

    private void writeManifest(Path dir, Content c, String factsId, String digest) throws Exception {
        Map<String, String> files = new TreeMap<>(c.files());
        Map<String, Long> sizes = new TreeMap<>();
        for (String path : files.keySet()) {
            sizes.put(path, Files.size(dir.resolve(path)));
        }
        if (reliefInventory && c.relief() != null) {
            var hashes = new TreeMap<String, String>();
            var lengths = new TreeMap<String, Long>();
            for (String tile : files.keySet().stream().filter(ReliefInventory::tile).toList()) {
                hashes.put(tile, files.remove(tile));
                lengths.put(tile, sizes.remove(tile));
            }
            write(dir, files, ReliefInventory.FILE, new TreeMap<>(Map.of("files", hashes, "sizes", lengths)));
            sizes.put(ReliefInventory.FILE, Files.size(dir.resolve(ReliefInventory.FILE)));
            c.files().put(ReliefInventory.FILE, files.get(ReliefInventory.FILE));
        }
        write(dir, files, "manifest.json", manifest(files, sizes, c.lineage(), c.toolchainJson(), factsId,
                digest, c.mapView(), c.relief()));
    }

    private Content writeContent(Path dir, String factsId, boolean legacyReliefDevice) throws Exception {
        Files.createDirectories(dir);
        DerivedData derived = ruleset == null ? null : DerivedData.read(db, schema, ruleset);
        Map<String, Object> run = db.one("SELECT inputs::text AS inputs, access_dates::text AS access_dates, "
                + "toolchain::text AS toolchain, stage_snapshots::text AS snapshots FROM " + schema + ".run");
        JsonNode recorded = Mappers.JSON.readTree((String) run.get("inputs"));
        if (!recorded.isObject()) {
            throw new IllegalStateException("Facts have no per-layer input lineage (re-run atlas reconcile --world "
                    + world.id() + ")");
        }
        InputLineage lineage = InputLineage.read(recorded);
        Map<String, String> files = new TreeMap<>();
        Set<String> used = new TreeSet<>();
        lineage.consumed().forEach(input -> used.add(input.source()));
        Map<String, Object> reliefIndex = relief(dir, files, used, factsId, (String) run.get("snapshots"),
                legacyReliefDevice);

        TileData tiles = tiles();
        write(dir, files, "tiles/index.json", tiles.index());
        write(dir, files, "tiles/country-shares.json", tiles.shares());
        List<Map<String, Object>> metricsJson = new ArrayList<>();
        var factMetrics = new ArrayList<>(MetricCatalog.METRICS);
        if (world.gdpByWorkplace()) {
            factMetrics.replaceAll(metric -> "gdp.total".equals(metric.id()) ? MetricCatalog.WORKPLACE_GDP : metric);
        }
        CountryModules.full(world).stream().flatMap(c -> c.metrics().stream())
                .filter(m -> lineage.layers().containsKey("tiles/" + m.id() + ".json"))
                .forEach(factMetrics::add);
        var populationPeriods = populationReferencePeriods();
        for (MetricDef m : factMetrics) {
            MetricFile f = metric(m, tiles.count());
            String path = "tiles/" + m.id() + ".json";
            write(dir, files, path, f.json());
            var periods = switch (m.id()) {
                case "pop.total", "pop.density" -> populationPeriods;
                default -> List.<Map<String, String>>of();
            };
            metricsJson.add(catalogue(m, f.breaks(), lineage.sourcesFor(path), periods));
        }
        List<Map<String, Object>> lenses = lenses(factMetrics);
        if (derived != null) {
            for (DerivedData.MetricFile f : derived.metricFiles()) {
                write(dir, files, "tiles/" + f.id() + ".json", f.json());
            }
            metricsJson.addAll(derived.catalogue());
            lenses.addAll(0, derived.lenses());
        }
        write(dir, files, "lenses.json", lenses);
        write(dir, files, "tiles/fragments.json", fragments());
        write(dir, files, "admin/units.json", units(world.publishesMunicipalityStatus(factsId)));
        ExplorerWriter.write(db, schema, world, ruleset == null ? null : ruleset.id(), lineage,
                ruleset == null ? Map.of() : ruleset.yields(),
                (path, json) -> write(dir, files, path, json));
        for (String layer : db.query("SELECT DISTINCT layer FROM " + schema + ".line_feature ORDER BY layer")
                .stream().map(r -> (String) r.get("layer")).toList()) {
            write(dir, files, "lines/" + layer + ".json", lineLayer(layer));
        }
        for (var derivedLine : LineLod.derive(dir, files.keySet()).entrySet()) {
            write(dir, files, derivedLine.getKey(), derivedLine.getValue());
        }
        write(dir, files, "edges/crossings.json", crossings());
        if (lineage.layers().containsKey(UnescoFeature.FILE)) {
            write(dir, files, UnescoFeature.FILE, unescoFeatures());
        }
        if (derived != null) {
            YieldData.write(db, schema, ruleset, tiles.count(), lineage, files.keySet(), metricsJson,
                    (path, json) -> write(dir, files, path, json));
        }
        write(dir, files, "metrics.json", metricsJson);
        if (lineage.layers().containsKey(WonderFeature.FILE)) {
            writeText(dir, files, WonderFeature.FILE,
                    (String) db.scalar("SELECT payload FROM " + schema + ".wonder_features"));
        }
        if (derived != null) {
            write(dir, files, "edges/corridors.json", derived.corridors());
            if (ruleset.lakeMinAreaKm2() != null) {
                write(dir, files, LakeFeature.FILE, derived.lakes());
                if (lakeShapes && ruleset.lakeTotalArea()) {
                    String shapes = LakeShapeData.read(db, schema, ruleset.id());
                    writeText(dir, files, LakeShape.FILE, shapes);
                    if (lakeOverview) {
                        writeText(dir, files, LakeOverview.FILE,
                                Mappers.JSON.writeValueAsString(LakeOverview.from(Mappers.JSON.readTree(shapes))) + "\n");
                    }
                }
            }
        }
        write(dir, files, "credits.json", credits(used, (String) run.get("access_dates")));
        Map<String, Object> view = mapView ? MapView.derive(dir, files.keySet(), world.gridId(),
                world.countries().stream().filter(c -> "full".equals(c.role())).map(World.Country::code)
                        .collect(java.util.stream.Collectors.toSet()),
                (path, json) -> write(dir, files, path, json)) : null;
        return new Content(files, metricsJson, lineage, (String) run.get("toolchain"), view, reliefIndex);
    }

    /** Copies the world's relief product into {@code relief/} (see {@link Relief}); null when not published. */
    private Map<String, Object> relief(Path dir, Map<String, String> files, Set<String> used, String factsId,
            String snapshots, boolean legacyReliefDevice) throws Exception {
        boolean publicAudience = LicenceGate.PUBLIC.equals(audience);
        String pin = world.reliefDigest(factsId, releaseRevision, publicAudience);
        if (pin == null) {
            return null;
        }
        if (!used.contains(Relief.SOURCE)) {
            throw new IllegalStateException("relief needs the " + Relief.SOURCE + " credit, but the facts do not "
                    + "consume that source");
        }
        String staged = Files2.sha256(Relief.factsDem(db, Mappers.JSON.readTree(snapshots), ws.paths().root()));
        Path current = Relief.productDir(ws.paths().root(), world.id());
        String productPin = world.reliefDigest(factsId, releaseRevision, false);
        return Relief.writePinned(current, world.id(), staged, world.bbox().epsg3035WithHalo(0),
                pin, productPin == null ? pin : productPin, publicAudience && !legacyReliefDevice, dir, files, log);
    }

    private List<Map<String, Object>> unescoFeatures() throws Exception {
        return db.query("SELECT id, qid, tile_idx, de, en, x, y FROM " + schema
                + ".unesco_feature ORDER BY id COLLATE \"C\"").stream().map(row -> {
                    Map<String, Object> feature = new LinkedHashMap<>();
                    feature.put("id", row.get("id"));
                    feature.put("qid", row.get("qid"));
                    feature.put("tile", row.get("tile_idx"));
                    feature.put("name", label((String) row.get("de"), (String) row.get("en")));
                    // Preserve the point-to-hex result at tile boundaries.
                    feature.put("x", JsonText.num(BigDecimal.valueOf(((Number) row.get("x")).doubleValue())));
                    feature.put("y", JsonText.num(BigDecimal.valueOf(((Number) row.get("y")).doubleValue())));
                    return feature;
                }).toList();
    }

    private void write(Path dir, Map<String, String> files, String rel, Object json) throws IOException {
        writeText(dir, files, rel, JsonText.write(json));
    }

    private void writeText(Path dir, Map<String, String> files, String rel, String text) throws IOException {
        Path p = dir.resolve(rel);
        Files.createDirectories(p.getParent());
        Files.writeString(p, text);
        if (!rel.equals("manifest.json")) {
            files.put(rel, "sha256:" + Files2.sha256(text));
        }
        log.accept(String.format("  %-34s %,10d bytes", rel, text.getBytes(java.nio.charset.StandardCharsets.UTF_8).length));
    }

    // ---------------------------------------------------------------------------------------------- tiles

    record TileData(int count, Map<String, Object> index, Map<String, Object> shares) {
    }

    private TileData tiles() throws Exception {
        List<Map<String, Object>> rows = db.query("SELECT idx, q, r FROM " + schema + ".tile ORDER BY idx");
        int n = rows.size();
        List<Integer> qs = new ArrayList<>();
        List<Integer> rs = new ArrayList<>();
        for (int i = 0; i < n; i++) {
            if (((Number) rows.get(i).get("idx")).intValue() != i) {
                throw new IllegalStateException("tile indices are not 0.." + (n - 1));
            }
            qs.add(((Number) rows.get(i).get("q")).intValue());
            rs.add(((Number) rows.get(i).get("r")).intValue());
        }
        Map<Integer, List<Object[]>> byTile = new TreeMap<>();
        for (Map<String, Object> r : db.query("SELECT tile_idx, iso, share FROM " + schema
                + ".tile_country_share ORDER BY tile_idx, iso")) {
            byTile.computeIfAbsent(((Number) r.get("tile_idx")).intValue(), k -> new ArrayList<>())
                    .add(new Object[] {r.get("iso"), ((Number) r.get("share")).doubleValue()});
        }
        Map<String, String> roles = new HashMap<>();
        world.countries().forEach(c -> roles.put(c.code(), c.role()));
        List<String> precedence = world.countries().stream().map(World.Country::code).toList();
        List<String> country = new ArrayList<>();
        List<String> role = new ArrayList<>();
        List<Integer> sTile = new ArrayList<>();
        List<String> sIso = new ArrayList<>();
        List<BigDecimal> sShare = new ArrayList<>();
        for (int t = 0; t < n; t++) {
            List<Object[]> s = byTile.getOrDefault(t, List.of());
            double sum = 0;
            String best = null;
            double bestShare = 0;
            for (Object[] e : s) {
                double v = (double) e[1];
                sum += v;
                if (v > bestShare) {
                    bestShare = v;
                    best = (String) e[0];
                }
            }
            double outside = 1 - sum;
            String majority = best != null && !"undetermined".equals(best) && bestShare >= outside ? best : null;
            country.add(majority);
            role.add(majority == null ? null : roles.get(majority));
            long[] units = roundShares(s, precedence);
            for (int i = 0; i < s.size(); i++) {
                if (units[i] > 0) {
                    sTile.add(t);
                    sIso.add((String) s.get(i)[0]);
                    sShare.add(BigDecimal.valueOf(units[i], SHARE_DECIMALS));
                }
            }
        }
        Map<String, Object> index = new LinkedHashMap<>();
        index.put("count", n);
        index.put("q", qs);
        index.put("r", rs);
        index.put("country", country);
        index.put("role", role);
        Map<String, Object> shares = new LinkedHashMap<>();
        shares.put("tile", sTile);
        shares.put("iso", sIso);
        shares.put("share", sShare);
        return new TileData(n, index, shares);
    }

    /**
     * Rounds the country shares of one tile ({iso, share} rows) to {@link #SHARE_DECIMALS} in the precedence order of
     * the world's countries (then other codes alphabetically, {@code undetermined} last), so that a country's share
     * never depends on the shares of the countries after it and the sum stays ≤ 1. Returns units in row order.
     */
    static long[] roundShares(List<Object[]> rows, List<String> precedence) {
        Integer[] order = new Integer[rows.size()];
        for (int i = 0; i < order.length; i++) {
            order[i] = i;
        }
        java.util.Arrays.sort(order, java.util.Comparator.<Integer>comparingInt(i -> {
            String iso = (String) rows.get(i)[0];
            int p = precedence.indexOf(iso);
            return "undetermined".equals(iso) ? Integer.MAX_VALUE : p < 0 ? Integer.MAX_VALUE - 1 : p;
        }).thenComparing(i -> (String) rows.get(i)[0]));
        double[] vals = new double[order.length];
        for (int k = 0; k < order.length; k++) {
            vals[k] = (double) rows.get(order[k])[1];
        }
        long[] sorted = Rounding.precedence(vals, SHARE_DECIMALS);
        long[] units = new long[order.length];
        for (int k = 0; k < order.length; k++) {
            units[order[k]] = sorted[k];
        }
        return units;
    }

    // ---------------------------------------------------------------------------------------------- metrics

    /** A {@code tiles/<metric>.json} document and the class breaks computed from its present values. */
    public record MetricFile(Map<String, Object> json, double[] breaks) {
    }

    private MetricFile metric(MetricDef m, int n) throws Exception {
        List<Map<String, Object>> rows = db.query("SELECT tile_idx, value, status FROM " + schema
                + ".tile_metric WHERE metric_id = ? ORDER BY tile_idx", m.id());
        if (rows.size() != n) {
            throw new IllegalStateException("tile_metric has " + rows.size() + " rows for " + m.id() + ", expected " + n);
        }
        return metricFile(m, rows);
    }

    /**
     * {@code tiles/<metric>.json} from the {@code tile_metric} rows (tile_idx, value, status) in tile order: values
     * rounded to the metric's decimals, {@code null} plus a status where the facts have no value (suppressed,
     * missing, not reported, outside), and class breaks over the present values only (so a suppressed tile is in no
     * ranking).
     */
    public static MetricFile metricFile(MetricDef m, List<Map<String, Object>> rows) {
        List<BigDecimal> values = new ArrayList<>();
        Map<String, Object> status = new LinkedHashMap<>();
        List<Double> present = new ArrayList<>();
        for (Map<String, Object> r : rows) {
            Object v = r.get("value");
            if (v == null) {
                values.add(null);
            } else {
                // a non-zero value never publishes as 0: it gets the smallest step (release-format.md, rounding)
                BigDecimal b = JsonText.num(Rounding.roundPositive(((Number) v).doubleValue(), m.decimals()));
                values.add(b);
                present.add(b.doubleValue());
            }
            if (r.get("status") != null) {
                status.put(String.valueOf(r.get("tile_idx")), r.get("status"));
            }
        }
        Map<String, Object> json = new LinkedHashMap<>();
        json.put("metric", m.id());
        json.put("values", values);
        if (!status.isEmpty()) {
            json.put("status", status);
        }
        double[] breaks = EnvironmentMetrics.isProtectedAreaShare(m.id())
                ? new double[] {0, 0.0001, 0.05, 0.25, 0.5, 0.75}
                : ClassBreaks.niceQuantiles(present.stream().mapToDouble(Double::doubleValue).toArray(), CLASSES);
        return new MetricFile(json, breaks);
    }

    /** Population and population density use the same dated observations. Only include areas with allocations. */
    private List<Map<String, String>> populationReferencePeriods() throws SQLException {
        var rows = db.query("""
                SELECT DISTINCT u.iso, o.period
                FROM %1$s.observation o
                JOIN %1$s.allocation a USING (metric_id, zone_id)
                JOIN %1$s.admin_unit u ON u.id = a.unit_id
                WHERE o.metric_id = 'pop.total' AND a.tile_idx IS NOT NULL AND o.period IS NOT NULL
                ORDER BY u.iso, o.period
                """.formatted(schema));
        List<Map<String, String>> periods = new ArrayList<>();
        for (var country : world.countries()) {
            for (var row : rows) {
                if (country.code().equals(row.get("iso"))) {
                    Map<String, String> area = new LinkedHashMap<>();
                    area.put("scope", country.role());
                    area.put("iso", country.code());
                    area.put("date", (String) row.get("period"));
                    periods.add(area);
                }
            }
        }
        return periods;
    }

    static String populationReferenceText(List<Map<String, String>> periods) {
        return periods.stream().map(p -> p.get("scope") + " " + p.get("iso") + " " + p.get("date"))
                .collect(java.util.stream.Collectors.joining(", "));
    }

    private static Map<String, Object> catalogue(MetricDef m, double[] breaks, List<String> sources,
            List<Map<String, String>> periods) {
        Map<String, Object> o = new LinkedHashMap<>();
        o.put("id", m.id());
        o.put("label", label(m.labelDe(), m.labelEn()));
        o.put("unit", m.unit());
        o.put("kind", m.kind());
        o.put("comparability", m.comparability());
        o.put("method", m.method());
        o.put("methodText", label(m.methodDe(), m.methodEn()));
        o.put("referencePeriod", periods.isEmpty() ? m.referencePeriod() : populationReferenceText(periods));
        if (!periods.isEmpty()) {
            o.put("referencePeriodByArea", periods);
        }
        o.put("sources", sources);
        Map<String, Object> scale = new LinkedHashMap<>();
        scale.put("type", EnvironmentMetrics.isProtectedAreaShare(m.id()) ? "linear" : "quantile");
        List<BigDecimal> b = new ArrayList<>();
        for (double x : breaks) {
            b.add(JsonText.num(new BigDecimal(Double.toString(x))));
        }
        scale.put("breaks", b);
        o.put("scale", scale);
        return o;
    }

    private List<Map<String, Object>> lenses(List<MetricDef> metrics) {
        List<Map<String, Object>> out = new ArrayList<>();
        List<LensDef> lenses = new ArrayList<>(MetricCatalog.LENSES);
        CountryModules.full(world).stream().flatMap(c -> c.lenses().stream())
                .filter(l -> metrics.stream().anyMatch(m -> m.id().equals(l.metric())))
                .forEach(lenses::add);
        for (LensDef l : lenses) {
            Map<String, Object> o = new LinkedHashMap<>();
            o.put("id", l.id());
            o.put("label", label(l.labelDe(), l.labelEn()));
            o.put("metric", l.metric());
            o.put("palette", l.palette());
            o.put("perCapitaOf", null);
            out.add(o);
        }
        return out;
    }

    static Map<String, Object> label(String de, String en) {
        Map<String, Object> l = new LinkedHashMap<>();
        l.put("de", de);
        l.put("en", en);
        return l;
    }

    // ---------------------------------------------------------------------------------------------- fragments, units

    /**
     * {@code tiles/fragments.json}: per fragment its area share, its share of the tile's population (0 on tiles
     * without pop.total), its own allocated population {@code pop} (null when an allocation has no value) and its own
     * allocated GDP {@code gdp} (null for units without GDP). {@code pop} and {@code gdp} are
     * apportioned with {@link Rounding#apportion} in the world's country order: on a tile with a published value they
     * sum exactly to it, and a country's amount never depends on the countries after it (so the first country's
     * contributions are the same in every world that loads it).
     */
    public Map<String, Object> fragments() throws Exception {
        List<Map<String, Object>> rows = db.query("""
                SELECT f.tile_idx, f.unit_id, f.iso, f.area_share,
                       coalesce((SELECT sum(a.value ORDER BY a.zone_id) FROM S.allocation a
                                 WHERE a.metric_id = 'pop.total' AND a.tile_idx = f.tile_idx
                                   AND a.unit_id = f.unit_id), 0) AS pop,
                       coalesce((SELECT bool_or(a.value IS NULL) FROM S.allocation a WHERE a.metric_id = 'pop.total'
                                 AND a.tile_idx = f.tile_idx AND a.unit_id = f.unit_id), false) AS incomplete,
                       (SELECT m.value FROM S.tile_metric m WHERE m.metric_id = 'pop.total'
                        AND m.tile_idx = f.tile_idx) AS tile_pop,
                       (SELECT sum(a.value ORDER BY a.zone_id) FROM S.allocation a
                        WHERE a.metric_id = 'gdp.total' AND a.tile_idx = f.tile_idx AND a.unit_id = f.unit_id) AS gdp,
                       (SELECT m.value FROM S.tile_metric m WHERE m.metric_id = 'gdp.total'
                        AND m.tile_idx = f.tile_idx) AS tile_gdp
                FROM S.fragment f ORDER BY f.tile_idx, f.unit_id
                """.replace("S.", schema + "."));
        List<String> precedence = world.countries().stream().map(World.Country::code).toList();
        List<Integer> tile = new ArrayList<>();
        List<String> unit = new ArrayList<>();
        List<BigDecimal> area = new ArrayList<>();
        List<BigDecimal> weight = new ArrayList<>();
        List<BigDecimal> pop = new ArrayList<>();
        List<BigDecimal> gdp = new ArrayList<>();
        int decimals = MetricCatalog.metric("pop.total").decimals();
        int gdpDecimals = MetricCatalog.metric("gdp.total").decimals();
        int i = 0;
        while (i < rows.size()) {
            int t = ((Number) rows.get(i).get("tile_idx")).intValue();
            int j = i;
            while (j < rows.size() && ((Number) rows.get(j).get("tile_idx")).intValue() == t) {
                j++;
            }
            List<Map<String, Object>> g = rows.subList(i, j);
            // a tile without pop.total (suppressed or missing census cells, lake) has no weights: Σ popWeight = 0
            Object tilePop = g.getFirst().get("tile_pop");
            Object tileGdp = g.getFirst().get("tile_gdp");
            boolean tileNull = tilePop == null;
            double[] a = g.stream().mapToDouble(r -> ((Number) r.get("area_share")).doubleValue()).toArray();
            double[] p = g.stream().mapToDouble(r -> ((Number) r.get("pop")).doubleValue()).toArray();
            double ps = 0;
            for (double x : p) {
                ps += x;
            }
            double[] w = new double[p.length];
            for (int k = 0; k < p.length; k++) {
                w[k] = ps > 0 && !tileNull ? p[k] / ps : 0;
            }
            long[] au = Rounding.largestRemainder(a, SHARE_DECIMALS);
            long[] pu = Rounding.largestRemainder(w, SHARE_DECIMALS);
            long[] popUnits = apportioned(g, "pop", r -> !Boolean.TRUE.equals(r.get("incomplete")), tilePop, decimals,
                    precedence);
            long[] gdpUnits = apportioned(g, "gdp", r -> r.get("gdp") != null, tileGdp, gdpDecimals, precedence);
            for (int k = 0; k < g.size(); k++) {
                tile.add(t);
                unit.add((String) g.get(k).get("unit_id"));
                area.add(BigDecimal.valueOf(au[k], SHARE_DECIMALS));
                weight.add(BigDecimal.valueOf(pu[k], SHARE_DECIMALS));
                // the fragment's own allocated population; null when one of its allocations has no value
                pop.add(popUnits[k] < 0 ? null : JsonText.num(BigDecimal.valueOf(popUnits[k], decimals)));
                gdp.add(gdpUnits[k] < 0 ? null : JsonText.num(BigDecimal.valueOf(gdpUnits[k], gdpDecimals)));
            }
            i = j;
        }
        Map<String, Object> o = new LinkedHashMap<>();
        o.put("tile", tile);
        o.put("unit", unit);
        o.put("areaShare", area);
        o.put("popWeight", weight);
        o.put("pop", pop);
        o.put("gdp", gdp);
        return o;
    }

    /**
     * Rounded {@code column} of the fragments of one tile in units of {@code 10^-decimals} (-1 where {@code present} is
     * false): {@link Rounding#apportion} over the present fragments, grouped by country in world order, to the tile's
     * published value ({@link Rounding#roundPositive}, as in {@code tiles/<metric>.json}) when it has one.
     */
    private static long[] apportioned(List<Map<String, Object>> g, String column,
            java.util.function.Predicate<Map<String, Object>> present, Object tileValue, int decimals,
            List<String> precedence) {
        long[] out = new long[g.size()];
        List<Integer> idx = new ArrayList<>();
        for (int k = 0; k < g.size(); k++) {
            out[k] = -1;
            if (present.test(g.get(k))) {
                idx.add(k);
            }
        }
        double[] parts = new double[idx.size()];
        int[] rank = new int[idx.size()];
        for (int k = 0; k < parts.length; k++) {
            Map<String, Object> r = g.get(idx.get(k));
            parts[k] = Math.max(0, ((Number) r.get(column)).doubleValue());
            int p = precedence.indexOf((String) r.get("iso"));
            rank[k] = p < 0 ? Integer.MAX_VALUE : p;
        }
        Long total = tileValue == null ? null
                : Rounding.roundPositiveUnits(((Number) tileValue).doubleValue(), decimals);
        long[] u = Rounding.apportion(total, parts, rank, decimals);
        for (int k = 0; k < parts.length; k++) {
            out[idx.get(k)] = u[k];
        }
        return out;
    }

    private List<Map<String, Object>> units(boolean includeStatus) throws Exception {
        // units with fragments in the release and all their ancestors
        Set<String> ids = new TreeSet<>();
        Map<String, Map<String, Object>> all = new TreeMap<>();
        for (Map<String, Object> r : db.query("""
                SELECT u.id, u.iso, u.level, u.code, u.name, u.parents, %s AS status,
                       ST_X(ST_PointOnSurface(u.geom)) AS x, ST_Y(ST_PointOnSurface(u.geom)) AS y,
                       EXISTS (SELECT 1 FROM S.fragment f WHERE f.unit_id = u.id) AS has_fragment
                FROM S.admin_unit u ORDER BY u.id
                """.formatted(includeStatus ? "u.status" : "NULL").replace("S.", schema + "."))) {
            all.put((String) r.get("id"), r);
            if (Boolean.TRUE.equals(r.get("has_fragment"))) {
                ids.add((String) r.get("id"));
            }
        }
        List<String> queue = new ArrayList<>(ids);
        while (!queue.isEmpty()) {
            String id = queue.removeLast();
            @SuppressWarnings("unchecked")
            List<Object> parents = (List<Object>) all.get(id).get("parents");
            for (Object p : parents) {
                if (ids.add((String) p)) {
                    queue.add((String) p);
                }
            }
        }
        HexGrid grid = HexGrid.eu3035();
        Map<Hex, Integer> index = new HashMap<>();
        List<Map<String, Object>> tiles = db.query("SELECT idx, q, r FROM " + schema + ".tile");
        for (Map<String, Object> t : tiles) {
            index.put(new Hex(((Number) t.get("q")).intValue(), ((Number) t.get("r")).intValue()),
                    ((Number) t.get("idx")).intValue());
        }
        List<Map<String, Object>> out = new ArrayList<>();
        for (String id : ids) {
            Map<String, Object> r = all.get(id);
            BigDecimal x = JsonText.num(Rounding.round(((Number) r.get("x")).doubleValue(), COORD_DECIMALS));
            BigDecimal y = JsonText.num(Rounding.round(((Number) r.get("y")).doubleValue(), COORD_DECIMALS));
            Map<String, Object> o = new LinkedHashMap<>();
            o.put("id", id);
            o.put("iso", r.get("iso"));
            o.put("level", r.get("level"));
            o.put("code", r.get("code"));
            o.put("name", r.get("name"));
            o.put("parents", r.get("parents"));
            o.put("centroid", List.of(x, y));
            o.put("tile", index.get(grid.hexAt(x.doubleValue(), y.doubleValue())));
            if (r.get("status") != null) {
                o.put("status", r.get("status"));
            }
            out.add(o);
        }
        return out;
    }

    // ---------------------------------------------------------------------------------------------- lines, edges

    private Map<String, Object> lineLayer(String layer) throws Exception {
        List<Map<String, Object>> features = new ArrayList<>();
        for (Map<String, Object> r : db.query("""
                SELECT name, class, ST_AsGeoJSON(geom, 9) AS g FROM S.line_feature WHERE layer = ?
                ORDER BY class, name NULLS LAST, ST_XMin(geom), ST_YMin(geom), ST_Length(geom), ST_AsText(geom)
                """.replace("S.", schema + "."), layer)) {
            JsonNode coords = Mappers.JSON.readTree((String) r.get("g")).path("coordinates");
            List<List<BigDecimal>> pts = new ArrayList<>();
            List<BigDecimal> prev = null;
            for (JsonNode c : coords) {
                List<BigDecimal> p = List.of(JsonText.num(Rounding.round(c.get(0).asDouble(), COORD_DECIMALS)),
                        JsonText.num(Rounding.round(c.get(1).asDouble(), COORD_DECIMALS)));
                if (!p.equals(prev)) {
                    pts.add(p);
                }
                prev = p;
            }
            if (pts.size() < 2) {
                continue;
            }
            Map<String, Object> f = new LinkedHashMap<>();
            if (r.get("name") != null) {
                f.put("name", r.get("name"));
            }
            f.put("class", ((Number) r.get("class")).intValue());
            f.put("coords", pts);
            features.add(f);
        }
        Map<String, Object> o = new LinkedHashMap<>();
        o.put("layer", layer);
        o.put("features", features);
        return o;
    }

    /**
     * {@code edges/crossings.json} (additive to format v1): one row per canonical edge between two release tiles that
     * at least one motorway through tertiary road or railway (main/branch) crosses. {@code road} is
     * the highest road class or null, {@code count} the number of distinct crossing points.
     */
    private Map<String, Object> crossings() throws Exception {
        List<Integer> tile = new ArrayList<>();
        List<String> dir = new ArrayList<>();
        List<String> road = new ArrayList<>();
        List<Boolean> rail = new ArrayList<>();
        List<Boolean> tunnel = new ArrayList<>();
        List<Boolean> bridge = new ArrayList<>();
        List<Long> count = new ArrayList<>();
        for (Map<String, Object> r : db.query("SELECT tile_idx, dir, road, rail, tunnel, bridge, count FROM " + schema
                + ".edge_crossing ORDER BY tile_idx, array_position(ARRAY['E', 'NE', 'NW'], dir)")) {
            tile.add(((Number) r.get("tile_idx")).intValue());
            dir.add((String) r.get("dir"));
            road.add((String) r.get("road"));
            rail.add(Boolean.TRUE.equals(r.get("rail")));
            tunnel.add(Boolean.TRUE.equals(r.get("tunnel")));
            bridge.add(Boolean.TRUE.equals(r.get("bridge")));
            count.add(((Number) r.get("count")).longValue());
        }
        Map<String, Object> o = new LinkedHashMap<>();
        o.put("tile", tile);
        o.put("dir", dir);
        o.put("road", road);
        o.put("rail", rail);
        o.put("tunnel", tunnel);
        o.put("bridge", bridge);
        o.put("count", count);
        return o;
    }

    // ---------------------------------------------------------------------------------------------- credits, manifest

    /** Title in {@code data/releases/index.json}: the world title plus "facts only" or the ruleset id. */
    Map<String, Object> indexTitle() {
        String de = world.release().title().get("de");
        String en = world.release().title().get("en");
        String pde = LicenceGate.PUBLIC.equals(audience) ? " · öffentlich" : "";
        String pen = LicenceGate.PUBLIC.equals(audience) ? " · public" : "";
        return ruleset == null ? label(de + " · nur Fakten" + pde, en + " · facts only" + pen)
                : label(de + " · Regelwerk " + ruleset.id() + pde, en + " · ruleset " + ruleset.id() + pen);
    }

    private List<Map<String, Object>> credits(Set<String> used, String accessDatesJson) throws Exception {
        JsonNode dates = Mappers.JSON.readTree(accessDatesJson);
        List<Map<String, Object>> out = new ArrayList<>();
        for (String id : used) {
            Registry.Source s = ws.registry().require(id);
            out.add(credit(s, dates.path(id).isString() ? dates.path(id).asString() : "n.d."));
        }
        return out;
    }

    /**
     * One {@code credits.json} entry from the registry: attribution with the access date, links, the source's
     * {@code requiredNotices} verbatim ({@code notices}) and the change note ({@code changes}).
     */
    static Map<String, Object> credit(Registry.Source s, String accessDate) {
        Map<String, Object> o = new LinkedHashMap<>();
        o.put("source", s.id());
        o.put("name", s.name());
        o.put("licence", s.licence().name());
        o.put("attribution", s.attribution() == null ? s.name()
                : s.attribution().replace("{accessDate}", accessDate).trim());
        o.put("url", LicenceGate.OSM.equals(s.id()) ? OSM_COPYRIGHT : s.landingUrl());
        o.put("licenceUrl", s.licence().url());
        if (!s.requiredNoticesOrEmpty().isEmpty()) {
            o.put("notices", s.requiredNoticesOrEmpty());
        }
        o.put("changes", LicenceGate.changeNote(s));
        return o;
    }

    private Map<String, Object> manifest(Map<String, String> files, Map<String, Long> sizes, InputLineage lineage,
            String toolchainJson, String factsId, String factsDigest, Map<String, Object> mapViewIndex,
            Map<String, Object> reliefIndex) throws Exception {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("formatVersion", 1);
        m.put("releaseId", releaseId(factsId));
        if (releaseRevision.compareTo(BigInteger.ONE) > 0) {
            m.put("releaseRevision", releaseRevision);
        }
        m.put("title", label(world.release().title().get("de"), world.release().title().get("en")));
        m.put("grid", grid());
        m.put("world", world.id());
        m.put("facts", factsId);
        m.put("factsDigest", factsDigest);
        m.put("ruleset", ruleset == null ? FactsSchema.FACTS_ONLY_RULESET : ruleset.id());
        m.put("audience", audience);
        if (LicenceGate.PUBLIC.equals(audience)) {
            // The public release offers the whole tile dataset under the ODbL (docs/release-format.md#public-database-download).
            m.put("databaseLicence", LicenceGate.ODBL);
        }
        m.put("bbox", world.bbox().epsg3035().stream().map(d -> JsonText.num(new BigDecimal(Double.toString(d))))
                .toList());
        List<Map<String, Object>> countries = new ArrayList<>();
        for (World.Country c : world.countries()) {
            Map<String, Object> o = new LinkedHashMap<>();
            o.put("iso", c.code());
            o.put("role", c.role());
            countries.add(o);
        }
        m.put("countries", countries);
        m.put("defaultLens", ruleset == null ? MetricCatalog.DEFAULT_LENS : DerivedData.DEFAULT_LENS);
        m.put("files", new LinkedHashMap<>(files));
        m.put("sizes", sizes);
        Map<String, Object> extensions = new TreeMap<>();
        if (mapViewIndex != null) {
            extensions.put(MapView.EXTENSION, mapViewIndex);
        }
        if (reliefIndex != null) {
            extensions.put(Relief.EXTENSION, reliefIndex);
        }
        if (!extensions.isEmpty()) {
            m.put("extensions", extensions);
        }
        m.put("inputs", inputs(lineage));
        Map<String, Object> tc = new LinkedHashMap<>();
        Mappers.JSON.readTree(toolchainJson).properties().forEach(e -> tc.put(e.getKey(), e.getValue().asString()));
        m.put("toolchain", tc);
        return m;
    }

    /** {@code manifest.grid}. */
    static Map<String, Object> grid() {
        Map<String, Object> grid = new LinkedHashMap<>();
        GridSpec spec = GridSpec.EU3035_HEX5K_V1;
        grid.put("id", spec.id());
        grid.put("crs", GridSpec.EU3035_CRS);
        grid.put("orientation", "pointy");
        grid.put("widthMeters", JsonText.num(new BigDecimal(Double.toString(spec.widthMeters()))));
        grid.put("originX", JsonText.num(new BigDecimal(Double.toString(spec.originX()))));
        grid.put("originY", JsonText.num(new BigDecimal(Double.toString(spec.originY()))));
        return grid;
    }

    /** {@code manifest.inputs}: the union of inputs recorded by the published facts layers. */
    static List<Map<String, Object>> inputs(InputLineage lineage) {
        return lineage.consumed().stream().map(InputLineage.Input::manifestEntry).toList();
    }

    static void deleteTree(Path dir) throws IOException {
        if (!Files.exists(dir)) {
            return;
        }
        try (Stream<Path> s = Files.walk(dir)) {
            for (Path p : s.sorted(java.util.Comparator.reverseOrder()).toList()) {
                Files.delete(p);
            }
        }
    }
}
