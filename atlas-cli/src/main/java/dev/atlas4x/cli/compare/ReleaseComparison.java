package dev.atlas4x.cli.compare;

import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.release.MetricValues;
import dev.atlas4x.cli.release.Model.CountryShares;
import dev.atlas4x.cli.release.Model.Fragments;
import dev.atlas4x.cli.release.Model.Metric;
import dev.atlas4x.cli.release.Release;
import dev.atlas4x.core.grid.Hex;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.OptionalInt;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import tools.jackson.databind.JsonNode;

/**
 * {@code atlas compare}: what one country's tiles look like in two releases of the same grid, typically a full world
 * ({@code fixture}: AT + LI + CH) and a world with that country only ({@code fixture-at}). As specified in docs/pipeline.md#compare,
 * adding countries must not change the country's tiles and contributions.
 *
 * <ol type="a">
 *   <li><b>Geography</b>, must be identical on every tile present in both: the tile set and order of the country's
 *       tiles, all EU-tier facts ({@code elev.*}, {@code slope.*}, {@code lowland.share}, water/glacier/forest share,
 *       {@code built.*}, {@code ghsl.pop}), {@code terrain.class}, {@code terrain.passable}, corridors and edge
 *       crossings;</li>
 *   <li><b>contributions of the country</b>, must be identical: its share per tile, the population and the GDP
 *       allocated from its units per tile (Σ {@code tiles/fragments.json → pop} and {@code → gdp} of its units);</li>
 *   <li><b>composition-dependent</b>, allowed to differ and only counted: {@code pop.total} and {@code pop.density}
 *       (mixed tiles hold other countries' people), {@code gdp.total} (a tile that is majority unassigned water in one
 *       world only is {@code outside} there), majority country and role, the shares of other countries.</li>
 * </ol>
 *
 * The evidence of (b) is required: {@code gdp.total}, {@code tiles/fragments.json} with its {@code pop} and
 * {@code gdp} columns must be present in both releases; a missing one is a difference (the comparison fails instead
 * of passing without comparing).
 *
 * Numbers are equal when they differ by at most {@link #REL_TOLERANCE} relative (after the release rounding, i.e. as
 * published); statuses must be equal.
 */
public final class ReleaseComparison {

    public static final double REL_TOLERANCE = 1e-9;
    static final int SAMPLES = 8;

    /** One category: compared items, differences and a few examples. */
    public static final class Category {
        final String name;
        long compared;
        long differing;
        final List<String> samples = new ArrayList<>();
        final Map<String, Object> details = new LinkedHashMap<>();

        Category(String name) {
            this.name = name;
        }

        void diff(String what) {
            differing++;
            if (samples.size() < SAMPLES) {
                samples.add(what);
            }
        }

        public boolean identical() {
            return differing == 0;
        }

        public long compared() {
            return compared;
        }

        public long differing() {
            return differing;
        }

        public Map<String, Object> details() {
            return details;
        }

        public List<String> samples() {
            return samples;
        }

        Map<String, Object> json() {
            Map<String, Object> o = new LinkedHashMap<>();
            o.put("compared", compared);
            o.put("differing", differing);
            o.putAll(details);
            o.put("samples", samples);
            return o;
        }
    }

    /** Result: (a) geography, (b) contributions of the country, (c) composition-dependent differences. */
    public record Result(String iso, Category geography, Category contributions, Map<String, Long> composition,
            Map<String, Object> totals) {

        public boolean ok() {
            return geography.identical() && contributions.identical();
        }

        public Map<String, Object> json() {
            Map<String, Object> o = new LinkedHashMap<>();
            o.put("iso", iso);
            o.put("ok", ok());
            o.put("geography", geography.json());
            o.put("contributions", contributions.json());
            o.put("compositionDependent", composition);
            o.put("totals", totals);
            return o;
        }
    }

    private ReleaseComparison() {
    }

    /** Metrics of category (a): EU-tier facts and the terrain the ruleset derives from them. */
    static boolean geographic(String metricId) {
        return metricId.startsWith("elev.") || metricId.startsWith("slope.") || metricId.startsWith("built.")
                || metricId.startsWith("terrain.") || metricId.equals("ghsl.pop") || metricId.equals("lowland.share")
                || metricId.equals("water.share") || metricId.equals("glacier.share")
                || metricId.equals("forest.share");
    }

