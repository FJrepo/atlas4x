package dev.atlas4x.cli.verify;

import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.facts.FactsSchema;
import dev.atlas4x.cli.inspect.PlaceMatcher;
import dev.atlas4x.cli.release.LakeFeature;
import dev.atlas4x.cli.release.MetricValues;
import dev.atlas4x.cli.release.Model.AdminUnit;
import dev.atlas4x.cli.release.Model.CountryShares;
import dev.atlas4x.cli.release.Model.Fragments;
import dev.atlas4x.cli.release.Model.Label;
import dev.atlas4x.cli.release.Release;
import dev.atlas4x.cli.stage.Db;
import dev.atlas4x.core.grid.Direction;
import dev.atlas4x.core.grid.Edge;
import dev.atlas4x.core.grid.Hex;
import dev.atlas4x.core.grid.HexGrid;
import dev.atlas4x.core.grid.Point;
import dev.atlas4x.core.rules.CorridorRules.Corridor;
import dev.atlas4x.core.rules.Passability;
import java.awt.geom.Line2D;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.OptionalInt;
import java.util.Set;
import tools.jackson.databind.JsonNode;

/**
 * Golden facts ("canaries", {@code canaries/<world>.yaml}) checked by {@code atlas verify}: terrain classes of named
 * places, connectivity of the passability graph, superlatives near a known summit, country and population ranges, and
 * conservation of the population totals. Each canary yields one check named {@code canary <id>}.
 *
 * <p>Facts-only releases may skip rule-dependent canaries. A rules edition must provide each rule output its
 * canaries use. Database conservation canaries are skipped when the database is unavailable. Places are resolved
 * with the matcher of {@code atlas inspect --place} ({@link PlaceMatcher}).
 */
public final class Canaries {

    public static final Set<String> TYPES = Set.of("category", "connected", "maxNear", "countNear", "country", "range",
             "populationTotal", "explorerRange", "explorerMissing", "explorerRank", "state", "distinct", "edge", "route",
            "lake", "unesco", "wonder", "municipalityStatus");

    /** Expected value classes of a {@code state} canary. */
    static final Set<String> VALUE_CLASSES = Set.of("positive", "zero", "null");

    /** {@code canaries/<world>.yaml}. */
    public record CanaryFile(Integer schemaVersion, String world, List<Canary> canaries, List<String> includes) {
        public CanaryFile(Integer schemaVersion, String world, List<Canary> canaries) {
            this(schemaVersion, world, canaries, null);
        }
    }

    /**
     * Where a canary looks: exactly one of {@code place} (admin unit name, id or code), {@code tile} ({@code q_r}) or
     * {@code xy} (EPSG:3035 metres, x = easting).
     *
     * @param pick for {@code place}: {@code unit} (default: the tile of the unit's point on surface, as
     *             {@code atlas inspect --place}) or {@code populous} (the tile with most of the unit's allocated
     *             population: the town, not the mountains of a large municipality)
     */
    public record Target(String place, String pick, String tile, List<Double> xy) {

        String describe() {
            if (place != null) {
                return place + ("populous".equals(pick) ? " (populous tile)" : "");
            }
            return tile != null ? "tile " + tile : "xy " + xy;
        }
    }

    /**
     * One canary. Fields by {@code type}:
     * <ul>
     *   <li>{@code category}: {@code at}, {@code metric} (default terrain.class), {@code in} and/or {@code notIn};</li>
     *   <li>{@code connected}: {@code places} (≥ 2 targets), {@code corridors} (default true: use
     *       edges/corridors.json), {@code expect} (default true: all in one component; false: the first place is
     *       connected to none of the others);</li>
     *   <li>{@code route}: each consecutive pair of {@code places} must be joined by passable terrain within
     *       {@code withinKm} of the line between their tile centres and at most {@code max} steps longer
     *       than their grid distance;</li>
     *   <li>{@code maxNear}: the tile with the highest {@code metric} (optionally only tiles of {@code country}) has
     *       its centre within {@code withinKm} of {@code point} or any of the {@code places} given by {@code xy};</li>
     *   <li>{@code countNear}: at least {@code min} tiles with centres within {@code withinKm} of {@code point} have a
     *       {@code metric} category in {@code in};</li>
     *   <li>{@code country}: the tile's majority country ({@code tiles/index.json}) is {@code iso}; with {@code min},
 *       instead the share of {@code iso} on the tile ({@code tiles/country-shares.json}) is at least {@code min};</li>
     *   <li>{@code range}: {@code min} ≤ {@code metric} ≤ {@code max} on the tile, or over all present values when no {@code at} is given;</li>
     *   <li>{@code explorerRange}: {@code min} ≤ {@code metric} ≤ {@code max} at an Explorer unit id in
     *       {@code at.place};</li>
     *   <li>{@code municipalityStatus}: check {@code status} at the admin unit id in {@code at.place}, or
     *       bound the number of municipalities with that status for {@code iso} between {@code min} and
     *       {@code max}; omit {@code status} in the count to require coverage of all municipalities;</li>
     *   <li>{@code populationTotal} (database): per municipality Σ allocated = source (relative 1e-6), and Σ of the
     *       release's {@code pop.total} = Σ of the facts schema's tile allocations on the tiles that have a value
     *       (rounding tolerance);</li>
     *   <li>{@code state}: the (value, status) of {@code metric} on the tile: {@code value} is {@code positive},
     *       {@code zero} (exactly 0) or {@code null}; {@code status} a status code or {@code none}. Optional:
     *       {@code shares} (ISO code or {@code undetermined} → minimum share on the tile), {@code popFrom} (ISO codes
     *       whose units contribute allocated population &gt; 0, from {@code tiles/fragments.json}), {@code in} (allowed
     *       {@code terrain.class} codes; skipped on facts-only releases);</li>
     *   <li>{@code distinct}: the {@code state} canaries listed in {@code of} all pass and their (value class,
     *       status) results are pairwise different.</li>
     *   <li>{@code edge}: {@code places} are exactly two neighbouring tiles given by {@code tile} ({@code "q_r"}); their
     *       shared edge, in canonical form (E, NE or NW of one tile), is in {@code edges/corridors.json} with a kind in
     *       {@code in} (e.g. {@code road+rail}) and optional cost bounds {@code min}/{@code max};</li>
     *   <li>{@code lake}: a lake of a name in {@code in} occupies at least {@code min} km² on the tile
     *       given by {@code at};</li>
     *   <li>{@code unesco}: the tile at {@code at} contains the component ids in {@code in}. With one component,
     *       optional {@code name} checks its German and English labels.</li>
     * </ul>
     */
    public record Canary(String id, String description, String type, Target at, List<Target> places, String metric,
            List<String> in, List<String> notIn, Boolean corridors, Boolean expect, List<Double> point, Double withinKm,
            String country, Double min, Double max, String iso, String value, String status,
            Map<String, Double> shares, List<String> popFrom, List<String> of, Label name) {

        /** A canary without the {@code state}/{@code distinct} fields. */
        public Canary(String id, String description, String type, Target at, List<Target> places, String metric,
                List<String> in, List<String> notIn, Boolean corridors, Boolean expect, List<Double> point,
                Double withinKm, String country, Double min, Double max, String iso) {
            this(id, description, type, at, places, metric, in, notIn, corridors, expect, point, withinKm, country, min,
                    max, iso, null, null, null, null, null, null);
        }
    }

