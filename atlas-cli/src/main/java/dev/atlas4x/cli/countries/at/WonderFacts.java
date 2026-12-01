package dev.atlas4x.cli.countries.at;

import dev.atlas4x.cli.reconcile.ReconcileContext;
import dev.atlas4x.cli.reconcile.TileIndex;
import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.release.Model.Label;
import dev.atlas4x.cli.release.WonderFeature;
import dev.atlas4x.cli.release.WonderFeature.Site;
import dev.atlas4x.cli.release.WonderFeature.Statistic;
import dev.atlas4x.cli.world.World;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

final class WonderFacts {

    private static final String BEV = "bev-boundaries";
    private static final String HERITAGE = "wikidata-heritage-at";
    static final String WIKIDATA = CuratedWikidata.SOURCE;
    private static final Label POLYGONS = new Label("Flächen des Quelldatensatzes", "Areas in the source dataset");
    private static final Map<String, Label> SERIAL_PROPERTIES = Map.of(
            "931ter", new Label("Stadt Graz – Historisches Zentrum und Schloss Eggenberg",
                    "City of Graz – Historic Centre and Schloss Eggenberg"),
            "1133quinquies", new Label("Alte Buchenwälder und Buchenurwälder Europas",
                    "Ancient and Primeval Beech Forests of Europe"),
            "1363", new Label("Prähistorische Pfahlbauten um die Alpen", "Prehistoric Pile Dwellings around the Alps"),
            "1608ter", new Label("Donaulimes – Westlicher Abschnitt", "Danube Limes – Western Segment"),
            "1613bis", new Label("Bedeutende Kurstädte Europas", "The Great Spa Towns of Europe"));

    private WonderFacts() {
    }

    static boolean enabled(World world) {
        return world.reconcile() != null && Boolean.TRUE.equals(world.reconcile().wonders());
    }

    static void run(ReconcileContext ctx, TileIndex tiles) throws Exception {
        List<WonderFeature> wonders = new ArrayList<>();
        wonders.add(demMaximum(ctx, tiles));
        wonders.add(reportedSummit(ctx, tiles));
        wonders.add(water(ctx, tiles, true));
        wonders.add(water(ctx, tiles, false));
        wonders.addAll(parks(ctx, tiles));
        wonders.addAll(unesco(ctx, tiles));
        wonders = mergeCurated(wonders, curated(ctx, tiles));
        wonders.sort(Comparator.comparing(WonderFeature::id));
        if (wonders.stream().map(WonderFeature::id).distinct().count() != wonders.size()) {
            throw new IllegalStateException("Duplicate wonder ids");
        }
        ctx.db().exec(ctx.sql("CREATE TABLE {s}.wonder_features (payload text NOT NULL)"));
        ctx.db().update(ctx.sql("INSERT INTO {s}.wonder_features VALUES (?)"),
                Mappers.toJson(wonders));
        ctx.check("wonders", wonders.stream().map(WonderFeature::id).toList());
    }

    /**
     * Adds the curated landmarks, except those whose Wikidata item already is the site of a statistical wonder (for
     * example Großglockner, which is the highest recorded summit): one place appears once, as the statistical wonder,
     * and takes over the curated reason when it has none. The highest DEM cell is excluded from the match because its
     * item is only the nearest named peak, not the place itself.
     */
    static List<WonderFeature> mergeCurated(List<WonderFeature> statistical, List<WonderFeature> curated) {
        var result = new ArrayList<>(statistical);
        for (WonderFeature entry : curated) {
            String qid = entry.sites().getFirst().qid();
            int match = -1;
            for (int i = 0; i < result.size(); i++) {
                WonderFeature w = result.get(i);
                if (!"curated".equals(w.kind()) && !"highest-dem-cell".equals(w.id())
                        && w.sites().size() == 1 && qid.equals(w.sites().getFirst().qid())) {
                    match = i;
                    break;
                }
            }
            if (match < 0) {
                result.add(entry);
            } else if (result.get(match).reason() == null) {
                WonderFeature w = result.get(match);
                result.set(match, new WonderFeature(w.id(), w.kind(), w.name(), w.statistic(), entry.reason(),
                        w.sources(), w.sites()));
            }
        }
        return result;
    }