    static boolean same(double x, double y) {
        if (x == y) {
            return true;
        }
        return Math.abs(x - y) <= REL_TOLERANCE * Math.max(Math.abs(x), Math.abs(y));
    }

    public static Result compare(Release a, Release b, String iso) throws IOException {
        Category geo = new Category("geography");
        Category con = new Category("contributions");
        Map<String, Long> comp = new LinkedHashMap<>();
        Map<String, Object> totals = new LinkedHashMap<>();

        // tiles present in both, by address
        List<int[]> both = new ArrayList<>(); // {index in a, index in b}
        for (int i = 0; i < a.tileCount(); i++) {
            OptionalInt j = b.indexOf(a.hex(i));
            if (j.isPresent()) {
                both.add(new int[] {i, j.getAsInt()});
            }
        }
        geo.details.put("tilesA", a.tileCount());
        geo.details.put("tilesB", b.tileCount());
        geo.details.put("tilesInBoth", both.size());

        // (a) the country's tiles: same addresses in the same order
        List<String> tilesA = countryTiles(a, iso);
        List<String> tilesB = countryTiles(b, iso);
        geo.compared++;
        if (!tilesA.equals(tilesB)) {
            TreeSet<String> onlyA = new TreeSet<>(tilesA);
            tilesB.forEach(onlyA::remove);
            TreeSet<String> onlyB = new TreeSet<>(tilesB);
            tilesA.forEach(onlyB::remove);
            geo.diff(iso + " tiles differ: only in A " + onlyA + ", only in B " + onlyB
                    + (onlyA.isEmpty() && onlyB.isEmpty() ? " (order)" : ""));
        }
        geo.details.put(iso + "Tiles", tilesA.size());

        // (a) EU-tier facts and terrain
        List<String> metrics = new ArrayList<>();
        for (Metric m : a.metrics()) {
            if (geographic(m.id()) && b.metric(m.id()) != null) {
                metrics.add(m.id());
            }
        }
        for (Metric m : b.metrics()) {
            if (geographic(m.id()) && a.metric(m.id()) == null) {
                geo.compared++;
                geo.diff("metric " + m.id() + " only in B");
            }
        }
        for (Metric m : a.metrics()) {
            if (geographic(m.id()) && b.metric(m.id()) == null) {
                geo.compared++;
                geo.diff("metric " + m.id() + " only in A");
            }
        }
        long values = 0;
        for (String m : metrics) {
            MetricValues va = a.values(m);
            MetricValues vb = b.values(m);
            for (int[] p : both) {
                values++;
                geo.compared++;
                String d = differ(va, p[0], vb, p[1]);
                if (d != null) {
                    geo.diff(m + " " + a.hex(p[0]).key() + ": " + d);
                }
            }
        }
        geo.details.put("metrics", metrics);
        geo.details.put("values", values);

        // (a) corridors and crossings, by tile address (both tiles of the edge must be in both releases)
        for (String file : List.of("edges/corridors.json", "edges/crossings.json")) {
            TreeSet<String> ea = edges(a, file, b);
            TreeSet<String> eb = edges(b, file, a);
            if (ea == null && eb == null) {
                continue;
            }
            TreeSet<String> onlyA = new TreeSet<>(ea == null ? new TreeSet<>() : ea);
            if (eb != null) {
                onlyA.removeAll(eb);
            }
            TreeSet<String> onlyB = new TreeSet<>(eb == null ? new TreeSet<>() : eb);
            if (ea != null) {
                onlyB.removeAll(ea);
            }
            geo.compared += Math.max(ea == null ? 0 : ea.size(), eb == null ? 0 : eb.size());
            for (String e : onlyA) {
                geo.diff(file + " only in A: " + e);
            }
            for (String e : onlyB) {
                geo.diff(file + " only in B: " + e);
            }
            geo.details.put(file.substring("edges/".length(), file.length() - ".json".length()),
                    ea == null ? 0 : ea.size());
        }

        // (b) contributions of the country on the union of its tiles
        TreeSet<String> union = new TreeSet<>(tilesA);
        union.addAll(tilesB);
        Map<String, Double> shareA = shares(a, iso);
        Map<String, Double> shareB = shares(b, iso);
        for (Map.Entry<String, Release> e : Map.of("A", a, "B", b).entrySet().stream()
                .sorted(Map.Entry.comparingByKey()).toList()) {
            for (String missing : missingEvidence(e.getValue())) {
                con.compared++;
                con.diff("required evidence missing in " + e.getKey() + ": " + missing);
            }
        }
        Map<String, Double> popA = populationOf(a, iso);
        Map<String, Double> popB = populationOf(b, iso);
        Map<String, Double> gdpA = fragmentSums(a, iso, "gdp");
        Map<String, Double> gdpB = fragmentSums(b, iso, "gdp");
        boolean gdpColumns = gdpA != null && gdpB != null;
        double sumPop = 0;
        double sumGdp = 0;
        for (String key : union) {
            Hex h = Hex.parseKey(key);
            OptionalInt ia = a.indexOf(h);
            OptionalInt ib = b.indexOf(h);
            if (ia.isEmpty() || ib.isEmpty()) {
                con.compared++;
                con.diff(key + ": not in both releases");
                continue;
            }
            con.compared += 3;
            double sa = shareA.getOrDefault(key, 0.0);
            double sb = shareB.getOrDefault(key, 0.0);
            if (!same(sa, sb)) {
                con.diff(iso + " share " + key + ": " + sa + " vs " + sb);
            }
            Double pa = popA.get(key);
            Double pb = popB.get(key);
            if (!Objects.equals(pa == null, pb == null) || (pa != null && !same(pa, pb))) {
                con.diff(iso + " population " + key + ": " + pa + " vs " + pb);
            } else if (pa != null) {
                sumPop += pa;
            }
            if (gdpColumns) {
                Double ga = gdpA.get(key);
                Double gb = gdpB.get(key);
                if (!Objects.equals(ga == null, gb == null) || (ga != null && !same(ga, gb))) {
                    con.diff(iso + " gdp " + key + ": " + ga + " vs " + gb);
                } else if (ga != null) {
                    sumGdp += ga;
                }
            }
        }
        con.details.put("tiles", union.size());
        con.details.put("populationFrom", "tiles/fragments.json pop");
        con.details.put("gdpFrom", "tiles/fragments.json gdp");
        totals.put(iso + "Population", Math.round(sumPop * 10) / 10.0);
        totals.put(iso + "Gdp", Math.round(sumGdp * 100) / 100.0);

        // (c) composition-dependent: counted, not judged
        long popDiff = 0;
        long gdpDiff = 0;
        long densityDiff = 0;
        long countryDiff = 0;
        long roleDiff = 0;
        long otherShares = 0;
        Map<String, Map<String, Double>> otherA = otherShares(a, iso);
        Map<String, Map<String, Double>> otherB = otherShares(b, iso);
        for (int[] p : both) {
            String key = a.hex(p[0]).key();
            if (a.values("pop.total") != null && b.values("pop.total") != null
                    && differ(a.values("pop.total"), p[0], b.values("pop.total"), p[1]) != null) {
                popDiff++;
            }
            if (a.values("gdp.total") != null && b.values("gdp.total") != null
                    && differ(a.values("gdp.total"), p[0], b.values("gdp.total"), p[1]) != null) {
                gdpDiff++;
            }
            if (a.values("pop.density") != null && b.values("pop.density") != null
                    && differ(a.values("pop.density"), p[0], b.values("pop.density"), p[1]) != null) {
                densityDiff++;
            }
            if (!Objects.equals(a.country(p[0]), b.country(p[1]))) {
                countryDiff++;
            }
            if (!Objects.equals(a.role(p[0]), b.role(p[1]))) {
                roleDiff++;
            }
            if (!Objects.equals(otherA.getOrDefault(key, Map.of()), otherB.getOrDefault(key, Map.of()))) {
                otherShares++;
            }
        }
        comp.put("popTotalTiles", popDiff);
        comp.put("popDensityTiles", densityDiff);
        comp.put("gdpTotalTiles", gdpDiff);
        comp.put("majorityCountryTiles", countryDiff);
        comp.put("roleTiles", roleDiff);
        comp.put("otherSharesTiles", otherShares);
        return new Result(iso, geo, con, comp, totals);
    }