    private final Release rel;
    private final Path dir;
    private final Db db;
    private final String schema;
    private final HexGrid grid = HexGrid.eu3035();
    private Passability withCorridors;
    private Passability withoutCorridors;
    /** Canaries of the evaluated file by id (for {@code distinct}). */
    private final Map<String, Canary> byId = new HashMap<>();

    /**
     * @param db     database for {@code populationTotal}, or null (then skipped)
     * @param schema facts schema, or null
     */
    public Canaries(Release rel, Path dir, Db db, String schema) {
        this.rel = rel;
        this.dir = dir;
        this.db = db;
        this.schema = schema == null ? null : FactsSchema.check(schema);
    }

    public static CanaryFile load(Path file) throws IOException {
        return load(file.toAbsolutePath().normalize(), new HashSet<>());
    }

    private static CanaryFile load(Path file, Set<Path> parents) throws IOException {
        if (!parents.add(file)) {
            throw new IOException("Canary include cycle at " + file);
        }
        CanaryFile f;
        try {
            f = Mappers.YAML_STRICT.readValue(Files.readString(file), CanaryFile.class);
        } catch (RuntimeException e) {
            throw new IOException(file + ": " + e.getMessage(), e);
        }
        List<String> errors = new ArrayList<>();
        if (f == null || !Integer.valueOf(1).equals(f.schemaVersion())) {
            throw new IOException(file + ": schemaVersion must be 1");
        }
        List<Canary> checks = new ArrayList<>();
        if (f.includes() != null) {
            for (String name : f.includes()) {
                if (name == null || !name.matches("[a-z0-9][a-z0-9.-]*\\.yaml")) {
                    throw new IOException(file + ": invalid canary include " + name);
                }
                var included = load(file.resolveSibling(name), parents);
                if (!java.util.Objects.equals(f.world(), included.world())) {
                    throw new IOException(file + ": canary include " + name + " is for " + included.world());
                }
                checks.addAll(included.canaries());
            }
        }
        if (f.canaries() != null) {
            checks.addAll(f.canaries());
        }
        Set<String> ids = new HashSet<>();
        for (Canary c : checks) {
            if (c.id() == null || !ids.add(c.id())) {
                errors.add("missing or duplicate id " + c.id());
            }
            if (!TYPES.contains(c.type())) {
                errors.add(c.id() + ": type must be one of " + TYPES + ", not " + c.type());
            }
        }
        if (!errors.isEmpty()) {
            throw new IOException(file + ": " + String.join("; ", errors));
        }
        parents.remove(file);
        return new CanaryFile(f.schemaVersion(), f.world(), List.copyOf(checks));
    }

    /** Evaluates every canary into the verifier (one check per canary). */
    public void evaluate(CanaryFile file, Verifier v) {
        for (Canary c : file.canaries()) {
            byId.put(c.id(), c);
        }
        for (Canary c : file.canaries()) {
            String name = "canary " + c.id();
            try {
                Outcome o = evaluate(c);
                v.add(name, o.ok(), (o.skipped() ? "skipped: " : "") + o.detail());
            } catch (Exception e) {
                v.add(name, false, e.getClass().getSimpleName() + ": " + e.getMessage());
            }
        }
    }

    /** Result of one canary. */
    public record Outcome(boolean ok, boolean skipped, String detail) {

        static Outcome pass(String detail) {
            return new Outcome(true, false, detail);
        }

        static Outcome fail(String detail) {
            return new Outcome(false, false, detail);
        }

        static Outcome skip(String detail) {
            return new Outcome(true, true, detail);
        }
    }

