package dev.atlas4x.cli.world;

import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.registry.Registry;
import dev.atlas4x.cli.release.ReleaseId;
import dev.atlas4x.core.grid.GridSpec;
import dev.atlas4x.core.grid.HexGrid;
import java.io.IOException;
import java.math.BigInteger;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

/**
 * A world definition ({@code worlds/<id>.yaml}): extent, countries and the pinned inputs that {@code atlas fetch}
 * downloads and {@code atlas stage} loads. See docs/pipeline.md.
 *
 * <p>{@code snapshotDate} (optional, ISO {@code YYYY-MM-DD}): the date the raw snapshot of the world (its lock file)
 * was taken. It fills {@code {accessDate}} in the credits, so release files do not depend on when a machine's raw
 * cache was downloaded. Set it when the lock is (re)pinned; a world with {@code stagingWorld} uses that world's date.
 */
public record World(int schemaVersion, String id, String name, String gridId, Bbox bbox, double stagingHaloM,
        List<Country> countries, List<Input> inputs, Release release, Reconcile reconcile, String stagingWorld,
        String snapshotDate, BigInteger releaseRevision, Map<String, String> relief) {

    public World {
        if (releaseRevision == null) {
            releaseRevision = BigInteger.ONE;
        }
        relief = relief == null ? Map.of() : Map.copyOf(relief);
        relief.forEach((revision, digest) -> {
            if (!revision.matches("[a-z0-9-]+-[0-9]+\\.[0-9]+(?:\\.r(?:[2-9]|[1-9][0-9]+))?(?:-public)?")
                    || !digest.matches("sha256:[0-9a-f]{64}")) {
                throw new IllegalArgumentException("relief needs a facts revision key and a sha256 digest: " + revision);
            }
        });
    }

    /** A world without a pinned snapshot date. */
    public World(int schemaVersion, String id, String name, String gridId, Bbox bbox, double stagingHaloM,
            List<Country> countries, List<Input> inputs, Release release, Reconcile reconcile, String stagingWorld) {
        this(schemaVersion, id, name, gridId, bbox, stagingHaloM, countries, inputs, release, reconcile, stagingWorld,
                null, null, null);
    }

    /** A world without release metadata and reconcile settings (staging only). */
    public World(int schemaVersion, String id, String name, String gridId, Bbox bbox, double stagingHaloM,
            List<Country> countries, List<Input> inputs) {
        this(schemaVersion, id, name, gridId, bbox, stagingHaloM, countries, inputs, null, null, null, null, null, null);
    }

    /** A world with its own staging. */
    public World(int schemaVersion, String id, String name, String gridId, Bbox bbox, double stagingHaloM,
            List<Country> countries, List<Input> inputs, Release release, Reconcile reconcile) {
        this(schemaVersion, id, name, gridId, bbox, stagingHaloM, countries, inputs, release, reconcile,
                null, null, null, null);
    }

    /** Public editions may pin a projection of the local relief product for the same revision. */
    public String reliefDigest(String factsId, BigInteger revision, boolean publicAudience) {
        String key = factsId + (BigInteger.ONE.equals(revision) ? "" : ".r" + revision);
        return publicAudience ? relief.getOrDefault(key + "-public", relief.get(key)) : relief.get(key);
    }

    /**
     * The world whose staged data ({@code stg_*} schemas, {@code data/staging/<id>/}, lock file) this world
     * reconciles: {@code stagingWorld} when set (a variant of another world: {@code fixture-at} reuses
     * {@code fixture}), else this world. Staging schemas are per source, so a variant needs no staging of its own.
     */
    public String stagingWorldId() {
        return stagingWorld == null ? id : stagingWorld;
    }

    /**
     * Countries whose boundaries are loaded ({@code boundarySource} set), in the order of {@code countries}. This
     * order is the precedence where the boundaries of two countries overlap (a metre or two of transformation
     * slivers): the earlier country keeps the area. That keeps the first country's fragments, shares and allocations
     * independent of which other countries a world loads.
     */
    public List<String> loadedCountries() {
        return countries == null ? List.of() : countries.stream().filter(c -> c.boundarySource() != null)
                .map(Country::code).toList();
    }

    /**
     * Release metadata for {@code atlas publish}: the facts release id (e.g. {@code fixture-2026.0}) and the title
     * shown by the web app ({@code {de, en}}).
     */
    public record Release(String facts, Map<String, String> title) {
    }

    /**
     * Settings of {@code atlas reconcile}. {@code undeterminedWaters}: water bodies without an agreed border (Lake
     * Constance's Obersee); the part of a tile inside them that no admin unit covers gets the country code
     * {@code undetermined}.
     */
    public record Reconcile(List<UndeterminedWater> undeterminedWaters, Boolean wonders,
            List<String> municipalityStatusFacts, Boolean gdpByWorkplace) {

        public List<UndeterminedWater> undeterminedWatersOrEmpty() {
            return undeterminedWaters == null ? List.of() : undeterminedWaters;
        }
    }

    public boolean gdpByWorkplace() {
        return reconcile != null && Boolean.TRUE.equals(reconcile.gdpByWorkplace());
    }

    /** Older facts editions can be rebuilt with their original admin units. */
    public boolean publishesMunicipalityStatus(String factsId) {
        return reconcilesMunicipalityStatus() && reconcile.municipalityStatusFacts().contains(factsId);
    }

    public boolean reconcilesMunicipalityStatus() {
        return reconcile != null && reconcile.municipalityStatusFacts() != null
                && !reconcile.municipalityStatusFacts().isEmpty();
    }

    /** An OSM water polygon by its staged key ({@code r<relation id>} or {@code w<way id>}, table stg_osm.water). */
    public record UndeterminedWater(String osmKey, String name) {
    }

    public static final Set<String> CREDENTIALS = Set.of("clms");
    public static final Set<String> ROLES = Set.of("full", "fog");

    /**
     * Extent. {@code epsg3035} is normative ([minX, minY, maxX, maxY], metres). {@code wgs84} is the nominal
     * source bbox [west, south, east, north]; {@code wgs84WithHalo} is an outward-rounded envelope of the
     * EPSG:3035 bbox plus the staging halo, used for WGS84 queries (OSM clip, Wikidata box).
     */
    public record Bbox(List<Double> epsg3035, List<Double> wgs84, List<Double> wgs84WithHalo) {

        public double[] epsg3035WithHalo(double halo) {
            return new double[] {epsg3035.get(0) - halo, epsg3035.get(1) - halo, epsg3035.get(2) + halo,
                    epsg3035.get(3) + halo};
        }
    }

    public record Country(String code, String role, String boundarySource, String note) {
    }

    /**
     * One registry asset selected for this world. {@code items} expand the asset into concrete files (URL
     * template parameters, or a SPARQL query file for query assets). {@code requiresCredential} marks inputs
     * that are skipped unless the credential is configured. {@code reuseSource} selects the same asset and
     * pinned files from another input for staging, with its own registry source identity and credit.
     */
    public record Input(String source, String asset, String requiresCredential, List<Item> items, String note,
            String reuseSource) {

        public Input(String source, String asset, String requiresCredential, List<Item> items, String note) {
            this(source, asset, requiresCredential, items, note, null);
        }

        public List<Item> itemsOrEmpty() {
            return items == null ? List.of() : items;
        }
    }

    /**
     * {@code params}: values for the braced placeholders of the asset URL (a list value repeats a query
     * parameter). {@code file}: cache file name (default: last URL path segment). {@code sparql}: query file
     * relative to the repository root; its {@code {west}/{south}/{east}/{north}} placeholders are replaced by
     * {@code bbox.wgs84WithHalo} and the query is POSTed to the asset URL.
     */
    public record Item(Map<String, Object> params, String file, String sparql) {

        public Map<String, Object> paramsOrEmpty() {
            return params == null ? Map.of() : params;
        }
    }

    public static World load(Path file) throws IOException {
        if (!Files.isRegularFile(file)) {
            throw new IOException("World definition not found: " + file);
        }
        try {
            var definition = Mappers.YAML_STRICT.readTree(Files.readString(file));
            if (!definition.isObject()) {
                throw new IOException(file + ": world definition must be a YAML object");
            }
            var revision = definition.get("releaseRevision");
            if (revision != null && (!revision.isIntegralNumber() || revision.bigIntegerValue().signum() < 1)) {
                throw new IOException(file + ": releaseRevision must be an integer >= 1");
            }
            World world = Mappers.YAML_STRICT.treeToValue(definition, World.class);
            List<String> errors = new ArrayList<>();
            world.validateReleaseIdentity(errors);
            if (!errors.isEmpty()) {
                throw new IOException("Invalid world " + file + ": " + String.join("; ", errors));
            }
            return world;
        } catch (tools.jackson.core.JacksonException e) {
            throw new IOException("Cannot parse " + file + ": " + e.getOriginalMessage(), e);
        }
    }

    /** Loads and validates against the registry. */
    public static World load(Path file, Registry registry) throws IOException {
        World w = load(file);
        List<String> errors = w.validate(registry);
        if (!errors.isEmpty()) {
            throw new IOException("Invalid world " + file + ":\n  " + String.join("\n  ", errors));
        }
        return w;
    }

    private void validateReleaseIdentity(List<String> errors) {
        if (!GridSpec.EU3035_HEX5K_V1.id().equals(gridId)) {
            errors.add("gridId must be " + GridSpec.EU3035_HEX5K_V1.id() + ": " + gridId);
        }
        if (release != null && !ReleaseId.isFactsId(release.facts())) {
            errors.add("release.facts must be a facts ID, e.g. at-local-20261129.1: " + release.facts());
        }
    }

    private void validateStagedCoverage(List<String> errors) {
        var grid = HexGrid.eu3035();
        var extent = bbox.epsg3035();
        double west = extent.get(0), south = extent.get(1), east = extent.get(2), north = extent.get(3);
        if (stagingHaloM >= 2 * grid.spec().edgeLength() || west >= east || south >= north) {
            return;
        }
        double[] stage = bbox.epsg3035WithHalo(stagingHaloM);
        try {
            for (var hex : grid.hexesIntersecting(west, south, east, north)) {
                if (grid.vertices(hex).stream().anyMatch(v -> v.x() < stage[0] || v.y() < stage[1]
                        || v.x() > stage[2] || v.y() > stage[3])) {
                    errors.add("stagingHaloM does not cover all retained hexes (first clipped hex: " + hex.key() + ")");
                    return;
                }
            }
        } catch (IllegalArgumentException e) {
            errors.add("bbox.epsg3035: " + e.getMessage());
        }
    }

    public List<String> validate(Registry registry) {
        List<String> errors = new ArrayList<>();
        if (releaseRevision.signum() < 1) {
            errors.add("releaseRevision must be an integer >= 1");
        }
        if (schemaVersion != 1) {
            errors.add("schemaVersion must be 1");
        }
        if (id == null || !id.matches("[a-z0-9][a-z0-9-]{0,63}")) {
            errors.add("id must be lower-case kebab: " + id);
        }
        if (bbox == null || size(bbox.epsg3035()) != 4 || size(bbox.wgs84()) != 4
                || size(bbox.wgs84WithHalo()) != 4) {
            errors.add("bbox.epsg3035, bbox.wgs84 and bbox.wgs84WithHalo need 4 numbers each");
        } else {
            checkOrder(errors, "bbox.epsg3035", bbox.epsg3035());
            checkOrder(errors, "bbox.wgs84", bbox.wgs84());
            checkOrder(errors, "bbox.wgs84WithHalo", bbox.wgs84WithHalo());
            if (bbox.wgs84WithHalo().get(0) > bbox.wgs84().get(0) || bbox.wgs84WithHalo().get(1) > bbox.wgs84().get(1)
                    || bbox.wgs84WithHalo().get(2) < bbox.wgs84().get(2)
                    || bbox.wgs84WithHalo().get(3) < bbox.wgs84().get(3)) {
                errors.add("bbox.wgs84WithHalo must contain bbox.wgs84");
            }
        }
        validateReleaseIdentity(errors);
        if (release != null && (release.title() == null || release.title().get("de") == null
                || release.title().get("en") == null)) {
            errors.add("release needs title {de, en}");
        }
        if (reconcile != null) {
            for (UndeterminedWater u : reconcile.undeterminedWatersOrEmpty()) {
                if (u.osmKey() == null || !u.osmKey().matches("[rw][0-9]+")) {
                    errors.add("reconcile.undeterminedWaters: osmKey must be r<id> or w<id>: " + u.osmKey());
                }
            }
        }
        if (stagingWorld != null && (!stagingWorld.matches("[a-z0-9][a-z0-9-]{0,63}") || stagingWorld.equals(id))) {
            errors.add("stagingWorld must be the id of another world: " + stagingWorld);
        }
        if (stagingWorld != null && inputs != null && !inputs.isEmpty()) {
            errors.add("a world with stagingWorld has no inputs of its own (they come from " + stagingWorld + ")");
        }
        if (snapshotDate != null && !snapshotDate.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}")) {
            errors.add("snapshotDate must be an ISO date (YYYY-MM-DD): " + snapshotDate);
        }
        if (stagingWorld != null && snapshotDate != null) {
            errors.add("a world with stagingWorld takes the snapshotDate of " + stagingWorld + " (its lock)");
        }
        if (!Double.isFinite(stagingHaloM) || stagingHaloM < 0) {
            errors.add("stagingHaloM must be finite and >= 0");
        } else if (bbox != null && size(bbox.epsg3035()) == 4
                && bbox.epsg3035().stream().allMatch(x -> x != null && Double.isFinite(x))) {
            validateStagedCoverage(errors);
        }
        Set<String> codes = new HashSet<>();
        for (Country c : countries == null ? List.<Country>of() : countries) {
            if (c.code() == null || !c.code().matches("[A-Z]{2}") || !codes.add(c.code())) {
                errors.add("country code must be a unique ISO alpha-2 code: " + c.code());
            }
            if (!ROLES.contains(c.role())) {
                errors.add("country " + c.code() + ": role must be one of " + ROLES);
            }
            if (c.boundarySource() != null && registry.source(c.boundarySource()).isEmpty()) {
                errors.add("country " + c.code() + ": unknown boundarySource " + c.boundarySource());
            }
        }
        Set<String> keys = new HashSet<>();
        for (Input in : inputs == null ? List.<Input>of() : inputs) {
            String where = in.source() + "/" + in.asset();
            // ids become cache path segments and staging schema names (stg_<source>)
            if (!safe(() -> dev.atlas4x.cli.common.SafeNames.id(in.source(), "source id"))
                    || !safe(() -> dev.atlas4x.cli.common.SafeNames.id(in.asset(), "asset id"))) {
                errors.add("input source and asset must be lower-case kebab ids: " + where);
                continue;
            }
            if (!keys.add(where)) {
                errors.add("duplicate input " + where);
            }
            Optional<Registry.Source> src = registry.source(in.source());
            if (src.isEmpty()) {
                errors.add("unknown source " + in.source());
                continue;
            }
            Optional<Registry.Asset> asset = src.get().asset(in.asset());
            if (asset.isEmpty()) {
                errors.add("unknown asset " + where);
                continue;
            }
            if (in.requiresCredential() != null && !CREDENTIALS.contains(in.requiresCredential())) {
                errors.add(where + ": unknown credential " + in.requiresCredential());
            }
            if (in.reuseSource() != null) {
                var original = input(in.reuseSource(), in.asset());
                var originalAsset = registry.source(in.reuseSource()).flatMap(s -> s.asset(in.asset()));
                if (in.requiresCredential() != null || !in.itemsOrEmpty().isEmpty()
                        || original.isEmpty() || original.get().reuseSource() != null
                        || original.get().requiresCredential() != null || originalAsset.isEmpty()
                        || !java.util.Objects.equals(asset.get().url(), originalAsset.get().url())
                        || !java.util.Objects.equals(asset.get().method(), originalAsset.get().method())
                        || !asset.get().filesOrEmpty().equals(originalAsset.get().filesOrEmpty())) {
                    errors.add(where + ": reuseSource must name a direct input with the same asset, URL and files; "
                            + "omit items and requiresCredential on the reused input");
                }
            } else if (in.requiresCredential() == null && in.itemsOrEmpty().isEmpty()) {
                errors.add(where + ": no items");
            }
            for (Item item : in.itemsOrEmpty()) {
                if (item.sparql() != null && item.file() == null) {
                    errors.add(where + ": a sparql item needs an explicit file name");
                }
                if (item.file() != null && !safe(() -> dev.atlas4x.cli.common.SafeNames.basename(item.file()))) {
                    errors.add(where + ": file must be a plain file name (no path, no '..'): " + item.file());
                }
                if (item.sparql() != null && (!item.sparql().matches("worlds/queries/[A-Za-z0-9_-]+\\.rq"))) {
                    errors.add(where + ": sparql must be a query file worlds/queries/<name>.rq: " + item.sparql());
                }
            }
        }
        return errors;
    }

    public Optional<Input> input(String source, String asset) {
        return inputsOrEmpty().stream().filter(i -> i.source().equals(source) && i.asset().equals(asset)).findFirst();
    }

    public List<Input> inputsOrEmpty() {
        return inputs == null ? List.of() : inputs;
    }

    public List<Input> inputsOf(String source) {
        return inputsOrEmpty().stream().filter(i -> i.source().equals(source)).toList();
    }

    public List<String> countryCodes(String role) {
        return countries.stream().filter(c -> c.role().equals(role)).map(Country::code).toList();
    }

    private static boolean safe(Runnable check) {
        try {
            check.run();
            return true;
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    private static int size(List<?> l) {
        return l == null ? 0 : l.size();
    }

    private static void checkOrder(List<String> errors, String name, List<Double> b) {
        if (!(b.get(0) < b.get(2) && b.get(1) < b.get(3))) {
            errors.add(name + " must be [minX, minY, maxX, maxY] with min < max");
        }
    }
}
