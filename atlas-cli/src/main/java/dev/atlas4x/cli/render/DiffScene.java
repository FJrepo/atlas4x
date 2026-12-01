package dev.atlas4x.cli.render;

import static dev.atlas4x.cli.render.SceneSupport.num;
import static dev.atlas4x.cli.render.SceneSupport.signed;
import static dev.atlas4x.cli.render.SceneSupport.t;

import dev.atlas4x.cli.release.Model.Metric;
import dev.atlas4x.cli.release.MetricValues;
import dev.atlas4x.cli.release.Release;
import dev.atlas4x.cli.render.Scene.Fill;
import dev.atlas4x.cli.render.Scene.FillSymbol;
import dev.atlas4x.cli.render.Scene.Hatch;
import dev.atlas4x.cli.render.Scene.LegendEntry;
import dev.atlas4x.cli.render.Scene.LegendSection;
import dev.atlas4x.cli.render.Scene.SceneTile;
import dev.atlas4x.core.grid.Hex;
import java.awt.Color;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Per-tile difference of one metric between two releases (B − A, or (B − A) / |A| with {@code relative}). Tiles are
 * matched by their (q, r) address. Numeric differences use the diverging palette scaled to the largest absolute
 * difference; every non-zero difference is tinted at least lightly (|t| ≥ 0.15) so that it stands out from "unchanged".
 * Categorical metrics show changed versus unchanged tiles.
 */
public final class DiffScene {

    static final Fill ONLY_A = new Fill(new Color(0x606060), Hatch.BACKWARD, Color.WHITE);
    static final Fill ONLY_B = new Fill(new Color(0xf0e442), Hatch.FORWARD, new Color(0x1a1a1a));
    static final Fill NO_VALUE = new Fill(Palettes.NO_VALUE, Hatch.FORWARD, Palettes.NO_VALUE_HATCH);
    static final Fill UNDEFINED = new Fill(Palettes.NO_VALUE, Hatch.CROSS, Palettes.NO_VALUE_HATCH);
    static final Fill CHANGED = Fill.solid(new Color(0xb2182b));
    static final Fill UNCHANGED = Fill.solid(new Color(0xf7f7f7));
    static final double MIN_TINT = 0.15;

    private DiffScene() {
    }

    /** Extreme change of one tile. */
    public record Extreme(Hex hex, double delta, String a, String b) {
    }

    /** Numbers for the text summary. */
    public record Summary(String metric, boolean relative, boolean categorical, String releaseA, String releaseB,
            int tilesA, int tilesB, int common, int onlyA, int onlyB, int changed, int unchanged, int noValue,
            int undefined, Extreme maxIncrease, Extreme maxDecrease) {

        public String text() {
            StringBuilder sb = new StringBuilder();
            String mode = categorical ? "categorical" : relative ? "relative" : "absolute";
            sb.append("diff ").append(metric).append(" (").append(mode).append("): A ").append(releaseA)
                    .append(" (").append(tilesA).append(" tiles) -> B ").append(releaseB).append(" (").append(tilesB)
                    .append(" tiles)\n");
            sb.append("tiles: common ").append(common).append(", only in A ").append(onlyA).append(", only in B ")
                    .append(onlyB).append('\n');
            sb.append("changed: ").append(changed).append(" of ").append(common).append(" common tiles; unchanged ")
                    .append(unchanged).append("; no value in A or B ").append(noValue);
            if (undefined > 0) {
                sb.append("; relative change undefined (A = 0) ").append(undefined);
            }
            sb.append('\n');
            if (!categorical) {
                sb.append("max increase: ").append(describe(maxIncrease)).append('\n');
                sb.append("max decrease: ").append(describe(maxDecrease)).append('\n');
            }
            return sb.toString();
        }

        private String describe(Extreme e) {
            if (e == null) {
                return "none";
            }
            String d = relative ? String.format(Locale.ROOT, "%+.1f %%", e.delta() * 100) : signed(e.delta());
            return d + " at " + e.hex().key() + " (" + e.a() + " -> " + e.b() + ")";
        }
    }

    public record Result(Scene scene, Summary summary) {
    }

