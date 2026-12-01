package dev.atlas4x.cli.diff;

import dev.atlas4x.cli.publish.FactsDigest;
import dev.atlas4x.cli.release.MetricValues;
import dev.atlas4x.cli.release.Model.AdminUnit;
import dev.atlas4x.cli.release.Release;
import dev.atlas4x.core.grid.Hex;
import java.io.IOException;
import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.function.Function;

/** Compares published values by axial address, independent of release tile order. */
final class ReleaseDiff {

    private static final Comparator<Hex> AXIAL_ORDER = Comparator.comparingInt(Hex::q).thenComparingInt(Hex::r);
    private static final String ABSENT = "—";

    private record Tile(Hex hex, int before, int after, String municipality) {
    }

    private record Municipality(String id, String name, double area) {
    }

    private record Cell(Object value, String status) {
        static Cell at(MetricValues values, int index) {
            if (values == null || index < 0) {
                return new Cell(null, null);
            }
            Object value = values.isNull(index) ? null
                    : values.categorical() ? values.code(index) : BigDecimal.valueOf(values.number(index)).stripTrailingZeros();
            return new Cell(value, values.status(index));
        }

        String category() {
            return value != null ? value.toString() : status != null ? "[" + status + "]" : ABSENT;
        }
    }

    private record Mover(Tile tile, BigDecimal before, BigDecimal after) {
        BigDecimal delta() {
            return after.subtract(before);
        }
    }

    record MetricChange(String id, int changed, boolean renderable, String markdown) {
    }

    private final Release a;
    private final Release b;
    private final List<MetricChange> metrics;

    ReleaseDiff(Release a, Release b) {
        this.a = a;
        this.b = b;
        List<Tile> tiles = tiles(a, b);
        TreeSet<String> ids = new TreeSet<>();
        a.metrics().forEach(metric -> ids.add(metric.id()));
        b.metrics().forEach(metric -> ids.add(metric.id()));
        metrics = ids.stream().map(id -> compare(id, a.values(id), b.values(id), tiles)).toList();
    }

    List<MetricChange> metrics() {
        return metrics;
    }

    String markdown(Function<String, String> renderLink) throws IOException {
        StringBuilder out = new StringBuilder("# Release diff\n\n");
        out.append("| | Before | After |\n| --- | --- | --- |\n");
        changeRow(out, "Release", a.manifest().releaseId(), b.manifest().releaseId());
        changeRow(out, "Facts ID", a.manifest().facts(), b.manifest().facts());
        changeRow(out, "Facts digest", FactsDigest.recorded(a.dir()), FactsDigest.recorded(b.dir()));
        changeRow(out, "Ruleset", a.manifest().ruleset(), b.manifest().ruleset());
        out.append("\n## Metrics\n\n");
        for (MetricChange metric : metrics) {
            out.append(metric.markdown());
            String link = renderLink.apply(metric.id());
            if (link != null) {
                out.append("[Delta map](").append(link).append(")\n\n");
            }
        }

        var before = a.manifest().files();
        var after = b.manifest().files();
        var paths = new TreeSet<>(before.keySet());
        paths.addAll(after.keySet());
        out.append("## Files\n\n| Change | File |\n| --- | --- |\n");
        int changes = 0;
        for (String path : paths) {
            String oldHash = before.get(path);
            String newHash = after.get(path);
            if (!Objects.equals(oldHash, newHash)) {
                String change = oldHash == null ? "Added" : newHash == null ? "Removed" : "Changed";
                changeRow(out, change, path);
                changes++;
            }
        }
        if (changes == 0) {
            changeRow(out, "None", ABSENT);
        }
        return out.toString();
    }