    private static WonderFeature demMaximum(ReconcileContext ctx, TileIndex tiles) throws Exception {
        NativeSummit.Maximum peak = NativeSummit.find(ctx);
        Map<String, Object> point = point(ctx, peak.lon(), peak.lat());
        var nearest = ctx.db().query("""
                WITH p AS (SELECT ST_SetSRID(ST_MakePoint(?, ?), 3035) AS geom)
                SELECT coalesce(label_de, label_en) AS de, coalesce(label_en, label_de) AS en,
                       qid
                FROM stg_wikidata.wikidata_item, p
                WHERE category = 'mountains' AND coalesce(label_de, label_en) IS NOT NULL
                  AND ST_DWithin(wikidata_item.geom, p.geom, 500)
                ORDER BY ST_Distance(wikidata_item.geom, p.geom), qid COLLATE "C" LIMIT 1
                """, number(point, "x"), number(point, "y"));
        Label name = nearest.isEmpty()
                ? new Label("Höchster Punkt im Höhenmodell", "Highest point in the elevation model")
                : new Label("Nahe " + nearest.getFirst().get("de"), "Near " + nearest.getFirst().get("en"));
        String qid = nearest.isEmpty() ? null : (String) nearest.getFirst().get("qid");
        Statistic stat = new Statistic(new Label("Höchster Punkt im Höhenmodell", "Highest point in the elevation model"),
                BigDecimal.valueOf(peak.elevation()).setScale(2, RoundingMode.HALF_UP).stripTrailingZeros(), "m",
                new Label("Höchster gültiger Wert des Copernicus-Höhenmodells an einem Geländepunkt in Österreich. Höhen über EGM2008.",
                        "Highest valid value in the Copernicus elevation model at a point in Austria. Heights are relative to EGM2008."),
                new Label("Copernicus GLO-30 (ca. 30 m)", "Copernicus GLO-30 (about 30 m)"));
        return single(ctx, tiles, "highest-dem-cell", "peak", qid, name, stat, null,
                List.of("copernicus-dem-glo30", BEV, WIKIDATA), point);
    }

    private static WonderFeature reportedSummit(ReconcileContext ctx, TileIndex tiles) throws Exception {
        var summit = ctx.db().one(ctx.sql("""
                SELECT qid, coalesce(label_de, label_en) AS de, coalesce(label_en, label_de) AS en,
                       (properties->>'elevationM')::numeric AS elevation, ST_X(w.geom) AS x, ST_Y(w.geom) AS y
                FROM stg_wikidata.wikidata_item w
                WHERE category = 'mountains' AND coalesce(label_de, label_en) IS NOT NULL
                  AND EXISTS (SELECT 1 FROM {s}.country_area_sub a WHERE iso = 'AT' AND ST_Covers(a.geom, w.geom))
                ORDER BY elevation DESC NULLS LAST, qid COLLATE "C" LIMIT 1
                """));
        Label name = new Label((String) summit.get("de"), (String) summit.get("en"));
        Statistic stat = new Statistic(new Label("Höchste verzeichnete Gipfelhöhe Österreichs",
                "Highest recorded summit elevation in Austria"),
                ((BigDecimal) summit.get("elevation")).stripTrailingZeros(), "m",
                new Label("Höchste Gipfelhöhe laut Wikidata innerhalb der österreichischen Staatsgrenze laut BEV.",
                        "Highest summit elevation listed in Wikidata within Austria’s official BEV boundary."),
                new Label("Gipfelpunkt", "Summit point"));
        return single(ctx, tiles, "highest-peak", "peak", (String) summit.get("qid"), name, stat, null,
                List.of(WIKIDATA, BEV), summit);
    }