    /**
     * @throws IllegalArgumentException if the metric is missing in a release or its kind differs between them
     */
    public static Result build(Release a, Release b, String metricId, boolean relative, String lang, double[] bbox) {
        Metric ma = a.metric(metricId);
        Metric mb = b.metric(metricId);
        if (ma == null || mb == null) {
            throw new IllegalArgumentException("metric '" + metricId + "' is not in release "
                    + (ma == null ? "A (" + a.manifest().releaseId() + ")" : "B (" + b.manifest().releaseId() + ")"));
        }
        if (ma.categorical() != mb.categorical()) {
            throw new IllegalArgumentException("metric '" + metricId + "' is categorical in one release only");
        }
        boolean categorical = ma.categorical();
        if (categorical && relative) {
            throw new IllegalArgumentException("--relative needs a numeric metric; '" + metricId + "' is categorical");
        }
        MetricValues va = a.values(metricId);
        MetricValues vb = b.values(metricId);

        // union of tiles: A's order, then B-only tiles in B's order
        Map<Hex, int[]> union = new LinkedHashMap<>();
        for (int i = 0; i < a.tileCount(); i++) {
            union.put(a.hex(i), new int[] {i, -1});
        }
        for (int j = 0; j < b.tileCount(); j++) {
            union.computeIfAbsent(b.hex(j), h -> new int[] {-1, -1})[1] = j;
        }

        int common = 0;
        int onlyA = 0;
        int onlyB = 0;
        int changed = 0;
        int unchanged = 0;
        int noValue = 0;
        int undefined = 0;
        int increased = 0;
        int decreased = 0;
        Extreme inc = null;
        Extreme dec = null;
        List<Hex> hexes = new ArrayList<>(union.keySet());
        double[] delta = new double[hexes.size()];
        Fill[] fills = new Fill[hexes.size()];
        double maxAbs = 0;
        for (int k = 0; k < hexes.size(); k++) {
            int[] ij = union.get(hexes.get(k));
            int i = ij[0];
            int j = ij[1];
            if (j < 0) {
                onlyA++;
                fills[k] = ONLY_A;
                continue;
            }
            if (i < 0) {
                onlyB++;
                fills[k] = ONLY_B;
                continue;
            }
            common++;
            if (va.isNull(i) || vb.isNull(j)) {
                noValue++;
                fills[k] = NO_VALUE;
                continue;
            }
            if (categorical) {
                boolean same = va.code(i).equals(vb.code(j));
                fills[k] = same ? UNCHANGED : CHANGED;
                if (same) {
                    unchanged++;
                } else {
                    changed++;
                }
                continue;
            }
            double x = va.number(i);
            double y = vb.number(j);
            double d;
            if (relative) {
                if (x == 0) {
                    if (y == 0) {
                        d = 0;
                    } else {
                        undefined++;
                        changed++;
                        fills[k] = UNDEFINED;
                        continue;
                    }
                } else {
                    d = (y - x) / Math.abs(x);
                }
            } else {
                d = y - x;
            }
            delta[k] = d;
            if (d == 0) {
                unchanged++;
                fills[k] = UNCHANGED;
                continue;
            }
            changed++;
            if (d > 0) {
                increased++;
            } else {
                decreased++;
            }
            maxAbs = Math.max(maxAbs, Math.abs(d));
            if (d > 0 && (inc == null || d > inc.delta())) {
                inc = new Extreme(hexes.get(k), d, num(x), num(y));
            }
            if (d < 0 && (dec == null || d < dec.delta())) {
                dec = new Extreme(hexes.get(k), d, num(x), num(y));
            }
        }
        for (int k = 0; k < hexes.size(); k++) {
            if (fills[k] == null) {
                double tt = delta[k] / maxAbs;
                fills[k] = Fill.solid(Palettes.diverging(Math.signum(tt) * (MIN_TINT + (1 - MIN_TINT) * Math.abs(tt))));
            }
        }

        List<SceneTile> tiles = new ArrayList<>();
        for (int k = 0; k < hexes.size(); k++) {
            tiles.add(new SceneTile(hexes.get(k), fills[k]));
        }

        List<LegendEntry> entries = new ArrayList<>();
        if (categorical) {
            entries.add(new LegendEntry(new FillSymbol(CHANGED), t(lang, "changed", "geändert") + " (" + changed + ")"));
        } else {
            String max = relative ? String.format(Locale.ROOT, "%.1f %%", maxAbs * 100) : num(maxAbs);
            entries.add(new LegendEntry(Palettes.gradient(Palettes::diverging, -1, 1),
                    "−" + max + "   …   0   …   +" + max));
            entries.add(new LegendEntry(new FillSymbol(Fill.solid(Palettes.diverging(0.7))),
                    t(lang, "increase", "Zunahme") + " (" + increased + ")"));
            entries.add(new LegendEntry(new FillSymbol(Fill.solid(Palettes.diverging(-0.7))),
                    t(lang, "decrease", "Abnahme") + " (" + decreased + ")"));
        }
        entries.add(new LegendEntry(new FillSymbol(UNCHANGED), t(lang, "unchanged", "unverändert")
                + " (" + unchanged + ")"));
        List<LegendEntry> other = new ArrayList<>();
        if (noValue > 0) {
            other.add(new LegendEntry(new FillSymbol(NO_VALUE),
                    t(lang, "no value in A or B", "kein Wert in A oder B") + " (" + noValue + ")"));
        }
        if (undefined > 0) {
            other.add(new LegendEntry(new FillSymbol(UNDEFINED),
                    t(lang, "relative change undefined (A = 0)", "relative Änderung undefiniert (A = 0)")
                            + " (" + undefined + ")"));
        }
        if (onlyA > 0) {
            other.add(new LegendEntry(new FillSymbol(ONLY_A),
                    t(lang, "tile only in A (removed)", "Kartenfeld nur in A (entfernt)") + " (" + onlyA + ")"));
        }
        if (onlyB > 0) {
            other.add(new LegendEntry(new FillSymbol(ONLY_B),
                    t(lang, "tile only in B (added)", "Kartenfeld nur in B (neu)") + " (" + onlyB + ")"));
        }
        List<LegendSection> legend = new ArrayList<>();
        String unit = relative ? "" : SceneSupport.unitLabel(mb.unit(), lang);
        String heading = t(lang, "Change of ", "Änderung von ") + mb.label().get(lang);
        legend.add(new LegendSection(unit.isEmpty() ? heading : heading + " (" + unit + ")", entries));
        if (!other.isEmpty()) {
            legend.add(new LegendSection(t(lang, "Other tiles", "Weitere Kartenfelder"), other));
        }

        String modeText = categorical ? t(lang, "changed categories", "geänderte Kategorien")
                : relative ? t(lang, "relative difference (B − A) / |A|", "relative Differenz (B − A) / |A|")
                : t(lang, "absolute difference B − A", "absolute Differenz B − A");
        String title = t(lang, "Difference: ", "Differenz: ") + mb.label().get(lang);
        String subtitle = "A " + a.manifest().releaseId() + " → B " + b.manifest().releaseId() + " · " + metricId
                + " · " + modeText;
        List<String> footer = new ArrayList<>();
        footer.add(t(lang, "Palette: ColorBrewer RdBu (blue = decrease, red = increase); any change is tinted.",
                "Palette: ColorBrewer RdBu (blau = Abnahme, rot = Zunahme); jede Änderung ist eingefärbt."));
        var credits = new LinkedHashSet<>(SceneSupport.mapCredits(a, ma.sources()));
        credits.addAll(SceneSupport.mapCredits(b, mb.sources()));
        footer.addAll(credits);
        footer.add(t(lang, "Grid ", "Raster ") + b.manifest().gridId() + ", EPSG:3035, "
                + t(lang, "grid north up.", "Gitternord oben."));
        Scene scene = new Scene(title, subtitle, bbox != null ? bbox : SceneSupport.extent(hexes), tiles, List.of(),
                List.of(), null, legend, footer);
        Summary summary = new Summary(metricId, relative, categorical, a.manifest().releaseId(),
                b.manifest().releaseId(), a.tileCount(), b.tileCount(), common, onlyA, onlyB, changed, unchanged,
                noValue, undefined, inc, dec);
        return new Result(scene, summary);
    }
}