    private static MetricChange compare(String id, MetricValues a, MetricValues b, List<Tile> tiles) {
        int changed = 0;
        BigDecimal sumA = null;
        BigDecimal sumB = null;
        List<Mover> movers = new ArrayList<>();
        Map<String, Map<String, Integer>> transitions = new TreeMap<>();
        boolean categories = (a == null || a.categorical()) && (b == null || b.categorical());
        boolean numeric = (a == null || !a.categorical()) && (b == null || !b.categorical());
        for (Tile tile : tiles) {
            Cell before = Cell.at(a, tile.before());
            Cell after = Cell.at(b, tile.after());
            sumA = add(sumA, before.value());
            sumB = add(sumB, after.value());
            if (before.equals(after)) {
                continue;
            }
            changed++;
            if (before.value() instanceof BigDecimal old && after.value() instanceof BigDecimal next) {
                if (old.compareTo(next) != 0) {
                    movers.add(new Mover(tile, old, next));
                }
            }
            if (categories && !before.category().equals(after.category())) {
                transitions.computeIfAbsent(before.category(), key -> new TreeMap<>())
                        .merge(after.category(), 1, Integer::sum);
            }
        }
        StringBuilder out = new StringBuilder("### ").append(id).append("\n\n");
        out.append("Tiles changed: ").append(changed).append(".\n\n");
        if (a == null || b == null) {
            out.append(a == null ? "Metric added.\n\n" : "Metric removed.\n\n");
        } else if (!categories && !numeric) {
            out.append("Metric changed between numeric and categorical.\n\n");
        }
        if (!categories) {
            out.append("| | Before | After |\n| --- | ---: | ---: |\n");
            changeRow(out, "Σ", number(sumA), number(sumB));
            out.append('\n');
        }
        if (!movers.isEmpty()) {
            out.append("Top movers by absolute delta\n\n")
                    .append("| Tile | Main municipality | Before | After | Δ |\n")
                    .append("| --- | --- | ---: | ---: | ---: |\n");
            movers.sort(Comparator.<Mover, BigDecimal>comparing(mover -> mover.delta().abs()).reversed()
                    .thenComparing(mover -> mover.tile().hex(), AXIAL_ORDER));
            movers.stream().limit(10).forEach(mover -> changeRow(out, mover.tile().hex().key(),
                    mover.tile().municipality(), number(mover.before()), number(mover.after()), number(mover.delta())));
            out.append('\n');
        }
        if (!transitions.isEmpty()) {
            out.append("| Before class | After class | Tiles |\n| --- | --- | ---: |\n");
            transitions.forEach((before, targets) -> targets.forEach((after, count) ->
                    changeRow(out, before, after, count.toString())));
            out.append('\n');
        }
        return new MetricChange(id, changed, numeric && a != null && b != null && changed > 0, out.toString());
    }

    private static BigDecimal add(BigDecimal total, Object value) {
        return value instanceof BigDecimal n ? (total == null ? n : total.add(n)) : total;
    }

    private static String number(BigDecimal value) {
        return value == null ? ABSENT : value.stripTrailingZeros().toPlainString();
    }

    private static void changeRow(StringBuilder out, String... cells) {
        out.append('|');
        for (String cell : cells) {
            out.append(' ').append(escape(cell == null ? ABSENT : cell)).append(" |");
        }
        out.append('\n');
    }

    private static String escape(String cell) {
        return cell.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
                .replace("\\", "\\\\").replace("|", "\\|").replace("\r", " ").replace("\n", " ")
                .replace("[", "\\[").replace("]", "\\]").replace("`", "\\`")
                .replace("*", "\\*");
    }

    private static List<Tile> tiles(Release a, Release b) {
        TreeSet<Hex> addresses = new TreeSet<>(AXIAL_ORDER);
        for (Release release : List.of(a, b)) {
            for (int i = 0; i < release.tileCount(); i++) {
                addresses.add(release.hex(i));
            }
        }
        var aNames = municipalities(a);
        var bNames = municipalities(b);
        return addresses.stream().map(hex -> {
            int before = a.indexOf(hex).orElse(-1);
            int after = b.indexOf(hex).orElse(-1);
            return new Tile(hex, before, after, bNames.getOrDefault(after, aNames.getOrDefault(before, ABSENT)));
        }).toList();
    }

    private static Map<Integer, String> municipalities(Release release) {
        Map<String, String> names = new HashMap<>();
        for (AdminUnit unit : release.units()) {
            if ("municipality".equals(unit.level())) {
                names.put(unit.id(), unit.name());
            }
        }
        var fragments = release.fragments();
        Map<Integer, Municipality> main = new HashMap<>();
        Comparator<Municipality> priority = Comparator.comparingDouble(Municipality::area).reversed()
                .thenComparing(Municipality::id);
        for (int i = 0; i < fragments.tile().length; i++) {
            String id = fragments.unit()[i];
            if (names.containsKey(id)) {
                main.merge(fragments.tile()[i], new Municipality(id, names.get(id), fragments.areaShare()[i]),
                        (left, right) -> priority.compare(left, right) <= 0 ? left : right);
            }
        }
        Map<Integer, String> out = new HashMap<>();
        main.forEach((tile, unit) -> out.put(tile, unit.name()));
        return out;
    }
}
