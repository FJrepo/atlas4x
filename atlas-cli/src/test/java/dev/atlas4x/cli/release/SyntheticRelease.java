package dev.atlas4x.cli.release;

import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.core.grid.Hex;
import dev.atlas4x.core.grid.HexGrid;
import dev.atlas4x.core.grid.Point;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.stream.Stream;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * Writes a small, fully synthetic release (20 tiles around Bregenz, every file type of docs/release-format.md) for
 * tests. Values are made up; only the place names are real. Tiles are addressed by their position {@code k} in the
 * base list (sorted by r, then q), so variants (for diffs) keep the same values per hex.
 *
 * <p>Layout relative to the centre hex C = hexAt(4300000, 2680000): all hexes within distance 2 of C (19), plus one
 * hex 3 steps east (20). Tiles with dq ≥ 2 are Swiss fog tiles; hex C + (−2, +2) has no majority country.
 */
public final class SyntheticRelease {

    public static final HexGrid GRID = HexGrid.eu3035();
    public static final Hex CENTER = GRID.hexAt(4300000, 2680000);
    public static final Hex NULL_COUNTRY = new Hex(CENTER.q() - 2, CENTER.r() + 2);
    public static final Hex EXTRA_EAST = new Hex(CENTER.q() + 3, CENTER.r());
    /** Added by {@link Variant#addWest()}. */
    public static final Hex EXTRA_WEST = new Hex(CENTER.q() - 3, CENTER.r());
    public static final List<String> TERRAIN = List.of("water", "glacier", "mountains", "hills", "valley", "plains",
            "grassland");
    public static final Map<String, String> TERRAIN_COLORS = Map.of("water", "#4a90d9", "glacier", "#e8f4f8",
            "mountains", "#8c6d4f", "hills", "#b5a27a", "valley", "#9fcf6b", "plains", "#d8e8a0", "grassland",
            "#7fbf4f");

    private static final ObjectMapper MAPPER = new ObjectMapper();

    /**
     * Variations for diff tests.
     *
     * @param releaseId   release id
     * @param dropFirst   leave out base tile k = 0
     * @param addWest     add {@link #EXTRA_WEST} (value of pop.total: 777)
     * @param popOverride pop.total values by hex
     */
    public record Variant(String releaseId, boolean dropFirst, boolean addWest, Map<Hex, Double> popOverride) {

        public static final Variant BASE = new Variant("synthetic-2026.0+rules-0.1.0", false, false, Map.of());
    }

    private SyntheticRelease() {
    }

    /** The 20 base hexes, sorted by r then q. */
    public static List<Hex> baseHexes() {
        List<Hex> out = new ArrayList<>();
        for (int dq = -2; dq <= 2; dq++) {
            for (int dr = -2; dr <= 2; dr++) {
                Hex h = new Hex(CENTER.q() + dq, CENTER.r() + dr);
                if (h.distance(CENTER) <= 2) {
                    out.add(h);
                }
            }
        }
        out.add(EXTRA_EAST);
        out.sort(Comparator.comparingInt(Hex::r).thenComparingInt(Hex::q));
        return out;
    }

    /** Base position of a hex (stable across variants); {@link #EXTRA_WEST} is 20. */
    public static int k(Hex h) {
        int k = baseHexes().indexOf(h);
        return k >= 0 ? k : 20;
    }

    /** pop.total of a base position, or null (k = 3 suppressed, k = 5 missing, null-country tile outside). */
    public static Double pop(Hex h) {
        int k = k(h);
        if (k == 3 || k == 5 || h.equals(NULL_COUNTRY)) {
            return null;
        }
        return h.equals(EXTRA_WEST) ? 777.0 : (double) (k * k * 60);
    }

    public static String terrain(Hex h) {
        if (h.equals(CENTER)) {
            return "valley";
        }
        if (h.equals(NULL_COUNTRY)) {
            return "water";
        }
        return TERRAIN.get(k(h) % TERRAIN.size());
    }

