package dev.atlas4x.cli.countries.at;

import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.stage.SourceReport;
import dev.atlas4x.cli.stage.SourceStager;
import dev.atlas4x.cli.stage.StageContext;
import java.io.IOException;
import java.io.StringReader;
import java.nio.file.Path;
import java.util.Arrays;
import tools.jackson.databind.JsonNode;

/** Imports the published total rows. BLICK also returns sex, district and state comparison rows. */
final class AestStructureStager implements SourceStager {
    static final String SOURCE = "statat-aest-structure-2024";
    private static final String ASSET = "municipal-tables";

    @Override
    public String source() {
        return SOURCE;
    }

    @Override
    public void stage(StageContext ctx, SourceReport report) throws Exception {
        String table = report.schema() + ".distribution";
        ctx.db().exec("CREATE TABLE " + table + """
                 (gkz text NOT NULL, topic text NOT NULL, counts bigint[] NOT NULL, PRIMARY KEY (topic, gkz))
                """);
        StringBuilder rows = new StringBuilder();
        long[] vienna = null;
        for (Path path : ctx.rawFiles(SOURCE, ASSET)) {
            JsonNode features = Mappers.JSON.readTree(path.toFile()).path("features");
            if (!features.isArray() || features.isEmpty()) {
                throw new IOException("Invalid BLICK FeatureCollection in " + path);
            }
            for (JsonNode feature : features) {
                String layer = feature.path("id").asString().split("\\.", 2)[0];
                JsonNode p = feature.path("properties");
                String gkz = p.path("geom_id").asString();
                switch (layer) {
                    case "t9_erwt_oenace" -> {
                        if ("Zusammen".equals(p.path("typ").asString())) {
                            append(rows, gkz, "sector", sectors(p));
                        }
                    }
                    case "t1_bildung_haa_table" -> {
                        if ("zusammen".equals(p.path("m").asString())) {
                            append(rows, gkz, "attainment", attainment(p));
                        }
                    }
                    case "t9_pend_gem" -> {
                        if (gkz.matches("[1-8][0-9]{4}")) {
                            append(rows, gkz, "commute", commute(p));
                        } else if (gkz.equals("9")) {
                            // Vienna is both a municipality and a Land. Use the Land outflows:
                            // district-level outflows include trips entirely within Vienna.
                            long[] city = viennaCommute(p);
                            if (vienna != null && !Arrays.equals(city, vienna)) {
                                throw new IOException("Inconsistent repeated Vienna commute totals");
                            }
                            vienna = city;
                        }
                    }
                    default -> throw new IOException("Unexpected BLICK layer " + layer + " in " + path);
                }
            }
        }
        if (vienna == null) {
            throw new IOException("Missing citywide Vienna commute totals");
        }
        append(rows, "90001", "commute", vienna);
        ctx.db().copyIn(table, "", new StringReader(rows.toString()));
        var totals = ctx.db().query("SELECT topic, count(*) AS rows FROM " + table + " GROUP BY topic ORDER BY topic");
        var expected = java.util.Map.of("attainment", 2114, "commute", 2092, "sector", 2114);
        if (totals.size() != expected.size() || totals.stream().anyMatch(row ->
                !java.util.Objects.equals(expected.get(row.get("topic")), ((Number) row.get("rows")).intValue()))) {
            throw new IOException("Incomplete AEST structure totals: " + totals);
        }
        report.check("publishedRows", totals);
    }

    private static void append(StringBuilder rows, String gkz, String topic, long[] counts) throws IOException {
        if (!gkz.matches("[0-9]{5}")) {
            throw new IOException("Invalid BLICK municipality key " + gkz);
        }
        rows.append(gkz).append('\t').append(topic).append('\t')
                .append(Arrays.toString(counts).replace('[', '{').replace(']', '}')).append('\n');
    }

    static long[] sectors(JsonNode p) throws IOException {
        // ÖNACE 2008 sections. The publisher's unassigned code XX stays in Other.
        return new long[]{sum(p, "a"), sum(p, "b", "c", "d", "e"), sum(p, "f"), sum(p, "g", "h"),
            sum(p, "i"), sum(p, "j", "k", "l", "m", "n"), sum(p, "o", "p", "q"),
            sum(p, "r", "s", "t", "u", "xx")};
    }

    static long[] attainment(JsonNode p) throws IOException {
        return new long[]{sum(p, "pflichtschule"), sum(p, "lehre"), sum(p, "berufsbild_mittl_schule"),
            sum(p, "hoeh_schule", "berufsbild_hoeh_schule"), sum(p, "kolleg", "hochschulverwand", "uni")};
    }

    static long[] commute(JsonNode p) throws IOException {
        long[] counts = {sum(p, "np_m", "gbp_m"), sum(p, "polbp_m"), sum(p, "polp_m"),
            sum(p, "bdpp_m"), sum(p, "ap_m")};
        if (Arrays.stream(counts).sum() != sum(p, "erwtaetige")) {
            throw new IOException("BLICK commute categories do not sum to active workers at " + p.path("geom_id"));
        }
        return counts;
    }

    static long[] viennaCommute(JsonNode p) throws IOException {
        long otherState = sum(p, "bdpp_m");
        long abroad = sum(p, "ap_m");
        long active = sum(p, "erwtaetige");
        if (otherState + abroad != sum(p, "ap") || active < otherState + abroad) {
            throw new IOException("Inconsistent citywide Vienna commute totals");
        }
        return new long[]{active - otherState - abroad, 0, 0, otherState, abroad};
    }

    private static long sum(JsonNode row, String... keys) throws IOException {
        long sum = 0;
        for (String key : keys) {
            JsonNode value = row.path(key);
            if (!value.isIntegralNumber() || !value.canConvertToInt() || value.intValue() < 0) {
                throw new IOException("Invalid BLICK count " + key + " at " + row.path("geom_id"));
            }
            sum += value.intValue();
        }
        return sum;
    }
}