    public Outcome evaluate(Canary c) throws Exception {
        return switch (c.type()) {
            case "category" -> category(c);
            case "connected" -> connected(c);
            case "route" -> route(c);
            case "maxNear" -> maxNear(c);
            case "countNear" -> countNear(c);
            case "country" -> country(c);
            case "range" -> range(c);
            case "explorerRange", "explorerMissing", "explorerRank" -> explorerValue(c);
            case "populationTotal" -> populationTotal(c);
            case "state" -> state(c).outcome();
            case "distinct" -> distinct(c);
            case "edge" -> edge(c);
            case "lake" -> lake(c);
            case "unesco" -> unesco(c);
            case "wonder" -> wonder(c);
            case "municipalityStatus" -> municipalityStatus(c);
            default -> throw new IllegalArgumentException("unknown canary type " + c.type());
        };
    }

    private Outcome municipalityStatus(Canary c) {
        if (c.at() != null) {
            AdminUnit unit = rel.unit(c.at().place());
            if (unit == null || !"municipality".equals(unit.level()) || c.status() == null) {
                return Outcome.fail("expected an admin unit id of a municipality and a status");
            }
            String detail = unit.name() + " (" + unit.code() + "): " + unit.status();
            return c.status().equals(unit.status()) ? Outcome.pass(detail)
                    : Outcome.fail(detail + ", expected " + c.status());
        }
        if (c.iso() == null || c.min() == null || c.max() == null) {
            return Outcome.fail("expected iso, min and max for a municipality status count");
        }
        long count = 0;
        List<String> unmatched = new ArrayList<>();
        for (AdminUnit unit : rel.units()) {
            if (!c.iso().equals(unit.iso()) || !"municipality".equals(unit.level())) continue;
            if (unit.status() == null) {
                unmatched.add(unit.code());
            } else if (c.status() == null || c.status().equals(unit.status())) {
                count++;
            }
        }
        if (!unmatched.isEmpty()) {
            return Outcome.fail("municipalities without status: " + unmatched);
        }
        String detail = c.iso() + " " + (c.status() == null ? "municipalities with status" : c.status()) + ": " + count;
        return count >= c.min() && count <= c.max() ? Outcome.pass(detail)
                : Outcome.fail(detail + ", expected [" + c.min() + ", " + c.max() + "]");
    }

    /** {@code edge}: the canonical edge between two neighbouring tiles is a corridor of one of the kinds in {@code in}. */
    private Outcome edge(Canary c) throws IOException {
        if (c.places() == null || c.places().size() != 2 || c.places().stream().anyMatch(p -> p.tile() == null)
                || c.in() == null || c.in().isEmpty()) {
            return Outcome.fail("an edge canary needs places: two {tile: q_r} and in: [kinds]");
        }
        Hex a = Hex.parseKey(c.places().get(0).tile());
        Hex b = Hex.parseKey(c.places().get(1).tile());
        Direction toward = null;
        for (Direction d : Direction.values()) {
            if (a.neighbour(d).equals(b)) {
                toward = d;
            }
        }
        if (toward == null) {
            return Outcome.fail(a.key() + " and " + b.key() + " are not neighbours");
        }
        Edge e = new Edge(a, toward).canonical();
        String name = e.tile().key() + " " + e.dir();
        if (rel.indexOf(a).isEmpty() || rel.indexOf(b).isEmpty()) {
            return Outcome.fail("edge " + name + ": a tile is not in the release");
        }
        if (!rel.manifest().files().containsKey("edges/corridors.json")) {
            return missingRuleOutput("edges/corridors.json");
        }
        Corridor corridor = corridors(rel, this.dir).get(e);
        String edge = a.key() + " → " + b.key() + " (canonical " + name + ")";
        if (corridor == null) {
            return Outcome.fail(edge + " is not a corridor");
        }
        String detail = edge + " is a " + corridor.kind() + " corridor (cost " + corridor.cost() + ")";
        if (!c.in().contains(corridor.kind())) {
            return Outcome.fail(detail + ", expected " + c.in());
        }
        if ((c.min() != null && corridor.cost() < c.min()) || (c.max() != null && corridor.cost() > c.max())) {
            return Outcome.fail(detail + ", outside expected cost bounds [" + c.min() + ", " + c.max() + "]");
        }
        return Outcome.pass(detail);
    }

    private Outcome lake(Canary c) {
        var files = rel.manifest().files();
        String path = LakeFeature.path(files);
        if (!files.containsKey(path)) {
            return missingRuleOutput(path);
        }
        if (c.at() == null || c.in() == null || c.in().isEmpty() || c.min() == null || !(c.min() > 0)) {
            return Outcome.fail("a lake canary needs at, in (lake names) and positive min (km²)");
        }
        int tile = resolve(c.at());
        for (LakeFeature lake : rel.lakes()) {
            if (lake.tile() == tile && c.in().contains(lake.name()) && lake.areaKm2().doubleValue() >= c.min()) {
                return Outcome.pass(lake.name() + " on " + where(tile) + ": " + lake.areaKm2() + " km²");
            }
        }
        return Outcome.fail("expected " + c.in() + " with ≥ " + c.min() + " km² on " + where(tile));
    }

    /** Registers canaries for {@code distinct} when evaluating single canaries (tests). */
    void register(Canary c) {
        byId.put(c.id(), c);
    }

    // ------------------------------------------------------------------ distinct states

    /** Outcome of a {@code state} canary plus its result key ({@code metric: value class / status}). */
    record State(Outcome outcome, String valueClass, String status, String metric) {

        String key() {
            return valueClass + " / " + (status == null ? "no status" : status);
        }
    }