    /** Null if the tile values are equal (value within tolerance and status), else a description. */
    static String differ(MetricValues va, int ia, MetricValues vb, int ib) {
        if (va.categorical() != vb.categorical()) {
            return "kind differs";
        }
        if (!Objects.equals(va.status(ia), vb.status(ib))) {
            return "status " + va.status(ia) + " vs " + vb.status(ib);
        }
        if (va.isNull(ia) != vb.isNull(ib)) {
            return (va.isNull(ia) ? "null" : value(va, ia)) + " vs " + (vb.isNull(ib) ? "null" : value(vb, ib));
        }
        if (va.isNull(ia)) {
            return null;
        }
        if (va.categorical()) {
            return va.code(ia).equals(vb.code(ib)) ? null : va.code(ia) + " vs " + vb.code(ib);
        }
        return same(va.number(ia), vb.number(ib)) ? null : value(va, ia) + " vs " + value(vb, ib);
    }

    private static String value(MetricValues v, int i) {
        return v.categorical() ? v.code(i) : String.format(Locale.ROOT, "%s", v.number(i));
    }

    /** Addresses of the tiles with a share of {@code iso} or a fragment of one of its units, in tile order. */
    static List<String> countryTiles(Release r, String iso) {
        boolean[] mark = new boolean[r.tileCount()];
        CountryShares s = r.countryShares();
        for (int i = 0; i < s.tile().length; i++) {
            if (s.iso()[i].equals(iso) && s.share()[i] > 0) {
                mark[s.tile()[i]] = true;
            }
        }
        Map<String, String> unitIso = unitIso(r);
        Fragments f = r.fragments();
        for (int i = 0; i < f.tile().length; i++) {
            if (iso.equals(unitIso.get(f.unit()[i]))) {
                mark[f.tile()[i]] = true;
            }
        }
        List<String> out = new ArrayList<>();
        for (int t = 0; t < mark.length; t++) {
            if (mark[t]) {
                out.add(r.hex(t).key());
            }
        }
        return out;
    }

