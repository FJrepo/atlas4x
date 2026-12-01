package dev.atlas4x.cli.inspect;

import static dev.atlas4x.cli.render.SceneSupport.num;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.SerializationFeature;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;
import dev.atlas4x.cli.release.Model.AdminUnit;
import dev.atlas4x.cli.release.Model.Category;
import dev.atlas4x.cli.release.Model.CountryShares;
import dev.atlas4x.cli.release.Model.Credit;
import dev.atlas4x.cli.release.Model.Fragments;
import dev.atlas4x.cli.release.Model.Metric;
import dev.atlas4x.cli.release.MetricValues;
import dev.atlas4x.cli.release.Release;
import dev.atlas4x.core.grid.Direction;
import dev.atlas4x.core.grid.Hex;
import dev.atlas4x.core.grid.HexGrid;
import dev.atlas4x.core.grid.Point;
import java.util.OptionalInt;

/**
 * Everything a release says about one tile: all metric values (label, unit, status, method text, sources), country
 * shares, fragments (units and shares) and the six neighbours. Built as a JSON tree; {@link #text} renders the same
 * tree for humans.
 */
public final class TileReport {

    private static final ObjectMapper MAPPER = tools.jackson.databind.json.JsonMapper.builder()
            .enable(SerializationFeature.INDENT_OUTPUT).build();

    private TileReport() {
    }

    /** Report of tile {@code index}; {@code query} describes how it was found (may be null). */
    public static ObjectNode build(Release rel, int index, String lang, ObjectNode query) {
        ObjectNode root = MAPPER.createObjectNode();
        root.put("release", rel.manifest().releaseId());
        root.put("grid", rel.manifest().gridId());
        if (query != null) {
            root.set("query", query);
        }
        Hex hex = rel.hex(index);
        Point c = HexGrid.eu3035().center(hex);
        ObjectNode tile = root.putObject("tile");
        tile.put("key", hex.key());
        tile.put("q", hex.q());
        tile.put("r", hex.r());
        tile.put("index", index);
        tile.putArray("center").add(c.x()).add(c.y());
        tile.put("country", rel.country(index));
        tile.put("role", rel.role(index));

        ArrayNode shares = root.putArray("countryShares");
        CountryShares cs = rel.countryShares();
        for (int i = 0; i < cs.tile().length; i++) {
            if (cs.tile()[i] == index) {
                shares.addObject().put("iso", cs.iso()[i]).put("share", cs.share()[i]);
            }
        }

        ArrayNode metrics = root.putArray("metrics");
        for (Metric m : rel.metrics()) {
            MetricValues v = rel.values(m.id());
            ObjectNode mn = metrics.addObject();
            mn.put("id", m.id());
            mn.put("label", m.label().get(lang));
            mn.put("unit", m.unit());
            mn.put("kind", m.kind());
            if (v.isNull(index)) {
                mn.putNull("value");
            } else if (m.categorical()) {
                mn.put("value", v.code(index));
                Category cat = m.scale().category(v.code(index));
                mn.put("category", cat != null ? cat.label().get(lang) : null);
            } else {
                mn.put("value", v.number(index));
            }
            mn.put("status", v.status(index));
            mn.put("method", m.method());
            mn.put("methodText", m.methodText() != null ? m.methodText().get(lang) : null);
            mn.put("referencePeriod", m.referencePeriod());
            mn.put("comparability", m.comparability());
            ArrayNode src = mn.putArray("sources");
            for (String s : m.sources()) {
                Credit cr = rel.credit(s);
                ObjectNode sn = src.addObject().put("source", s);
                if (cr != null) {
                    sn.put("name", cr.name()).put("licence", cr.licence()).put("attribution", cr.attribution());
                }
            }
        }

        ArrayNode frags = root.putArray("fragments");
        Fragments f = rel.fragments();
        for (int i = 0; i < f.tile().length; i++) {
            if (f.tile()[i] == index) {
                AdminUnit u = rel.unit(f.unit()[i]);
                frags.addObject().put("unit", f.unit()[i]).put("name", u != null ? u.name() : null)
                        .put("level", u != null ? u.level() : null).put("areaShare", f.areaShare()[i])
                        .put("popWeight", f.popWeight()[i]);
            }
        }

        ArrayNode neighbours = root.putArray("neighbours");
        for (Direction d : Direction.values()) {
            Hex n = hex.neighbour(d);
            OptionalInt ni = rel.indexOf(n);
            ObjectNode nn = neighbours.addObject().put("dir", d.name()).put("key", n.key());
            if (ni.isPresent()) {
                nn.put("index", ni.getAsInt()).put("country", rel.country(ni.getAsInt()))
                        .put("role", rel.role(ni.getAsInt()));
            } else {
                nn.putNull("index");
            }
        }
        return root;
    }

    public static String json(JsonNode report) {
        return MAPPER.writeValueAsString(report) + System.lineSeparator();
    }