    State state(Canary c) {
        String metric = c.metric() == null ? "pop.total" : c.metric();
        if (c.value() == null || !VALUE_CLASSES.contains(c.value()) || c.status() == null) {
            throw new IllegalArgumentException("state needs value (" + VALUE_CLASSES + ") and status (code or none)");
        }
        MetricValues v = numeric(metric);
        if (v == null) {
            return new State(Outcome.skip("release has no " + metric), null, null, metric);
        }
        int t = resolve(c.at());
        String valueClass = v.isNull(t) ? "null" : v.number(t) == 0 ? "zero" : v.number(t) > 0 ? "positive"
                : "negative";
        String status = v.status(t);
        List<String> problems = new ArrayList<>();
        if (!valueClass.equals(c.value())) {
            problems.add("value " + valueClass + ", expected " + c.value());
        }
        String expStatus = "none".equals(c.status()) ? null : c.status();
        if (!java.util.Objects.equals(status, expStatus)) {
            problems.add("status " + (status == null ? "none" : status) + ", expected " + c.status());
        }
        StringBuilder d = new StringBuilder(String.format(Locale.ROOT, "%s → tile %s: %s = %s (%s)",
                c.at().describe(), where(t), metric, v.isNull(t) ? "null" : num(v.number(t)),
                status == null ? "no status" : "status " + status));
        Map<String, Double> shares = new java.util.TreeMap<>();
        CountryShares s = rel.countryShares();
        for (int i = 0; i < s.tile().length; i++) {
            if (s.tile()[i] == t) {
                shares.merge(s.iso()[i], s.share()[i], Double::sum);
            }
        }
        if (c.shares() != null) {
            d.append("; shares ").append(shares);
            c.shares().forEach((iso, min) -> {
                if (shares.getOrDefault(iso, 0.0) < min || shares.getOrDefault(iso, 0.0) <= 0) {
                    problems.add("share of " + iso + " " + num(shares.getOrDefault(iso, 0.0)) + " < " + num(min));
                }
            });
        }
        if (c.popFrom() != null) {
            Map<String, Double> byIso = populationByIso(t);
            d.append("; population by country ").append(byIso);
            for (String iso : c.popFrom()) {
                if (!(byIso.getOrDefault(iso, 0.0) > 0)) {
                    problems.add("no population from " + iso);
                }
            }
        }
        if (c.in() != null) {
            MetricValues terrain = rel.values("terrain.class");
            if (terrain == null) {
                return new State(missingRuleOutput("terrain.class"), valueClass, status, metric);
            }
            d.append("; terrain ").append(terrain.code(t));
            if (!c.in().contains(terrain.code(t))) {
                problems.add("terrain " + terrain.code(t) + ", expected one of " + c.in());
            }
        }
        if (!problems.isEmpty()) {
            d.append(" — ").append(String.join("; ", problems));
        }
        return new State(new Outcome(problems.isEmpty(), false, d.toString()), valueClass, status, metric);
    }

    /**
     * Allocated population of a tile by country of the unit ({@code tiles/fragments.json}: the {@code pop} column, or
     * popWeight × pop.total for releases without it).
     */
    Map<String, Double> populationByIso(int tile) {
        Fragments f = rel.fragments();
        Map<String, String> isoOf = new HashMap<>();
        rel.units().forEach(u -> isoOf.put(u.id(), u.iso()));
        MetricValues pop = rel.values("pop.total");
        Map<String, Double> out = new java.util.TreeMap<>();
        for (int i = 0; i < f.tile().length; i++) {
            if (f.tile()[i] != tile) {
                continue;
            }
            double p;
            if (f.pop() != null) {
                p = f.pop()[i];
            } else {
                p = pop == null || pop.isNull(tile) ? Double.NaN : f.popWeight()[i] * pop.number(tile);
            }
            if (!Double.isNaN(p)) {
                out.merge(isoOf.getOrDefault(f.unit()[i], "?"), p, Double::sum);
            }
        }
        out.replaceAll((k, x) -> Math.round(x * 10) / 10.0);
        return out;
    }

    private Outcome distinct(Canary c) throws Exception {
        if (c.of() == null || c.of().size() < 2) {
            throw new IllegalArgumentException("distinct needs at least 2 state canaries in 'of'");
        }
        List<String> results = new ArrayList<>();
        Map<String, String> seen = new HashMap<>();
        List<String> problems = new ArrayList<>();
        for (String id : c.of()) {
            Canary s = byId.get(id);
            if (s == null || !"state".equals(s.type())) {
                throw new IllegalArgumentException(id + " is not a state canary of this file");
            }
            State st = state(s);
            if (st.outcome().skipped()) {
                return Outcome.skip(id + ": " + st.outcome().detail());
            }
            if (!st.outcome().ok()) {
                problems.add(id + " fails");
            }
            results.add(id + " → " + st.metric() + " " + st.key());
            String prev = seen.put(st.key(), id);
            if (prev != null) {
                problems.add(prev + " and " + id + " give the same result (" + st.key() + ")");
            }
        }
        return new Outcome(problems.isEmpty(), false, results.size() + " states: " + String.join("; ", results)
                + (problems.isEmpty() ? "; all different" : " — " + String.join("; ", problems)));
    }

    // ------------------------------------------------------------------ targets