    private static Map<String, String> unitIso(Release r) {
        Map<String, String> m = new HashMap<>();
        r.units().forEach(u -> m.put(u.id(), u.iso()));
        return m;
    }

    /** Share of {@code iso} per tile address. */
    static Map<String, Double> shares(Release r, String iso) {
        Map<String, Double> m = new TreeMap<>();
        CountryShares s = r.countryShares();
        for (int i = 0; i < s.tile().length; i++) {
            if (s.iso()[i].equals(iso)) {
                m.merge(r.hex(s.tile()[i]).key(), s.share()[i], Double::sum);
            }
        }
        return m;
    }

    /** Shares of all other codes per tile address. */
    private static Map<String, Map<String, Double>> otherShares(Release r, String iso) {
        Map<String, Map<String, Double>> m = new HashMap<>();
        CountryShares s = r.countryShares();
        for (int i = 0; i < s.tile().length; i++) {
            if (!s.iso()[i].equals(iso)) {
                m.computeIfAbsent(r.hex(s.tile()[i]).key(), k -> new TreeMap<>()).put(s.iso()[i], s.share()[i]);
            }
        }
        return m;
    }

    /**
     * The evidence (b) needs, missing from a release: {@code gdp.total} (metric), {@code tiles/fragments.json} and its
     * {@code pop} and {@code gdp} columns, country shares and admin units that identify the fragment owners.
     */
    static List<String> missingEvidence(Release r) throws IOException {
        List<String> out = new ArrayList<>();
        if (r.values("gdp.total") == null) {
            out.add("metric gdp.total");
        }
        if (!r.manifest().files().containsKey("tiles/country-shares.json")) {
            out.add("tiles/country-shares.json");
        }
        boolean hasUnits = r.manifest().files().containsKey("admin/units.json");
        if (!hasUnits) {
            out.add("admin/units.json");
        }
        if (!r.manifest().files().containsKey(FRAGMENTS) || !Files.isRegularFile(r.dir().resolve(FRAGMENTS))) {
            out.add(FRAGMENTS);
            return out;
        }
        if (r.fragments().pop() == null) {
            out.add(FRAGMENTS + " column pop");
        }
        if (fragmentColumn(r, "gdp") == null) {
            out.add(FRAGMENTS + " column gdp");
        }
        if (hasUnits) {
            Map<String, String> owners = unitIso(r);
            Set<String> seen = new HashSet<>();
            Set<String> ambiguous = new HashSet<>();
            r.units().forEach(u -> {
                if (!seen.add(u.id())) {
                    ambiguous.add(u.id());
                }
            });
            for (String unit : r.fragments().unit()) {
                String iso = owners.get(unit);
                if (ambiguous.contains(unit) || iso == null || !iso.matches("[A-Z]{2}")) {
                    out.add("country ownership for fragment unit " + unit + " in admin/units.json");
                    break;
                }
            }
        }
        return out;
    }