    private static WonderFeature water(ReconcileContext ctx, TileIndex tiles, boolean lake) throws Exception {
        String input = lake ? "water" : "glaciers";
        String filter = lake ? "p.water = 'lake' AND p.osm_key <> 'r1156846' AND " : "";
        Map<String, Object> winner = ctx.db().one(ctx.sql("""
                WITH clipped AS (
                  SELECT trim(p.name) AS name, p.osm_key, p.wikidata,
                         ST_Intersection(p.geom, a.geom) AS geom
                  FROM stg_osm.INPUT p JOIN {s}.country_area_sub a
                      ON a.iso = 'AT' AND ST_Intersects(p.geom, a.geom)
                  WHERE FILTER p.name ~ '[^[:space:]]'
                ), bodies AS (
                  SELECT name, min(wikidata COLLATE "C") AS qid,
                         ST_CollectionExtract(ST_Union(geom ORDER BY osm_key COLLATE "C", ST_AsBinary(geom)), 3) AS geom
                  FROM clipped GROUP BY name
                ), winner AS (
                  SELECT name, qid, geom FROM bodies WHERE ST_Area(geom) > 0
                  ORDER BY ST_Area(geom) DESC, name COLLATE "C" LIMIT 1
                )
                SELECT name, qid, encode(ST_AsEWKB(geom), 'hex') AS footprint, ST_Area(geom) / 1e6 AS km2,
                       ST_X(ST_PointOnSurface(geom)) AS x, ST_Y(ST_PointOnSurface(geom)) AS y FROM winner
                """.replace("INPUT", input).replace("FILTER", filter)));
        String name = (String) winner.get("name");
        String qid = (String) winner.get("qid");
        if (qid != null && !qid.matches("Q[1-9][0-9]*")) qid = null;
        String kind = lake ? "lake" : "glacier";
        Statistic statistic = new Statistic(
                lake ? new Label("Größte Seefläche in Österreich", "Largest lake area within Austria")
                        : new Label("Größte Gletscherfläche in Österreich", "Largest glacier area within Austria"),
                area(winner), "km²",
                lake ? new Label(
                        "Die Flächen gleichnamiger Seen in OpenStreetMap werden innerhalb Österreichs zusammengefasst. "
                                + "Neusiedler See nur mit österreichischem Anteil, Bodensee-Obersee ausgenommen.",
                        "Areas with the same lake name in OpenStreetMap are combined within Austria. "
                                + "Only the Austrian part of Lake Neusiedl is counted. Lake Constance’s Obersee is excluded.")
                        : new Label("Gleichnamige Gletscherflächen laut OpenStreetMap, zusammengefasst innerhalb Österreichs.",
                                "OpenStreetMap areas with the same glacier name, combined within Austria."),
                POLYGONS);
        return single(ctx, tiles, "largest-" + kind, kind, qid, Label.of(name),
                statistic, null, List.of("osm", BEV), winner);
    }

    private static List<WonderFeature> parks(ReconcileContext ctx, TileIndex tiles) throws Exception {
        var result = new ArrayList<WonderFeature>();
        for (var row : ctx.db().query("""
                SELECT name, encode(ST_AsEWKB(geom), 'hex') AS footprint, ST_Area(geom) / 1e6 AS km2,
                       ST_X(ST_PointOnSurface(geom)) AS x, ST_Y(ST_PointOnSurface(geom)) AS y
                FROM stg_at_national_parks.park ORDER BY name COLLATE "C"
                """)) {
            String name = (String) row.get("name");
            String id = "park-" + name.toLowerCase(java.util.Locale.ROOT).replace('ä', 'a')
                    .replaceAll("[^a-z0-9]+", "-");
            Label label = new Label("Nationalpark " + name, name + " National Park");
            Statistic size = new Statistic(new Label("Nationalparkfläche", "National park area"), area(row), "km²",
                    new Label("Gesamtfläche aller Zonen des Nationalparks. Überlappungen zählen einmal.",
                            "Combined area of all national park zones. Overlaps are counted once."), POLYGONS);
            result.add(single(ctx, tiles, id, "park", null, label, size, null,
                    List.of("at-national-parks", BEV), row));
        }
        return result;
    }