    /** Tile index of a target; throws with a readable reason if it cannot be resolved. */
    int resolve(Target t) {
        if (t == null) {
            throw new IllegalArgumentException("canary needs 'at'");
        }
        int given = (t.place() != null ? 1 : 0) + (t.tile() != null ? 1 : 0) + (t.xy() != null ? 1 : 0);
        if (given != 1) {
            throw new IllegalArgumentException("target needs exactly one of place, tile, xy: " + t);
        }
        Hex hex;
        if (t.tile() != null) {
            hex = Hex.parseKey(t.tile());
        } else if (t.xy() != null) {
            if (t.xy().size() != 2) {
                throw new IllegalArgumentException("xy needs [x, y]: " + t.xy());
            }
            hex = grid.hexAt(t.xy().get(0), t.xy().get(1));
        } else {
            PlaceMatcher.Match m = PlaceMatcher.match(rel, t.place());
            if (m.resolved() == null) {
                throw new IllegalArgumentException(m.candidates().isEmpty() ? "no admin unit matches '" + t.place()
                        + "'" : "'" + t.place() + "' is ambiguous (" + m.candidates().size() + " candidates)");
            }
            String pick = t.pick() == null ? "unit" : t.pick();
            return switch (pick) {
                case "unit" -> {
                    if (m.resolved().tile() < 0) {
                        throw new IllegalArgumentException(t.place() + " has no tile in the release");
                    }
                    yield m.resolved().tile();
                }
                case "populous" -> populous(m.resolved().unit(), m.resolved().tile());
                default -> throw new IllegalArgumentException("pick must be unit or populous: " + pick);
            };
        }
        OptionalInt i = rel.indexOf(hex);
        if (i.isEmpty()) {
            throw new IllegalArgumentException(t.describe() + " → tile " + hex.key() + " is not in the release");
        }
        return i.getAsInt();
    }

    /** The tile with most of the unit's allocated population (popWeight × pop.total); ties → lower index. */
    private int populous(AdminUnit unit, int fallback) {
        Fragments f = rel.fragments();
        MetricValues pop = rel.values("pop.total");
        int best = -1;
        double bestPop = -1;
        for (int i = 0; i < f.tile().length; i++) {
            if (!f.unit()[i].equals(unit.id()) || pop == null || pop.isNull(f.tile()[i])) {
                continue;
            }
            double p = f.popWeight()[i] * pop.number(f.tile()[i]);
            if (p > bestPop || (p == bestPop && f.tile()[i] < best)) {
                bestPop = p;
                best = f.tile()[i];
            }
        }
        if (best < 0) {
            if (fallback < 0) {
                throw new IllegalArgumentException(unit.name() + " has no populated fragment and no tile");
            }
            return fallback;
        }
        return best;
    }

    private String where(int tile) {
        return rel.hex(tile).key();
    }

    // ------------------------------------------------------------------ canary types

    private Outcome category(Canary c) {
        String metric = c.metric() == null ? "terrain.class" : c.metric();
        MetricValues v = rel.values(metric);
        if (v == null) {
            return missingMetric(metric);
        }
        if (!v.categorical()) {
            throw new IllegalArgumentException(metric + " is not categorical");
        }
        int t = resolve(c.at());
        String code = v.code(t);
        boolean ok = code != null && (c.in() == null || c.in().contains(code))
                && (c.notIn() == null || !c.notIn().contains(code));
        return new Outcome(ok, false, c.at().describe() + " → tile " + where(t) + ": " + metric + " = " + code
                + (c.in() != null ? ", expected one of " + c.in() : "")
                + (c.notIn() != null ? ", expected none of " + c.notIn() : ""));
    }

    private Outcome missingMetric(String metric) {
        return metric.startsWith("terrain.") ? missingRuleOutput(metric) : Outcome.skip("release has no " + metric);
    }

    private Outcome missingRuleOutput(String output) {
        String ruleset = rel.manifest().ruleset();
        boolean rulesEdition = ruleset != null && !FactsSchema.FACTS_ONLY_RULESET.equals(ruleset);
        if (rulesEdition || rel.values("terrain.class") != null || rel.values("terrain.passable") != null) {
            return Outcome.fail("rules edition has no " + output);
        }
        return Outcome.skip("facts-only release (no " + output + ")");
    }

    private Outcome route(Canary c) throws IOException {
        if (rel.values("terrain.passable") == null) {
            return missingRuleOutput("terrain.passable");
        }
        return route(c, graph(false));
    }

    Outcome route(Canary c, Passability graph) {
        if (c.places() == null || c.places().size() < 2 || c.withinKm() == null
                || !Double.isFinite(c.withinKm()) || c.withinKm() <= 0 || c.max() == null || c.max() < 0
                || c.max() > Integer.MAX_VALUE || c.max() != Math.rint(c.max())) {
            throw new IllegalArgumentException("route needs ≥2 places, positive withinKm and non-negative integer max");
        }
        List<Hex> waypoints = c.places().stream().map(p -> rel.hex(resolve(p))).toList();
        List<String> legs = new ArrayList<>();
        for (int i = 1; i < waypoints.size(); i++) {
            Hex from = waypoints.get(i - 1);
            Hex to = waypoints.get(i);
            long maxSteps = from.distance(to) + c.max().intValue();
            int steps = routeSteps(graph, from, to, c.withinKm() * 1_000, maxSteps);
            String leg = c.places().get(i - 1).describe() + " " + from + " → " + c.places().get(i).describe() + " " + to;
            String bound = c.withinKm() + " km from the direct segment and ≤" + maxSteps + " steps";
            if (steps < 0) {
                return Outcome.fail(leg + ": no terrain route within " + bound);
            }
            legs.add(leg + ": " + steps + " steps (≤" + maxSteps + ")");
        }
        return Outcome.pass("terrain route within " + c.withinKm() + " km per leg: " + String.join("; ", legs));
    }

    private int routeSteps(Passability graph, Hex start, Hex end, double metres, long maxSteps) {
        if (!graph.tilePassable(graph.indexOf(start)) || !graph.tilePassable(graph.indexOf(end))) {
            return -1;
        }
        Point a = grid.center(start);
        Point b = grid.center(end);
        Line2D segment = new Line2D.Double(a.x(), a.y(), b.x(), b.y());
        ArrayDeque<Hex> queue = new ArrayDeque<>();
        Map<Hex, Integer> steps = new HashMap<>();
        queue.add(start);
        steps.put(start, 0);
        while (!queue.isEmpty()) {
            Hex tile = queue.remove();
            int distance = steps.get(tile);
            if (tile.equals(end)) {
                return distance;
            }
            if (distance >= maxSteps) {
                continue;
            }
            for (Direction direction : Direction.values()) {
                Hex next = tile.neighbour(direction);
                Point center = grid.center(next);
                if (!steps.containsKey(next) && graph.edgePassable(new Edge(tile, direction))
                        && segment.ptSegDist(center.x(), center.y()) <= metres) {
                    steps.put(next, distance + 1);
                    queue.add(next);
                }
            }
        }
        return -1;
    }

