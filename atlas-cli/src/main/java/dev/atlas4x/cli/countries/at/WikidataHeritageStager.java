package dev.atlas4x.cli.countries.at;

import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.stage.SourceReport;
import dev.atlas4x.cli.stage.SourceStager;
import dev.atlas4x.cli.stage.StageContext;
import java.io.StringReader;
import java.nio.file.Path;
import java.util.regex.Pattern;
import tools.jackson.databind.JsonNode;

public final class WikidataHeritageStager implements SourceStager {

    public static final String SOURCE = "wikidata-heritage-at";
    public static final String HERIS_FILE = "heris-coordinates-2026-11-27.json";
    public static final String UNESCO_FILE = "unesco-components-2026-11-27.json";
    private static final Pattern POINT = Pattern.compile("Point\\((-?[0-9.]+) (-?[0-9.]+)\\)");

    @Override
    public String source() {
        return SOURCE;
    }

    @Override
    public void stage(StageContext ctx, SourceReport report) throws Exception {
        for (String file : new String[]{HERIS_FILE, UNESCO_FILE}) {
            boolean unesco = UNESCO_FILE.equals(file);
            String table = report.schema() + (unesco ? ".unesco" : ".heris");
            var rows = bindings(ctx.rawFile(SOURCE, "sparql", file));
            ctx.db().exec("CREATE TABLE " + table + " (id text NOT NULL, qid text NOT NULL, "
                    + "de text, en text, geom geometry(Point,3035) NOT NULL)");
            String scratch = table + "_raw";
            ctx.db().exec("CREATE TABLE " + scratch + " (id text, qid text, de text, en text,"
                    + " lon double precision, lat double precision)");
            StringBuilder copy = new StringBuilder();
            for (var row : rows) {
                String item = value(row, "item");
                String qid = item.substring(item.lastIndexOf('/') + 1);
                String id = value(row, "id");
                var point = POINT.matcher(value(row, "coord"));
                if (!qid.matches("Q[1-9][0-9]*") || !id.matches(unesco ? "[0-9]+[a-z]*(-[0-9]{3})?" : "[0-9]+")
                        || !point.matches()) {
                    throw new IllegalStateException("Invalid Wikidata heritage binding: " + row);
                }
                double lon = Double.parseDouble(point.group(1));
                double lat = Double.parseDouble(point.group(2));
                if (lon < -180 || lon > 180 || lat < -90 || lat > 90) {
                    throw new IllegalStateException("Invalid Wikidata coordinate: " + row);
                }
                String de = germanLabel(id, qid, value(row, "de"));
                String en = value(row, "en");
                copy.append(id).append('\t').append(qid).append('\t')
                        .append(copyText(de.isBlank() ? en : de)).append('\t')
                        .append(copyText(en.isBlank() ? de : en)).append('\t')
                        .append(lon).append('\t').append(lat).append('\n');
            }
            ctx.db().copyIn(scratch, "(FORMAT text)", new StringReader(copy.toString()));
            ctx.db().exec("INSERT INTO " + table + " SELECT DISTINCT id, qid, de, en, "
                    + "ST_Transform(ST_SetSRID(ST_MakePoint(lon, lat), 4326), 3035) FROM " + scratch
                    + "; CREATE INDEX ON " + table + " (id); DROP TABLE " + scratch);
            report.check(unesco ? "unescoBindings" : "herisBindings", rows.size());
        }
    }

    private static JsonNode bindings(Path file) throws Exception {
        var rows = Mappers.JSON.readTree(file.toFile()).path("results").path("bindings");
        if (!rows.isArray() || rows.isEmpty()) {
            throw new IllegalStateException("Missing Wikidata SPARQL bindings: " + file);
        }
        return rows;
    }

    private static String value(JsonNode row, String key) {
        return row.path(key).path("value").asString("");
    }

    static String germanLabel(String id, String qid, String label) {
        // The pinned UTF-8 response already contains a Windows-1252 decoding of the en dash.
        if ("1363-061".equals(id) && "Q29583952".equals(qid) && "Mondseeâ€“See".equals(label)) {
            return "Mondsee–See";
        }
        return label;
    }

    private static String copyText(String value) {
        return value.replace("\\", "\\\\").replace("\t", "\\t").replace("\r", "\\r").replace("\n", "\\n");
    }
}