    private static List<WonderFeature> unesco(ReconcileContext ctx, TileIndex tiles) throws Exception {
        var groups = new TreeMap<String, List<Site>>();
        for (var row : ctx.db().query(ctx.sql("""
                SELECT id, qid, de, en, x, y FROM {s}.unesco_feature ORDER BY id COLLATE "C"
                """))) {
            String id = (String) row.get("id");
            Label name = new Label((String) row.get("de"), (String) row.get("en"));
            groups.computeIfAbsent(id.split("-")[0], ignored -> new ArrayList<>())
                    .add(site(ctx, tiles, id, (String) row.get("qid"), name, row));
        }
        return groups.entrySet().stream().map(entry -> {
            String property = entry.getKey();
            List<Site> sites = entry.getValue();
            Label name = SERIAL_PROPERTIES.getOrDefault(property, sites.getFirst().name());
            boolean serial = SERIAL_PROPERTIES.containsKey(property);
            Statistic count = new Statistic(
                    new Label("Erfasste Standorte in Österreich", "Mapped locations in Austria"),
                    BigDecimal.valueOf(sites.size()), "sites",
                    new Label("Gezählt werden die erfassten Standorte dieser Welterbestätte in Österreich.",
                            "Counts the mapped locations of this World Heritage property in Austria."),
                    serial ? new Label("Teil einer Welterbestätte", "Part of a World Heritage property")
                            : new Label("Welterbestätte", "World Heritage property"));
            return new WonderFeature("unesco-" + property, "unesco", name, count, null, List.of(HERITAGE, BEV), sites);
        }).toList();
    }

    private static List<WonderFeature> curated(ReconcileContext ctx, TileIndex tiles) throws Exception {
        var entries = CuratedWikidata.load(ctx.paths().root());
        var result = new ArrayList<WonderFeature>();
        for (var entry : entries) {
            result.add(single(ctx, tiles, "curated-" + entry.id(), "curated", entry.qid(), entry.name(),
                    null, entry.reason(), List.of(WIKIDATA, BEV), point(ctx, entry.lon(), entry.lat())));
        }
        ctx.recordLayerInputs(WonderFeature.FILE, entries.stream().map(CuratedWikidata.Curated::input).toList());
        return result;
    }

    private static BigDecimal area(Map<String, Object> row) {
        return BigDecimal.valueOf(number(row, "km2")).setScale(3, RoundingMode.HALF_UP).stripTrailingZeros();
    }

    private static Map<String, Object> point(ReconcileContext ctx, double lon, double lat) throws SQLException {
        return ctx.db().one("""
                SELECT ST_X(geom) AS x, ST_Y(geom) AS y
                FROM (SELECT ST_Transform(ST_SetSRID(ST_MakePoint(?, ?), 4326), 3035) AS geom) p
                """, lon, lat);
    }

    private static WonderFeature single(ReconcileContext ctx, TileIndex tiles, String id, String kind, String qid,
            Label name, Statistic statistic, Label reason, List<String> sources, Map<String, Object> coordinates)
            throws SQLException {
        return new WonderFeature(id, kind, name, statistic, reason, sources,
                List.of(site(ctx, tiles, id, qid, name, coordinates)));
    }

    private static Site site(ReconcileContext ctx, TileIndex tiles, String id, String qid, Label name,
            Map<String, Object> coordinates) throws SQLException {
        double x = number(coordinates, "x");
        double y = number(coordinates, "y");
        int tile = tiles.indexAt(x, y);
        if (tile < 0) throw new IllegalStateException("Wonder " + id + " outside the release grid");
        var municipalities = coordinates.get("footprint") instanceof String footprint
                ? ctx.db().query(ctx.sql("""
                        SELECT DISTINCT u.id COLLATE "C" AS id
                        FROM ST_Subdivide(ST_GeomFromEWKB(decode(?, 'hex')), 256) p(geom)
                        JOIN {s}.admin_unit u ON u.iso = 'AT' AND u.level = 'municipality'
                          AND ST_Intersects(p.geom, u.geom) AND ST_Relate(p.geom, u.geom, '2********')
                        ORDER BY 1
                        """), footprint)
                : ctx.db().query(ctx.sql("""
                        SELECT id FROM {s}.admin_unit WHERE iso = 'AT' AND level = 'municipality'
                        AND ST_Covers(geom, ST_SetSRID(ST_MakePoint(?, ?), 3035)) ORDER BY id COLLATE "C"
                        """), x, y);
        if (municipalities.isEmpty()) throw new IllegalStateException("Wonder " + id + " outside Austrian municipalities");
        return new Site(id, qid, name, tile, x, y, municipalities.stream().map(r -> (String) r.get("id")).toList());
    }

    private static double number(Map<String, Object> row, String key) {
        return ((Number) row.get(key)).doubleValue();
    }
}
