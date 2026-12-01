package dev.atlas4x.cli.release;

import dev.atlas4x.core.grid.Point;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;

/** Records of the release format v1 (docs/release-format.md), as read by {@link ReleaseReader}. */
public final class Model {

    private Model() {
    }

    /** Supported UI languages for labels. */
    public static final List<String> LANGUAGES = List.of("de", "en");

    /** A localised label {@code {"de": …, "en": …}}; a missing language falls back to the other one. */
    public record Label(String de, String en) {

        public String get(String lang) {
            return "de".equals(lang) ? de : en;
        }

        public static Label of(String text) {
            return new Label(text, text);
        }
    }

    /** One entry of {@code manifest.countries}. */
    public record CountryRole(String iso, String role) {
    }

    /** {@code manifest.json}. {@code bbox} is {@code [minX, minY, maxX, maxY]} or null if absent. */
    public record Manifest(int formatVersion, String releaseId, Label title, String gridId, String facts,
            String ruleset, String audience, double[] bbox, List<CountryRole> countries, String defaultLens,
            Map<String, String> files) {
    }

    /** One category of a categorical scale; {@code rgb} is 0xRRGGBB. */
    public record Category(String code, Label label, int rgb) {
    }

    /** {@code scale} of a metric. {@code breaks} may be empty (then derived from the data when rendering). */
    public record Scale(String type, double[] breaks, List<Category> categories) {

        public Category category(String code) {
            for (Category c : categories) {
                if (c.code().equals(code)) {
                    return c;
                }
            }
            return null;
        }
    }

    /** A dated observation period for a country and coverage scope. */
    public record ReferenceArea(String scope, String iso, LocalDate date) {
    }

    /** One entry of {@code metrics.json}. */
    public record Metric(String id, Label label, String unit, String kind, String comparability, String method,
            Label methodText, String referencePeriod, List<ReferenceArea> referencePeriodByArea, List<String> sources,
            Scale scale) {

        public boolean categorical() {
            return "categorical".equals(kind);
        }
    }

    /** One entry of {@code lenses.json}; {@code perCapitaOf} is a metric id or null. */
    public record Lens(String id, Label label, String metric, String palette, String perCapitaOf) {
    }

    /** {@code tiles/country-shares.json} (sparse, columnar). */
    public record CountryShares(int[] tile, String[] iso, double[] share) {

        public static final CountryShares EMPTY = new CountryShares(new int[0], new String[0], new double[0]);
    }

    /** One entry of {@code admin/units.json}; {@code tile} is a tile index or null. */
    public record AdminUnit(String id, String iso, String level, String code, String name, List<String> parents,
            Point centroid, Integer tile, String status) {

        public AdminUnit(String id, String iso, String level, String code, String name, List<String> parents,
                Point centroid, Integer tile) {
            this(id, iso, level, code, name, parents, centroid, tile, null);
        }
    }

    /**
     * {@code tiles/fragments.json} (columnar). {@code pop} is the optional column of allocated persons per fragment
     * (additive to format v1; NaN where null), or null when the file has no such column.
     */
    public record Fragments(int[] tile, String[] unit, double[] areaShare, double[] popWeight, double[] pop) {

        public static final Fragments EMPTY = new Fragments(new int[0], new String[0], new double[0], new double[0],
                null);

        public Fragments(int[] tile, String[] unit, double[] areaShare, double[] popWeight) {
            this(tile, unit, areaShare, popWeight, null);
        }
    }

    /** One entry of {@code credits.json}. */
    public record Credit(String source, String name, String licence, String attribution, String url,
            List<String> notices) {
    }

    /** One polyline of a line layer; {@code coords} is {@code [x0, y0, x1, y1, …]} in EPSG:3035 metres. */
    public record LineFeature(String name, int lineClass, double[] coords) {
    }

    /** {@code lines/<layer>.json}. */
    public record LineLayer(String layer, List<LineFeature> features) {
    }
}
