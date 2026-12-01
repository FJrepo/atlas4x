package dev.atlas4x.cli.publish;

import dev.atlas4x.cli.rules.Deriver;
import dev.atlas4x.cli.rules.Ruleset;
import dev.atlas4x.cli.rules.Ruleset.Category;
import dev.atlas4x.cli.stage.Db;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * The ruleset part of a world-view release, read from the {@code derived_*} tables written by {@code atlas derive}:
 * the categorical metrics {@code terrain.class} and {@code terrain.passable} (files, catalogue entries, lenses) and
 * {@code edges/corridors.json}. Refuses a derivation made with another version of the ruleset file.
 */
final class DerivedData {

    static final String DEFAULT_LENS = "terrain";
    /** Sources of the derived metrics: DEM (slopes, elevation), OSM (water, glacier), GHSL (built-up lake shores). */
    static final List<String> SOURCES = List.of("copernicus-dem-glo30", "osm", "ghsl");

    record MetricFile(String id, Map<String, Object> json) {
    }

    private final Ruleset ruleset;
    private final List<MetricFile> metricFiles;
    private final Map<String, Object> corridors;
    private final List<Map<String, Object>> lakes;

    private DerivedData(Ruleset ruleset, List<MetricFile> metricFiles, Map<String, Object> corridors,
            List<Map<String, Object>> lakes) {
        this.ruleset = ruleset;
        this.metricFiles = metricFiles;
        this.corridors = corridors;
        this.lakes = lakes;
    }

    static DerivedData read(Db db, String schema, Ruleset ruleset) throws Exception {
        String sha = Deriver.derivedSha256(db, schema, ruleset.id());
        if (sha == null) {
            throw new IllegalStateException("ruleset " + ruleset.id() + " was not derived in " + schema
                    + ": run atlas derive --ruleset … first");
        }
        if (!sha.equals(ruleset.sha256())) {
            throw new IllegalStateException(ruleset.file() + " changed since atlas derive (sha256 " + sha + " → "
                    + ruleset.sha256() + "): run atlas derive again");
        }
        int n = (int) db.count("SELECT count(*) FROM " + schema + ".tile");
        List<MetricFile> files = new ArrayList<>();
        for (String metric : List.of(Deriver.TERRAIN, Deriver.PASSABLE)) {
            List<Map<String, Object>> rows = db.query("SELECT tile_idx, code FROM " + schema
                    + ".derived_tile_metric WHERE ruleset_id = ? AND metric_id = ? ORDER BY tile_idx", ruleset.id(),
                    metric);
            if (rows.size() != n) {
                throw new IllegalStateException(schema + ".derived_tile_metric has " + rows.size() + " rows for "
                        + metric + ", expected " + n + ": run atlas derive again");
            }
            List<String> values = new ArrayList<>();
            Map<String, Object> status = new LinkedHashMap<>();
            for (Map<String, Object> r : rows) {
                values.add((String) r.get("code"));
                if (r.get("code") == null) {
                    status.put(String.valueOf(r.get("tile_idx")), "missing");
                }
            }
            Map<String, Object> json = new LinkedHashMap<>();
            json.put("metric", metric);
            json.put("values", values);
            if (!status.isEmpty()) {
                json.put("status", status);
            }
            files.add(new MetricFile(metric, json));
        }
        List<Integer> tile = new ArrayList<>();
        List<String> dir = new ArrayList<>();
        List<String> kind = new ArrayList<>();
        List<Integer> cost = new ArrayList<>();
        for (Map<String, Object> r : db.query("SELECT tile_idx, dir, kind, cost FROM " + schema
                + ".derived_corridor WHERE ruleset_id = ? ORDER BY tile_idx, array_position(ARRAY['E', 'NE', 'NW'], dir)",
                ruleset.id())) {
            tile.add(((Number) r.get("tile_idx")).intValue());
            dir.add((String) r.get("dir"));
            kind.add((String) r.get("kind"));
            cost.add(((Number) r.get("cost")).intValue());
        }
        Map<String, Object> corridors = new LinkedHashMap<>();
        corridors.put("tile", tile);
        corridors.put("dir", dir);
        corridors.put("kind", kind);
        corridors.put("cost", cost);
        List<Map<String, Object>> lakes = new ArrayList<>();
        if (ruleset.lakeMinAreaKm2() != null) {
            for (Map<String, Object> r : db.query("SELECT tile_idx, name, area_km2 FROM " + schema
                    + ".derived_lake WHERE ruleset_id = ? ORDER BY tile_idx, name COLLATE \"C\"", ruleset.id())) {
                Map<String, Object> lake = new LinkedHashMap<>();
                lake.put("tile", r.get("tile_idx"));
                lake.put("name", r.get("name"));
                lake.put("areaKm2", r.get("area_km2"));
                lakes.add(lake);
            }
        }
        return new DerivedData(ruleset, List.copyOf(files), corridors, List.copyOf(lakes));
    }