    private Outcome connected(Canary c) throws IOException {
        if (c.places() == null || c.places().size() < 2) {
            throw new IllegalArgumentException("connected needs at least 2 places");
        }
        boolean useCorridors = c.corridors() == null || c.corridors();
        boolean expect = c.expect() == null || c.expect();
        if (rel.values("terrain.passable") == null) {
            return missingRuleOutput("terrain.passable");
        }
        if (useCorridors && !rel.manifest().files().containsKey("edges/corridors.json")) {
            return missingRuleOutput("edges/corridors.json");
        }
        Passability g = graph(useCorridors);
        List<Integer> tiles = new ArrayList<>();
        List<String> names = new ArrayList<>();
        for (Target t : c.places()) {
            int i = resolve(t);
            tiles.add(i);
            names.add(t.describe() + " " + where(i) + " [component " + g.component(i) + "]");
        }
        boolean ok;
        if (expect) {
            ok = tiles.stream().allMatch(i -> g.connected(i, tiles.getFirst()));
        } else {
            ok = tiles.stream().skip(1).noneMatch(i -> g.connected(i, tiles.getFirst()));
        }
        int comp = g.component(tiles.getFirst());
        return new Outcome(ok, false, (expect ? "all connected" : "first not connected to the others")
                + (useCorridors ? " (with corridors)" : " (terrain only, no corridors)") + ": "
                + String.join(" ↔ ", names) + "; component " + comp + " has " + g.componentSize(comp) + " tiles");
    }

    /** The passability graph of the release (requires terrain.passable). */
    Passability graph(boolean useCorridors) throws IOException {
        Passability cached = useCorridors ? withCorridors : withoutCorridors;
        if (cached != null) {
            return cached;
        }
        boolean[] passable = new boolean[rel.tileCount()];
        MetricValues p = rel.values("terrain.passable");
        for (int i = 0; i < passable.length; i++) {
            passable[i] = "yes".equals(p.code(i));
        }
        List<Hex> tiles = new ArrayList<>();
        for (int i = 0; i < rel.tileCount(); i++) {
            tiles.add(rel.hex(i));
        }
        Map<Edge, Corridor> corridors = useCorridors ? corridors(rel, dir) : Map.of();
        Passability g = Passability.compute(tiles, passable, corridors);
        if (useCorridors) {
            withCorridors = g;
        } else {
            withoutCorridors = g;
        }
        return g;
    }

    /** {@code edges/corridors.json} as canonical edge → corridor. */
    static Map<Edge, Corridor> corridors(Release rel, Path dir) throws IOException {
        Map<Edge, Corridor> out = new HashMap<>();
        if (!rel.manifest().files().containsKey("edges/corridors.json")) {
            return out;
        }
        JsonNode n = Mappers.JSON.readTree(dir.resolve("edges/corridors.json").toFile());
        for (int i = 0; i < n.path("tile").size(); i++) {
            int t = n.path("tile").get(i).asInt();
            out.put(new Edge(rel.hex(t), Direction.valueOf(n.path("dir").get(i).asString())),
                    new Corridor(n.path("kind").get(i).asString(), n.path("cost").get(i).asInt()));
        }
        return out;
    }

    private Outcome maxNear(Canary c) {
        MetricValues v = numeric(c.metric());
        if (v == null) {
            return Outcome.skip("release has no " + c.metric());
        }
        List<Point> points = maxNearPoints(c);
        int best = -1;
        for (int i = 0; i < rel.tileCount(); i++) {
            if (v.isNull(i) || (c.country() != null && !c.country().equals(rel.country(i)))) {
                continue;
            }
            if (best < 0 || v.number(i) > v.number(best)) {
                best = i;
            }
        }
        if (best < 0) {
            return Outcome.fail("no tile with a value");
        }
        int tile = best;
        Point p = points.stream().min(java.util.Comparator.comparingDouble(point -> distanceKm(tile, point)))
                .orElseThrow();
        double d = distanceKm(tile, p);
        return new Outcome(d <= c.withinKm(), false, String.format(Locale.ROOT,
                "highest %s%s = %.1f on tile %s, %.1f km from (%.0f, %.0f) (limit %.1f km)", c.metric(),
                c.country() == null ? "" : " in " + c.country(), v.number(best), where(best), d, p.x(), p.y(),
                c.withinKm()));
    }

    private static List<Point> maxNearPoints(Canary c) {
        if (c.places() == null) {
            return List.of(point(c));
        }
        if (c.point() != null || c.withinKm() == null || c.places().isEmpty()
                || c.places().stream().anyMatch(t -> t.xy() == null || t.xy().size() != 2)) {
            throw new IllegalArgumentException("maxNear needs withinKm and either point or a list of xy places");
        }
        return c.places().stream().map(t -> new Point(t.xy().get(0), t.xy().get(1))).toList();
    }