    static final String FRAGMENTS = "tiles/fragments.json";

    /**
     * Population allocated from the units of {@code iso} per tile address: Σ {@code pop} of their fragments (empty
     * without the pop column, which {@link #missingEvidence} reports). A tile maps to null if a fragment has no value.
     */
    static Map<String, Double> populationOf(Release r, String iso) {
        return sums(r, iso, r.fragments().pop() == null ? new double[r.fragments().tile().length] : r.fragments().pop(),
                r.fragments().pop() == null);
    }

    /**
     * Σ of a numeric fragments column (e.g. {@code gdp}) of the units of {@code iso} per tile address; null when the
     * release has no such column. A fragment with null (no value) maps its tile to null.
     */
    static Map<String, Double> fragmentSums(Release r, String iso, String column) throws IOException {
        double[] v = fragmentColumn(r, column);
        return v == null ? null : sums(r, iso, v, false);
    }

    private static Map<String, Double> sums(Release r, String iso, double[] v, boolean empty) {
        Map<String, Double> m = new TreeMap<>();
        if (empty) {
            return m;
        }
        Map<String, String> unitIso = unitIso(r);
        Fragments f = r.fragments();
        for (int i = 0; i < f.tile().length; i++) {
            if (!iso.equals(unitIso.get(f.unit()[i]))) {
                continue;
            }
            String key = r.hex(f.tile()[i]).key();
            if (Double.isNaN(v[i])) {
                m.put(key, null);
            } else if (!m.containsKey(key) || m.get(key) != null) {
                m.merge(key, v[i], Double::sum);
            }
        }
        return m;
    }

    /**
     * A numeric column of {@code tiles/fragments.json} read from the file (NaN for null), aligned with
     * {@link Release#fragments()}; null if the file or column is absent. Throws if the column has the wrong length or a
     * value that is neither a non-negative number nor null.
     */
    public static double[] fragmentColumn(Release r, String column) throws IOException {
        Path p = r.dir().resolve(FRAGMENTS);
        if (!r.manifest().files().containsKey(FRAGMENTS) || !Files.isRegularFile(p)) {
            return null;
        }
        JsonNode c = Mappers.JSON.readTree(p.toFile()).get(column);
        if (c == null) {
            return null;
        }
        int n = r.fragments().tile().length;
        if (!c.isArray() || c.size() != n) {
            throw new IOException(FRAGMENTS + ": column " + column + " must be an array of " + n + " values");
        }
        double[] out = new double[n];
        for (int i = 0; i < n; i++) {
            JsonNode x = c.get(i);
            if (x.isNull()) {
                out[i] = Double.NaN;
            } else if (x.isNumber() && x.doubleValue() >= 0) {
                out[i] = x.doubleValue();
            } else {
                throw new IOException(FRAGMENTS + ": " + column + "[" + i + "] must be a non-negative number or null");
            }
        }
        return out;
    }

    /**
     * Rows of an edge file as text keyed by tile address ({@code q_r dir …}); only edges whose two tiles are in
     * {@code other} too. Null if the release does not list the file.
     */
    private static TreeSet<String> edges(Release r, String file, Release other) throws IOException {
        if (!r.manifest().files().containsKey(file)) {
            return null;
        }
        Path p = r.dir().resolve(file);
        if (!Files.isRegularFile(p)) {
            return null;
        }
        JsonNode n = Mappers.JSON.readTree(p.toFile());
        TreeSet<String> out = new TreeSet<>();
        List<String> cols = new ArrayList<>();
        n.properties().forEach(e -> {
            if (!e.getKey().equals("tile") && !e.getKey().equals("dir")) {
                cols.add(e.getKey());
            }
        });
        for (int i = 0; i < n.path("tile").size(); i++) {
            Hex h = r.hex(n.path("tile").get(i).asInt());
            String dir = n.path("dir").get(i).asString();
            Hex nb = h.neighbour(dev.atlas4x.core.grid.Direction.valueOf(dir));
            if (other.indexOf(h).isEmpty() || other.indexOf(nb).isEmpty()) {
                continue;
            }
            StringBuilder b = new StringBuilder(h.key()).append(' ').append(dir);
            for (String c : cols) {
                b.append(' ').append(c).append('=').append(n.path(c).get(i));
            }
            out.add(b.toString());
        }
        return out;
    }
}