    public static Path write(Path dir) throws IOException {
        return write(dir, Variant.BASE);
    }

    public static Path write(Path dir, Variant v) throws IOException {
        List<Hex> hexes = new ArrayList<>(baseHexes());
        if (v.dropFirst()) {
            hexes.removeFirst();
        }
        if (v.addWest()) {
            hexes.add(EXTRA_WEST);
            hexes.sort(Comparator.comparingInt(Hex::r).thenComparingInt(Hex::q));
        }
        int n = hexes.size();
        Files.createDirectories(dir.resolve("tiles"));
        Files.createDirectories(dir.resolve("admin"));
        Files.createDirectories(dir.resolve("lines"));

        // tiles/index.json
        List<Integer> qs = new ArrayList<>();
        List<Integer> rs = new ArrayList<>();
        List<String> country = new ArrayList<>();
        List<String> role = new ArrayList<>();
        for (Hex h : hexes) {
            qs.add(h.q());
            rs.add(h.r());
            int dq = h.q() - CENTER.q();
            if (h.equals(NULL_COUNTRY)) {
                country.add(null);
                role.add(null);
            } else if (dq >= 2) {
                country.add("CH");
                role.add("fog");
            } else {
                country.add("AT");
                role.add("full");
            }
        }
        write(dir, "tiles/index.json", map("count", n, "q", qs, "r", rs, "country", country, "role", role));

        // tiles/country-shares.json
        List<Integer> csTile = new ArrayList<>();
        List<String> csIso = new ArrayList<>();
        List<Double> csShare = new ArrayList<>();
        for (int i = 0; i < n; i++) {
            Hex h = hexes.get(i);
            int dq = h.q() - CENTER.q();
            if (h.equals(NULL_COUNTRY)) {
                csTile.add(i);
                csIso.add("undetermined");
                csShare.add(0.3);
            } else if (dq == 1) {
                csTile.add(i);
                csIso.add("AT");
                csShare.add(0.6);
                csTile.add(i);
                csIso.add("CH");
                csShare.add(0.4);
            } else {
                csTile.add(i);
                csIso.add(country.get(i));
                csShare.add(1.0);
            }
        }
        write(dir, "tiles/country-shares.json", map("tile", csTile, "iso", csIso, "share", csShare));

        // metrics.json + per-metric files
        List<Object> cats = new ArrayList<>();
        for (String c : TERRAIN) {
            cats.add(map("code", c, "label", label(c.substring(0, 1).toUpperCase() + c.substring(1) + " (de)",
                    c.substring(0, 1).toUpperCase() + c.substring(1)), "color", TERRAIN_COLORS.get(c)));
        }
        List<Object> metrics = List.of(
                metric("terrain.class", label("Gelände", "Terrain"), null, "categorical", "rule",
                        List.of("copernicus-dem", "corine-lc"), map("type", "categorical", "categories", cats)),
                metric("elev.mean", label("Mittlere Höhe", "Mean elevation"), "m", "intensive", "measured",
                        List.of("copernicus-dem"), map("type", "linear", "breaks", List.of(0, 500, 1000, 1500, 2000, 2500))),
                metric("pop.total", label("Bevölkerung", "Population"), "persons", "extensive", "modelled",
                        List.of("statat-population-2026", "ghsl-pop"),
                        map("type", "quantile", "breaks", List.of(0, 50, 200, 1000, 5000, 20000))),
                metric("pop.change", label("Bevölkerungsveränderung", "Population change"), "%", "intensive",
                        "modelled", List.of("statat-population-2026"),
                        map("type", "linear", "breaks", List.of(-50, -10, 0, 10, 50))),
                metric("built.share", label("Verbauter Anteil", "Built-up share"), "share", "intensive", "measured",
                        List.of("ghsl-built"), map("type", "linear", "breaks", List.of(0, 0.1, 0.25, 0.5, 0.75))));
        write(dir, "metrics.json", metrics);

        List<Object> terrain = new ArrayList<>();
        List<Object> elev = new ArrayList<>();
        List<Object> pop = new ArrayList<>();
        List<Object> change = new ArrayList<>();
        List<Object> built = new ArrayList<>();
        Map<String, String> popStatus = new TreeMap<>(Comparator.comparingInt(Integer::parseInt));
        for (int i = 0; i < n; i++) {
            Hex h = hexes.get(i);
            int k = k(h);
            terrain.add(terrain(h));
            elev.add(400.0 + 100 * k);
            Double p = v.popOverride().containsKey(h) ? v.popOverride().get(h) : pop(h);
            pop.add(p);
            if (p == null) {
                popStatus.put(String.valueOf(i), h.equals(NULL_COUNTRY) ? "outside" : k == 3 ? "suppressed" : "missing");
            }
            change.add(-50.0 + 5 * k);
            built.add(k / 20.0);
        }
        write(dir, "tiles/terrain.class.json", map("metric", "terrain.class", "values", terrain));
        write(dir, "tiles/elev.mean.json", map("metric", "elev.mean", "values", elev));
        write(dir, "tiles/pop.total.json", map("metric", "pop.total", "values", pop, "status", popStatus));
        write(dir, "tiles/pop.change.json", map("metric", "pop.change", "values", change));
        write(dir, "tiles/built.share.json", map("metric", "built.share", "values", built));

        write(dir, "lenses.json", List.of(
                lens("terrain", label("Gelände", "Terrain"), "terrain.class", "categorical"),
                lens("elevation", label("Höhe", "Elevation"), "elev.mean", "sequential"),
                lens("population", label("Bevölkerung", "Population"), "pop.total", "sequential"),
                lens("pop-change", label("Bevölkerungsveränderung", "Population change"), "pop.change", "diverging"),
                lens("built", label("Verbaut", "Built-up"), "built.share", "sequential")));

        // admin/units.json and tiles/fragments.json
        Hex hoerbranz = new Hex(CENTER.q(), CENTER.r() + 1);
        Hex dornbirn = new Hex(CENTER.q(), CENTER.r() - 1);
        Hex altach = new Hex(CENTER.q() - 1, CENTER.r());
        Hex altenstadt = new Hex(CENTER.q() + 1, CENTER.r() - 1);
        Hex stGallen = new Hex(CENTER.q() + 2, CENTER.r() - 1);
        List<Object> units = new ArrayList<>();
        units.add(unit("AT", "AT", "country", "AT", "Österreich", List.of(), CENTER, hexes));
        units.add(unit("AT:bez:2026:802", "AT", "district", "802", "Bregenz", List.of("AT"), CENTER, hexes));
        units.add(unit("AT:gem:2026:80207", "AT", "municipality", "80207", "Bregenz", List.of("AT:bez:2026:802"),
                CENTER, hexes));
        units.add(unit("AT:gem:2026:80215", "AT", "municipality", "80215", "Hörbranz", List.of("AT:bez:2026:802"),
                hoerbranz, hexes));
        units.add(unit("AT:gem:2026:80301", "AT", "municipality", "80301", "Dornbirn", List.of("AT"), dornbirn, hexes));
        units.add(unit("AT:gem:2026:80401", "AT", "municipality", "80401", "Altach", List.of("AT"), altach, hexes));
        units.add(unit("AT:gem:2026:80499", "AT", "municipality", "80499", "Altenstadt", List.of("AT"), altenstadt,
                hexes));
        units.add(unit("CH:gem:2026:3203", "CH", "municipality", "3203", "St. Gallen", List.of(), stGallen, hexes));
        write(dir, "admin/units.json", units);

        List<Integer> fTile = new ArrayList<>();
        List<String> fUnit = new ArrayList<>();
        List<Double> fArea = new ArrayList<>();
        List<Double> fPop = new ArrayList<>();
        for (int i = 0; i < n; i++) {
            Hex h = hexes.get(i);
            if (h.equals(CENTER)) {
                fTile.addAll(List.of(i, i));
                fUnit.addAll(List.of("AT:gem:2026:80207", "AT:gem:2026:80215"));
                fArea.addAll(List.of(0.7, 0.3));
                fPop.addAll(List.of(0.9, 0.1));
            } else if (h.q() - CENTER.q() < 2 && !h.equals(NULL_COUNTRY)) {
                fTile.add(i);
                fUnit.add(h.r() > CENTER.r() ? "AT:gem:2026:80215" : h.q() < CENTER.q() ? "AT:gem:2026:80401"
                        : "AT:gem:2026:80301");
                fArea.add(1.0);
                fPop.add(1.0);
            }
        }
        write(dir, "tiles/fragments.json", map("tile", fTile, "unit", fUnit, "areaShare", fArea, "popWeight", fPop));

        // credits.json
        write(dir, "credits.json", List.of(
                credit("copernicus-dem", "Copernicus DEM", "Copernicus licence", "© DLR e.V. 2021, Copernicus"),
                credit("corine-lc", "CORINE Land Cover", "Copernicus licence", "© European Union, Copernicus"),
                credit("statat-population-2026", "Statistik Austria population", "CC BY 4.0",
                        "© Statistik Austria, CC BY 4.0"),
                credit("ghsl-pop", "GHSL population grid", "CC BY 4.0", "© European Union, GHSL"),
                credit("ghsl-built", "GHSL built-up surface", "CC BY 4.0", "© European Union, GHSL")));

        // lines/*.json (coordinates in metres around the centre)
        Point c = GRID.center(CENTER);
        double w = 5000;
        write(dir, "lines/rivers.json", map("layer", "rivers", "features", List.of(
                line("Rhein", 1, c.x() + 0.7 * w, c.y() - 3 * w, c.x() + 0.4 * w, c.y(), c.x() + 0.9 * w, c.y() + 3 * w),
                line("Dornbirner Ach", 2, c.x() - 1.5 * w, c.y() - 2 * w, c.x() + 0.5 * w, c.y() + 0.2 * w))));
        write(dir, "lines/borders-country.json", map("layer", "borders-country", "features", List.of(
                line(null, 1, c.x() + 1.6 * w, c.y() - 4 * w, c.x() + 1.6 * w, c.y() + 4 * w))));
        write(dir, "lines/borders-municipality.json", map("layer", "borders-municipality", "features", List.of(
                line(null, 1, c.x() - 3 * w, c.y() + 0.5 * w, c.x() + 1.6 * w, c.y() + 0.5 * w))));
        write(dir, "lines/roads-major.json", map("layer", "roads-major", "features", List.of(
                line("A14", 1, c.x() - 0.2 * w, c.y() - 4 * w, c.x() - 0.1 * w, c.y() + 4 * w))));
        write(dir, "lines/rail.json", map("layer", "rail", "features", List.of(
                line(null, 1, c.x() - 0.6 * w, c.y() - 4 * w, c.x() - 0.3 * w, c.y() + 4 * w))));

        // manifest.json with hashes of every other file
        Map<String, String> files = new TreeMap<>();
        try (Stream<Path> s = Files.walk(dir)) {
            for (Path p : s.filter(Files::isRegularFile).sorted().toList()) {
                String rel = dir.relativize(p).toString().replace('\\', '/');
                if (!rel.equals("manifest.json")) {
                    files.put(rel, "sha256:" + Files2.sha256(p));
                }
            }
        }
        List<Hex> all = new ArrayList<>(hexes);
        double minX = Double.MAX_VALUE;
        double minY = Double.MAX_VALUE;
        double maxX = -Double.MAX_VALUE;
        double maxY = -Double.MAX_VALUE;
        for (Hex h : all) {
            Point p = GRID.center(h);
            minX = Math.min(minX, p.x());
            minY = Math.min(minY, p.y());
            maxX = Math.max(maxX, p.x());
            maxY = Math.max(maxY, p.y());
        }
        write(dir, "manifest.json", map(
                "formatVersion", 1,
                "releaseId", v.releaseId(),
                "title", label("Synthetische Testregion Bregenz", "Synthetic test region Bregenz"),
                "grid", map("id", "eu3035-hex5k-v1", "crs", "EPSG:3035", "orientation", "pointy", "widthMeters", 5000,
                        "originX", 0, "originY", 0),
                "facts", "synthetic-2026.0",
                "ruleset", "rules-0.1.0",
                "audience", "local",
                "bbox", List.of(Math.floor(minX), Math.floor(minY), Math.ceil(maxX), Math.ceil(maxY)),
                "countries", List.of(map("iso", "AT", "role", "full"), map("iso", "CH", "role", "fog")),
                "defaultLens", "terrain",
                "files", files,
                "inputs", List.of(),
                "toolchain", map("java", "25")));
        return dir;
    }

