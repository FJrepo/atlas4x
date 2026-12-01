package dev.atlas4x.cli.stage.sources;

import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.stage.SourceReport;
import dev.atlas4x.cli.stage.SourceStager;
import dev.atlas4x.cli.stage.StageContext;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import tools.jackson.databind.JsonNode;

/**
 * Frozen WDQS results (heritage.json, visitors.json, mountains.json) → {@code wikidata_item(qid, category, …)}:
 * one row per item and category with labels de/en, a point in EPSG:3035 (from the WGS84 P625 literal, lon/lat)
 * and the category's properties as jsonb (heritage: instanceOf; visitors: statements with point in time and rank;
 * mountains: elevation in metres, maximum of the statements). Items with several coordinates keep the first in
 * sorted order and report the count. Only points inside bbox + halo are kept.
 */
public final class WikidataStager implements SourceStager {

    static final Pattern POINT = Pattern.compile("Point\\(\\s*(-?[0-9.]+)\\s+(-?[0-9.]+)\\s*\\)");

    @Override
    public String source() {
        return "wikidata";
    }

    /** Aggregated item of one category. */
    static final class Item {
        final String qid;
        final String category;
        String labelDe;
        String labelEn;
        final java.util.SortedSet<String> coords = new java.util.TreeSet<>();
        final Map<String, Object> props = new TreeMap<>();

        Item(String qid, String category) {
            this.qid = qid;
            this.category = category;
        }
    }

    @Override
    public void stage(StageContext ctx, SourceReport report) throws Exception {
        String s = report.schema();
        Map<String, Item> items = new TreeMap<>();
        for (Path file : ctx.rawFiles(source(), "sparql")) {
            String category = file.getFileName().toString().replaceFirst("\\.json$", "");
            // World-prefixed names keep different boxes from sharing a raw cache entry.
            String prefix = ctx.world().id() + "-";
            if (category.startsWith(prefix)) {
                category = category.substring(prefix.length());
            }
            JsonNode root = Mappers.JSON.readTree(Files.readString(file));
            if (!root.path("results").path("bindings").isArray()) {
                throw new IllegalStateException("Missing SPARQL result bindings in " + file);
            }
            for (JsonNode b : root.path("results").path("bindings")) {
                parse(items, category, b);
            }
        }
        ctx.db().exec("CREATE TABLE " + s + ".wikidata_item (qid text NOT NULL, category text NOT NULL, label_de text, "
                + "label_en text, coordinate_count int NOT NULL, properties jsonb NOT NULL, "
                + "geom geometry(Point, 3035) NOT NULL, PRIMARY KEY (qid, category))");
        for (Item it : items.values()) {
            Matcher m = POINT.matcher(it.coords.first());
            if (!m.matches()) {
                report.warn(it.qid + ": unparseable coordinate " + it.coords.first());
                continue;
            }
            ctx.db().update("INSERT INTO " + s + ".wikidata_item VALUES (?, ?, ?, ?, ?, ?::jsonb, "
                    + "ST_Transform(ST_SetSRID(ST_MakePoint(?, ?), 4326), 3035))", it.qid, it.category, it.labelDe,
                    it.labelEn, it.coords.size(), Mappers.JSON.writeValueAsString(it.props),
                    Double.parseDouble(m.group(1)), Double.parseDouble(m.group(2)));
        }
        ctx.db().exec("""
                DELETE FROM %1$s.wikidata_item WHERE NOT ST_Intersects(geom, %2$s);
                ALTER TABLE %1$s.wikidata_item ADD COLUMN in_core boolean;
                UPDATE %1$s.wikidata_item SET in_core = ST_Intersects(geom, %3$s);
                CREATE INDEX ON %1$s.wikidata_item USING gist (geom);
                """.formatted(s, ctx.stagingEnvelopeSql(), ctx.coreEnvelopeSql()));
        report.check("itemsByCategory", ctx.db().query("SELECT category, count(*) AS items, count(*) FILTER (WHERE in_core) "
                + "AS in_core FROM " + s + ".wikidata_item GROUP BY 1 ORDER BY 1"));
        report.check("heritageAndVisitorItems", ctx.db().query("SELECT qid, category, coalesce(label_de, label_en) AS label, "
                + "in_core FROM " + s + ".wikidata_item WHERE category <> 'mountains' ORDER BY category, qid"));
        report.check("itemsWithSeveralCoordinates", ctx.db().count("SELECT count(*) FROM " + s
                + ".wikidata_item WHERE coordinate_count > 1"));
        report.check("haloEnvelopeCoversStagingBbox", ctx.db().scalar("SELECT ST_Covers(ST_MakeEnvelope("
                + ctx.world().bbox().wgs84WithHalo().get(0) + ", " + ctx.world().bbox().wgs84WithHalo().get(1) + ", "
                + ctx.world().bbox().wgs84WithHalo().get(2) + ", " + ctx.world().bbox().wgs84WithHalo().get(3)
                + ", 4326), ST_Transform(ST_Segmentize(" + ctx.stagingEnvelopeSql() + ", 500), 4326))"));
    }

    @SuppressWarnings("unchecked")
    static void parse(Map<String, Item> items, String category, JsonNode b) {
        String uri = b.path("item").path("value").asString();
        String qid = uri.substring(uri.lastIndexOf('/') + 1);
        Item it = items.computeIfAbsent(qid + "|" + category, k -> new Item(qid, category));
        if (b.has("labelDe")) {
            it.labelDe = b.path("labelDe").path("value").asString();
        }
        if (b.has("labelEn")) {
            it.labelEn = b.path("labelEn").path("value").asString();
        }
        it.coords.add(b.path("coord").path("value").asString());
        switch (category) {
            case "heritage" -> {
                if (b.has("instanceOf")) {
                    String v = b.path("instanceOf").path("value").asString();
                    ((java.util.Set<String>) it.props.computeIfAbsent("instanceOf", k -> new java.util.TreeSet<>()))
                            .add(v.substring(v.lastIndexOf('/') + 1));
                }
                it.props.put("heritageDesignation", "Q9259");
            }
            case "visitors" -> {
                Map<String, Object> st = new LinkedHashMap<>();
                st.put("visitorsPerYear", Double.parseDouble(b.path("visitors").path("value").asString()));
                st.put("pointInTime", b.has("pointInTime") ? b.path("pointInTime").path("value").asString() : null);
                String rank = b.path("rank").path("value").asString("");
                st.put("rank", rank.substring(rank.lastIndexOf('#') + 1));
                List<Map<String, Object>> list = (List<Map<String, Object>>) it.props.computeIfAbsent("visitors",
                        k -> new ArrayList<>());
                if (!list.contains(st)) {
                    list.add(st);
                }
            }
            case "mountains" -> {
                double e = Double.parseDouble(b.path("elevation").path("value").asString());
                Object prev = it.props.get("elevationM");
                if (prev == null || e > (Double) prev) {
                    it.props.put("elevationM", e);
                }
            }
            default -> throw new IllegalArgumentException("Unknown Wikidata result file " + category);
        }
    }
}
