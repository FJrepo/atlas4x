package dev.atlas4x.cli.stage.sources;

import dev.atlas4x.cli.country.CountryModules;
import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.stage.SourceReport;
import dev.atlas4x.cli.stage.SourceStager;
import dev.atlas4x.cli.stage.StageContext;
import dev.atlas4x.cli.world.World;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import tools.jackson.databind.JsonNode;

/**
 * Eurostat nama_10r_3gdp (JSON-stat 2.0 from the Statistics API) → {@code gdp_nuts3(geo, year, value, unit, flag)}.
 * Absent cells stay absent (no row); status flags are kept.
 */
public final class GdpStager implements SourceStager {

    public static final String SOURCE = "eurostat-gdp-nuts3";

    /** One decoded JSON-stat observation. */
    public record Observation(String geo, String geoLabel, String time, String unit, String freq, Double value,
            String flag) {
    }

    @Override
    public String source() {
        return SOURCE;
    }

    @Override
    public List<String> upstreamSources(World world) {
        return CountryModules.full(world).stream().flatMap(c -> c.gdpStageSources().stream()).distinct().toList();
    }

    @Override
    public void stage(StageContext ctx, SourceReport report) throws Exception {
        String s = report.schema();
        ctx.db().exec("CREATE TABLE " + s + ".gdp_nuts3 (geo text NOT NULL, geo_label text, year int NOT NULL, "
                + "value numeric, unit text NOT NULL, flag text, dataset text NOT NULL, dataset_updated text, "
                + "PRIMARY KEY (geo, year, unit))");
        for (Path file : ctx.rawFiles(source(), "statistics-api")) {
            JsonNode root = Mappers.JSON.readTree(Files.readString(file));
            String dataset = root.path("extension").path("id").asString("nama_10r_3gdp");
            String updated = root.path("updated").asString(null);
            for (Observation o : decode(root)) {
                ctx.db().update("INSERT INTO " + s + ".gdp_nuts3 VALUES (?, ?, ?, ?, ?, ?, ?, ?)", o.geo(), o.geoLabel(),
                        Integer.parseInt(o.time()), o.value() == null ? null : java.math.BigDecimal.valueOf(o.value()),
                        o.unit(), o.flag(), dataset.toLowerCase(java.util.Locale.ROOT), updated);
            }
        }
        report.check("observations", ctx.db().query("SELECT geo, geo_label, year, value, unit, flag FROM " + s
                + ".gdp_nuts3 ORDER BY geo, year"));
        for (var country : CountryModules.full(ctx.world())) {
            country.checkStagedGdp(ctx, report);
        }
    }

    /** Decodes a JSON-stat 2.0 dataset with dimensions freq/unit/geo/time (any order, sparse or dense values). */
    public static List<Observation> decode(JsonNode root) {
        List<String> ids = new ArrayList<>();
        root.path("id").forEach(n -> ids.add(n.asString()));
        int[] size = new int[ids.size()];
        for (int i = 0; i < size.length; i++) {
            size[i] = root.path("size").get(i).asInt();
        }
        List<String[]> codes = new ArrayList<>();
        for (String id : ids) {
            JsonNode index = root.path("dimension").path(id).path("category").path("index");
            int n = size[ids.indexOf(id)];
            String[] c = new String[n];
            if (index.isArray()) {
                for (int i = 0; i < n; i++) {
                    c[i] = index.get(i).asString();
                }
            } else {
                for (Map.Entry<String, JsonNode> e : index.properties()) {
                    c[e.getValue().asInt()] = e.getKey();
                }
            }
            codes.add(c);
        }
        int total = 1;
        for (int sz : size) {
            total *= sz;
        }
        JsonNode values = root.path("value");
        JsonNode status = root.path("status");
        List<Observation> out = new ArrayList<>();
        for (int flat = 0; flat < total; flat++) {
            JsonNode v = values.isArray() ? values.get(flat) : values.get(Integer.toString(flat));
            JsonNode st = status.isArray() ? status.get(flat) : status.get(Integer.toString(flat));
            if ((v == null || v.isNull()) && (st == null || st.isNull())) {
                continue;
            }
            String[] coord = new String[ids.size()];
            int rest = flat;
            for (int d = ids.size() - 1; d >= 0; d--) {
                coord[d] = codes.get(d)[rest % size[d]];
                rest /= size[d];
            }
            String geo = coord[ids.indexOf("geo")];
            String label = root.path("dimension").path("geo").path("category").path("label").path(geo).asString(null);
            out.add(new Observation(geo, label, coord[ids.indexOf("time")], coord[ids.indexOf("unit")],
                    ids.contains("freq") ? coord[ids.indexOf("freq")] : null,
                    v == null || v.isNull() ? null : v.asDouble(), st == null || st.isNull() ? null : st.asString()));
        }
        return out;
    }
}