    // ---------------------------------------------------------------- JSON helpers for tests

    public static JsonNode readJson(Path file) {
        return MAPPER.readTree(file);
    }

    public static void writeJson(Path file, Object value) throws IOException {
        Files.write(file, MAPPER.writeValueAsBytes(value));
    }

    public static ObjectNode readObject(Path file) {
        return (ObjectNode) readJson(file);
    }

    private static void write(Path dir, String rel, Object value) throws IOException {
        writeJson(dir.resolve(rel), value);
    }

    static Map<String, Object> map(Object... kv) {
        Map<String, Object> m = new LinkedHashMap<>();
        for (int i = 0; i < kv.length; i += 2) {
            m.put((String) kv[i], kv[i + 1]);
        }
        return m;
    }

    private static Map<String, Object> label(String de, String en) {
        return map("de", de, "en", en);
    }

    private static Map<String, Object> metric(String id, Object label, String unit, String kind, String method,
            List<String> sources, Object scale) {
        return map("id", id, "label", label, "unit", unit, "kind", kind, "comparability", "EU", "method", method,
                "methodText", label("Synthetische Werte für Tests", "Synthetic values for tests"),
                "referencePeriod", "2026-01-01", "sources", sources, "scale", scale);
    }

    private static Map<String, Object> lens(String id, Object label, String metric, String palette) {
        return map("id", id, "label", label, "metric", metric, "palette", palette, "perCapitaOf", null);
    }