    private Outcome countNear(Canary c) {
        String metric = c.metric() == null ? "terrain.class" : c.metric();
        MetricValues v = rel.values(metric);
        if (v == null) {
            return missingMetric(metric);
        }
        if (c.in() == null || c.min() == null) {
            throw new IllegalArgumentException("countNear needs in and min");
        }
        Point p = point(c);
        List<String> found = new ArrayList<>();
        for (int i = 0; i < rel.tileCount(); i++) {
            if (distanceKm(i, p) <= c.withinKm() && v.code(i) != null && c.in().contains(v.code(i))) {
                found.add(where(i));
            }
        }
        return new Outcome(found.size() >= c.min(), false, String.format(Locale.ROOT,
                "%d tiles with %s in %s within %.1f km of (%.0f, %.0f): %s (need ≥ %.0f)", found.size(), metric,
                c.in(), c.withinKm(), p.x(), p.y(), found, c.min()));
    }

    private Outcome country(Canary c) {
        int t = resolve(c.at());
        String iso = rel.country(t);
        if (c.min() == null) {
            return new Outcome(c.iso() != null && c.iso().equals(iso), false, c.at().describe() + " → tile "
                    + where(t) + ": majority country " + iso + ", expected " + c.iso());
        }
        CountryShares s = rel.countryShares();
        double share = 0;
        List<String> all = new ArrayList<>();
        for (int i = 0; i < s.tile().length; i++) {
            if (s.tile()[i] == t) {
                all.add(s.iso()[i] + " " + num(s.share()[i]));
                if (s.iso()[i].equals(c.iso())) {
                    share += s.share()[i];
                }
            }
        }
        return new Outcome(share >= c.min(), false, String.format(Locale.ROOT, "%s → tile %s: share of %s = %s, "
                + "expected ≥ %s (shares %s, majority %s)", c.at().describe(), where(t), c.iso(), num(share),
                num(c.min()), all, iso));
    }

    private Outcome range(Canary c) {
        MetricValues v = numeric(c.metric());
        if (v == null) {
            return Outcome.skip("release has no " + c.metric());
        }
        if (c.at() == null) {
            double min = Double.POSITIVE_INFINITY;
            double max = Double.NEGATIVE_INFINITY;
            for (int i = 0; i < rel.tileCount(); i++) {
                if (!v.isNull(i)) {
                    min = Math.min(min, v.number(i));
                    max = Math.max(max, v.number(i));
                }
            }
            if (!Double.isFinite(min)) {
                return Outcome.fail(c.metric() + " has no numeric values");
            }
            boolean ok = (c.min() == null || min >= c.min()) && (c.max() == null || max <= c.max());
            return new Outcome(ok, false, c.metric() + " spans [" + num(min) + ", " + num(max)
                    + "], expected within [" + c.min() + ", " + c.max() + "]");
        }
        int t = resolve(c.at());
        if (v.isNull(t)) {
            return Outcome.fail(c.at().describe() + " → tile " + where(t) + ": " + c.metric() + " is null ("
                    + v.status(t) + ")");
        }
        double x = v.number(t);
        boolean ok = (c.min() == null || x >= c.min()) && (c.max() == null || x <= c.max());
        return new Outcome(ok, false, String.format(Locale.ROOT, "%s → tile %s: %s = %s, expected [%s, %s]",
                c.at().describe(), where(t), c.metric(), num(x), c.min() == null ? "−∞" : num(c.min()),
                c.max() == null ? "∞" : num(c.max())));
    }

    /** A published wonder has the expected name, value bounds and optional marker proximity. */
    private Outcome wonder(Canary c) {
        for (var feature : rel.wonders()) {
            if (!feature.id().equals(c.metric())) continue;
            var stat = feature.statistic();
            if (c.in() != null && !c.in().contains(feature.name().de()) && !c.in().contains(feature.name().en())) {
                return Outcome.fail("unexpected wonder " + feature.name().de());
            }
            if (c.min() != null || c.max() != null) {
                if (stat == null) return Outcome.fail("missing wonder statistic");
                double value = stat.value().doubleValue();
                if (c.min() != null && value < c.min() || c.max() != null && value > c.max()) {
                    return Outcome.fail("unexpected " + value + " " + stat.unit());
                }
            }
            if (c.point() != null && feature.sites().stream().noneMatch(site ->
                    Math.hypot(site.x() - c.point().get(0), site.y() - c.point().get(1)) <= 1000 * c.withinKm())) {
                return Outcome.fail("no marker within " + c.withinKm() + " km of " + c.point());
            }
            return Outcome.pass(feature.name().de() + (stat == null ? "" : ": " + stat.value() + " " + stat.unit()));
        }
        return Outcome.fail("missing wonder " + c.metric());
    }

    private Outcome unesco(Canary c) {
        if (c.at() == null || c.in() == null || c.in().isEmpty()) {
            throw new IllegalArgumentException("unesco needs at and in (component ids)");
        }
        int tile = resolve(c.at());
        var features = rel.unesco().stream().filter(f -> f.tile() == tile).toList();
        if (c.name() != null) {
            if (c.in().size() != 1) {
                throw new IllegalArgumentException("unesco name needs exactly one component id in in");
            }
            String id = c.in().getFirst();
            var actual = features.stream().filter(f -> id.equals(f.id())).map(f -> f.name()).findFirst().orElse(null);
            return new Outcome(c.name().equals(actual), false,
                    where(tile) + " component " + id + " name " + actual + ", expected " + c.name());
        }
        List<String> ids = features.stream().map(f -> f.id()).toList();
        return new Outcome(ids.containsAll(c.in()), false, where(tile) + " carries " + ids + ", expected " + c.in());
    }