    List<MetricFile> metricFiles() {
        return metricFiles;
    }

    Map<String, Object> corridors() {
        return corridors;
    }

    List<Map<String, Object>> lakes() {
        return lakes;
    }

    /** {@code metrics.json} entries of the derived metrics. */
    List<Map<String, Object>> catalogue() {
        String rs = ruleset.id();
        return List.of(
                metric(Deriver.TERRAIN, "Gelände", "Terrain",
                        "Regelwerk " + rs + ": Geländeklasse nach Flächenanteilen des Kartenfelds. Reihenfolge: Wasser "
                                + "(Wasseranteil, bebaute Seeufer bleiben Land), Gletscher (Eisanteil), Tal "
                                + "(Talboden-Anteil, Talbodenhöhe p10, Relief p90 − p10), Gebirge (Steilanteil > 30° "
                                + "oder Medianhöhe), Hügelland (mittlere Neigung), Ebene (Flachanteil < 5° und "
                                + "Medianhöhe), sonst Grasland. Schwellen in der ruleset.yaml des Regelwerks, siehe "
                                + "docs/ruleset.md",
                        "Ruleset " + rs + ": terrain class from area shares of the tile. Order: water (water share; "
                                + "built-up lake shores stay land), glacier (ice share), valley (valley-floor share, "
                                + "floor elevation p10, relief p90 − p10), mountains (share of slopes > 30° or median "
                                + "elevation), hills (mean slope), plains (flat share < 5° and median elevation), "
                                + "else grassland. Thresholds in the ruleset.yaml of the ruleset, see docs/ruleset.md",
                        ruleset.terrainCategories()),
                metric(Deriver.PASSABLE, "Passierbarkeit", "Passability",
                        "Regelwerk " + rs + ": passierbar, außer Wasser, Gletscher und Gebirge (auch Kartenfelder "
                                + "außerhalb bekannter Länder). Kanten über unpassierbare Kartenfelder sind über Straßen- "
                                + "und Bahnkorridore (edges/corridors.json, Tunnel eingeschlossen) passierbar",
                        "Ruleset " + rs + ": passable unless water, glacier or mountains (tiles outside known "
                                + "countries included). Edges across impassable tiles are passable along road and rail "
                                + "corridors (edges/corridors.json, tunnels included)",
                        ruleset.passableCategories()));
    }

    private static Map<String, Object> metric(String id, String de, String en, String methodDe, String methodEn,
            List<Category> categories) {
        Map<String, Object> o = new LinkedHashMap<>();
        o.put("id", id);
        o.put("label", Publisher.label(de, en));
        o.put("unit", "class");
        o.put("kind", "categorical");
        o.put("comparability", "EU");
        o.put("method", "rule");
        o.put("methodText", Publisher.label(methodDe, methodEn));
        o.put("referencePeriod", "DEM 2011–2015, OSM snapshot, GHSL 2020");
        o.put("sources", SOURCES);
        Map<String, Object> scale = new LinkedHashMap<>();
        scale.put("type", "categorical");
        List<Map<String, Object>> cats = new ArrayList<>();
        for (Category c : categories) {
            Map<String, Object> co = new LinkedHashMap<>();
            co.put("code", c.code());
            co.put("label", Publisher.label(c.label().get("de"), c.label().get("en")));
            co.put("color", c.color());
            cats.add(co);
        }
        scale.put("categories", cats);
        o.put("scale", scale);
        return o;
    }

    /** Lenses of the derived metrics, shown before the fact lenses. */
    List<Map<String, Object>> lenses() {
        return List.of(lens(DEFAULT_LENS, "Gelände", "Terrain", Deriver.TERRAIN),
                lens("passable", "Passierbarkeit", "Passability", Deriver.PASSABLE));
    }

    private static Map<String, Object> lens(String id, String de, String en, String metric) {
        Map<String, Object> o = new LinkedHashMap<>();
        o.put("id", id);
        o.put("label", Publisher.label(de, en));
        o.put("metric", metric);
        o.put("palette", "categorical");
        o.put("perCapitaOf", null);
        return o;
    }
}