    private static Map<String, Object> unit(String id, String iso, String level, String code, String name,
            List<String> parents, Hex at, List<Hex> hexes) {
        Point c = GRID.center(at);
        int tile = hexes.indexOf(at);
        return map("id", id, "iso", iso, "level", level, "code", code, "name", name, "parents", parents,
                "centroid", List.of(c.x() + 300, c.y() - 200), "tile", tile >= 0 ? tile : null);
    }

    private static Map<String, Object> credit(String source, String name, String licence, String attribution) {
        return map("source", source, "name", name, "licence", licence, "attribution", attribution,
                "url", "https://example.org/" + source);
    }

    private static Map<String, Object> line(String name, int cls, double... xy) {
        List<List<Double>> coords = new ArrayList<>();
        for (int i = 0; i < xy.length; i += 2) {
            coords.add(List.of(xy[i], xy[i + 1]));
        }
        Map<String, Object> m = map("class", cls, "coords", coords);
        if (name != null) {
            m.put("name", name);
        }
        return m;
    }

    /** Writes the base release and a variant to the given directories (for manual checks): {@code <dirA> <dirB>}. */
    public static void main(String[] args) throws IOException {
        Path a = write(Path.of(args[0]));
        System.out.println("wrote " + a);
        if (args.length > 1) {
            Hex inc = baseHexes().get(12);
            Hex dec = baseHexes().get(10);
            Path b = write(Path.of(args[1]), new Variant("synthetic-2026.1+rules-0.1.0", true, true,
                    Map.of(inc, pop(inc) + 500, dec, pop(dec) - 120)));
            System.out.println("wrote " + b);
        }
    }
}