    private Outcome explorerValue(Canary c) {
        if (c.at() == null || c.at().place() == null || c.metric() == null) {
            throw new IllegalArgumentException(c.type() + " needs at.place (unit id) and metric");
        }
        if (rel.explorer() == null) {
            return Outcome.fail("release has no Explorer");
        }
        String id = c.at().place();
        for (var level : rel.explorer().levels()) {
            for (int i = 0; i < level.units().size(); i++) {
                if (!id.equals(level.units().get(i).id())) {
                    continue;
                }
                var column = level.columns().stream().filter(col -> c.metric().equals(col.id())).findFirst();
                if (column.isEmpty()) {
                    return Outcome.fail("Explorer " + level.id() + " has no column " + c.metric());
                }
                var values = column.get().values();
                Object value = values.get(i);
                if ("explorerMissing".equals(c.type())) {
                    String status = column.get().status().get(i);
                    return new Outcome(value == null && "missing".equals(status), false,
                            id + " " + c.metric() + " = " + value + " / " + status + ", expected null / missing");
                }
                if (!(value instanceof Number n)) {
                    return Outcome.fail(id + " has no numeric Explorer value for " + c.metric());
                }
                double x = n.doubleValue();
                if ("explorerRank".equals(c.type())) {
                    if (c.max() == null || c.max() < 1) {
                        throw new IllegalArgumentException("explorerRank needs a positive maximum rank");
                    }
                    long rank = 1 + values.stream().filter(v -> v instanceof Number number && number.doubleValue() > x)
                            .count();
                    return new Outcome(rank <= c.max(), false, id + " " + c.metric() + " ranks " + rank
                            + " (" + num(x) + "), expected rank ≤ " + c.max().intValue());
                }
                if (c.min() == null && c.max() == null) {
                    throw new IllegalArgumentException("explorerRange needs min or max");
                }
                boolean ok = (c.min() == null || x >= c.min()) && (c.max() == null || x <= c.max());
                return new Outcome(ok, false, id + " " + c.metric() + " = " + num(x)
                        + ", expected [" + c.min() + ", " + c.max() + "]");
            }
        }
        return Outcome.fail("Explorer unit not found: " + id);
    }

    private Outcome populationTotal(Canary c) throws Exception {
        if (db == null || schema == null) {
            return Outcome.skip("needs the facts database (run without --no-db)");
        }
        String metric = c.metric() == null ? "pop.total" : c.metric();
        Map<String, Object> zones = db.one("""
                WITH zones AS (
                    SELECT o.value, (SELECT sum(a.value) FROM S.allocation a
                        WHERE a.metric_id = o.metric_id AND a.zone_id = o.zone_id) AS allocated
                    FROM S.observation o WHERE o.metric_id = ? AND o.zone_id NOT LIKE 'census:%'
                )
                SELECT count(*) AS zones, coalesce(sum(value), 0) AS source,
                       coalesce(sum(allocated), 0) AS allocated,
                       count(*) FILTER (WHERE value IS NOT NULL AND
                           (allocated IS NULL OR abs(allocated - value) > 1e-6 * greatest(1, value))) AS mismatches
                FROM zones
                """.replace("S.", schema + "."), metric);
        double source = ((Number) zones.get("source")).doubleValue();
        double allocated = ((Number) zones.get("allocated")).doubleValue();
        // tiles without a value (suppressed or missing census cells) are in no published total
        double tilesDb = ((Number) db.scalar("""
                SELECT coalesce(sum(a.value), 0) FROM S.allocation a
                WHERE a.metric_id = ? AND a.tile_idx IS NOT NULL AND EXISTS (SELECT 1 FROM S.tile_metric m
                    WHERE m.metric_id = a.metric_id AND m.tile_idx = a.tile_idx AND m.value IS NOT NULL)
                """.replace("S.", schema + "."), metric)).doubleValue();
        MetricValues v = numeric(metric);
        if (v == null) {
            return Outcome.fail("release has no " + metric);
        }
        double tilesRel = 0;
        int present = 0;
        for (int i = 0; i < v.size(); i++) {
            if (!v.isNull(i)) {
                tilesRel += v.number(i);
                present++;
            }
        }
        long mismatches = ((Number) zones.get("mismatches")).longValue();
        boolean conserved = mismatches == 0 && Math.abs(allocated - source) <= 1e-6 * Math.max(1, source);
        boolean expectedSource = (c.min() == null || source >= c.min()) && (c.max() == null || source <= c.max());
        // every tile value is rounded to 0.1 persons
        boolean released = Math.abs(tilesRel - tilesDb) <= 0.05 * present + 1e-6;
        return new Outcome(conserved && expectedSource && released, false, String.format(Locale.ROOT,
                "%s: %s municipalities Σ source %.1f, Σ allocated (tiles + outside) %.1f; release Σ over %d tiles "
                        + "%.1f = facts Σ tile allocations %.1f; %d zone mismatches%s",
                metric, zones.get("zones"), source, allocated, present, tilesRel, tilesDb, mismatches,
                expectedSource ? "" : "; expected source total in [" + c.min() + ", " + c.max() + "]"));
    }

    private MetricValues numeric(String metric) {
        if (metric == null) {
            throw new IllegalArgumentException("canary needs metric");
        }
        MetricValues v = rel.values(metric);
        if (v != null && v.categorical()) {
            throw new IllegalArgumentException(metric + " is categorical");
        }
        return v;
    }

    private static Point point(Canary c) {
        if (c.point() == null || c.point().size() != 2 || c.withinKm() == null) {
            throw new IllegalArgumentException("canary needs point [x, y] and withinKm");
        }
        return new Point(c.point().get(0), c.point().get(1));
    }

    private double distanceKm(int tile, Point p) {
        Point q = grid.center(rel.hex(tile));
        return Math.hypot(q.x() - p.x(), q.y() - p.y()) / 1000;
    }

    private static String num(double x) {
        return x == Math.rint(x) ? String.format(Locale.ROOT, "%.0f", x) : String.format(Locale.ROOT, "%.4g", x);
    }
}