    /** Human-readable rendering of {@link #build}. */
    public static String text(JsonNode r) {
        StringBuilder sb = new StringBuilder();
        JsonNode t = r.get("tile");
        sb.append("Tile ").append(t.get("key").asString()).append("  (index ").append(t.get("index").asInt())
                .append(", centre x,y=").append(coord(t.get("center").get(0).asDouble())).append(',')
                .append(coord(t.get("center").get(1).asDouble())).append(")  release ")
                .append(r.get("release").asString()).append('\n');
        if (r.has("query")) {
            JsonNode q = r.get("query");
            if (q.has("place")) {
                sb.append("Place: ").append(q.get("name").asString()).append(" (").append(q.get("level").asString())
                        .append(", ").append(q.get("unit").asString()).append(")\n");
                if (q.has("pointOnSurfaceTile")) {
                    sb.append("Point-on-surface tile: ").append(q.get("pointOnSurfaceTile").asString()).append('\n');
                }
            } else if (q.has("xy")) {
                sb.append("Point: x,y=").append(coord(q.get("xy").get(0).asDouble())).append(',')
                        .append(coord(q.get("xy").get(1).asDouble())).append('\n');
            }
        }
        sb.append("Country: ").append(orDash(t.get("country"))).append(" (").append(orDash(t.get("role"))).append(')');
        JsonNode shares = r.get("countryShares");
        if (!shares.isEmpty()) {
            sb.append("  shares:");
            for (JsonNode s : shares) {
                sb.append(' ').append(s.get("iso").asString()).append(' ').append(pct(s.get("share").asDouble()));
            }
        }
        sb.append("\n\nMetrics:\n");
        for (JsonNode m : r.get("metrics")) {
            sb.append("  ").append(m.get("id").asString()).append(" — ").append(m.get("label").asString()).append(": ");
            JsonNode v = m.get("value");
            if (v.isNull()) {
                sb.append("no value");
            } else if (v.isString()) {
                sb.append(v.asString());
                if (m.hasNonNull("category")) {
                    sb.append(" (").append(m.get("category").asString()).append(')');
                }
            } else {
                sb.append(num(v.asDouble()));
                if (m.hasNonNull("unit")) {
                    sb.append(' ').append(m.get("unit").asString());
                }
            }
            if (m.hasNonNull("status")) {
                sb.append("  [status: ").append(m.get("status").asString()).append(']');
            }
            sb.append('\n');
            StringBuilder meta = new StringBuilder();
            appendIf(meta, m, "method", "");
            appendIf(meta, m, "referencePeriod", "reference ");
            appendIf(meta, m, "comparability", "comparability ");
            if (!meta.isEmpty()) {
                sb.append("      ").append(meta).append('\n');
            }
            if (m.hasNonNull("methodText")) {
                sb.append("      method: ").append(m.get("methodText").asString()).append('\n');
            }
            if (!m.get("sources").isEmpty()) {
                sb.append("      sources:");
                String sep = " ";
                for (JsonNode s : m.get("sources")) {
                    sb.append(sep).append(s.get("source").asString());
                    if (s.hasNonNull("licence")) {
                        sb.append(" (").append(s.get("licence").asString()).append(')');
                    }
                    sep = ", ";
                }
                sb.append('\n');
            }
        }
        sb.append("\nFragments:\n");
        if (r.get("fragments").isEmpty()) {
            sb.append("  none\n");
        }
        for (JsonNode f : r.get("fragments")) {
            sb.append("  ").append(orDash(f.get("name"))).append(" (").append(f.get("unit").asString()).append(")  area ")
                    .append(pct(f.get("areaShare").asDouble())).append(", population ")
                    .append(pct(f.get("popWeight").asDouble())).append('\n');
        }
        sb.append("\nNeighbours:\n");
        for (JsonNode n : r.get("neighbours")) {
            sb.append("  ").append(String.format("%-2s", n.get("dir").asString())).append(' ')
                    .append(n.get("key").asString());
            if (n.get("index").isNull()) {
                sb.append("  not in release");
            } else {
                sb.append("  index ").append(n.get("index").asInt()).append("  ").append(orDash(n.get("country")))
                        .append(" (").append(orDash(n.get("role"))).append(')');
            }
            sb.append('\n');
        }
        return sb.toString();
    }

    private static void appendIf(StringBuilder sb, JsonNode m, String field, String prefix) {
        if (m.hasNonNull(field)) {
            if (!sb.isEmpty()) {
                sb.append(" · ");
            }
            sb.append(prefix).append(m.get(field).asString());
        }
    }

    private static String orDash(JsonNode n) {
        return n == null || n.isNull() ? "-" : n.asString();
    }

    /** EPSG:3035 metres without grouping, so they can be pasted into {@code --xy}. */
    private static String coord(double v) {
        return String.format(java.util.Locale.ROOT, "%.1f", v);
    }

    private static String pct(double share) {
        return num(share * 100) + " %";
    }
}
