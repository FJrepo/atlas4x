package dev.atlas4x.cli.render;

import java.awt.Color;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.function.DoubleFunction;

/** Shared map colours. See docs/map-palettes.md for the family and interpolation contract. */
public final class Palettes {

    private Palettes() {
    }

    /** Viridis anchors at t = 0, 1/8, …, 1 (dark purple to yellow). */
    private static final int[] VIRIDIS = {
        0x440154, 0x472d7b, 0x3b528b, 0x2c728e, 0x21918c, 0x28ae80, 0x5ec962, 0xaddc30, 0xfde725
    };
    private static final int[] GOLD = {
        0x442504, 0x5f3800, 0x794e02, 0x926600, 0xab7f00, 0xc4990e, 0xd8b547, 0xecd16d, 0xffee9d
    };
    private static final int[] BERRY = {
        0x470c47, 0x661a5c, 0x88286f, 0xac3680, 0xd1448e, 0xe56c9a, 0xf590aa, 0xffb5bf, 0xffddde
    };
    private static final int[] BLUE = {
        0x082470, 0x0a3b8a, 0x0d53a4, 0x116cbe, 0x1685d8, 0x33a0e8, 0x50bbf7, 0x7dd3ff, 0xb5e9ff
    };
    private static final int[] GREEN = {
        0x003823, 0x005030, 0x09693b, 0x1f8345, 0x359d4e, 0x65b35d, 0x8dca6f, 0xb3e183, 0xd8f899
    };
    private static final int[] EMBER = {
        0x580016, 0x78101d, 0x982521, 0xba3922, 0xdb4f1d, 0xee7440, 0xfe9764, 0xfebf9c, 0xfee4d3
    };
    private static final int[] EARTH = {
        0x3f271c, 0x573b2b, 0x704f3a, 0x8a6549, 0xa47c59, 0xb99673, 0xceb18e, 0xe4ccab, 0xfae7c8
    };
    private static final int[] VIOLET = {
        0x281a65, 0x3f2d81, 0x59409d, 0x7553b9, 0x9367d5, 0xad83e0, 0xc79fea, 0xdfbdf6, 0xf4dcfe
    };
    private static final int[] TEMPERATURE = {
        0x00386a, 0x01569c, 0x3f78b5, 0x719bc9, 0xa7c0dd, 0xebebeb,
        0xdcb2ab, 0xc58479, 0xad594c, 0x932c21, 0x67160e
    };
    private static final int[] RDBU = {
        0x053061, 0x2166ac, 0x4393c3, 0x92c5de, 0xd1e5f0, 0xf7f7f7, 0xfddbc7, 0xf4a582, 0xd6604d, 0xb2182b, 0x67001f
    };

    public static final Color NO_VALUE = new Color(0xd9d9d9);
    public static final Color NO_VALUE_HATCH = new Color(0x8c8c8c);
    public static final Color OUTSIDE = new Color(0xefefef);
    public static final Color UNKNOWN_CATEGORY = new Color(0xff00ff);
    public static final Color SELECT = new Color(0xd6006f);
    public static final Color OUTLINE = new Color(40, 40, 40, 90);
    public static final Color BACKGROUND = new Color(0xffffff);
    public static final Color MAP_BACKGROUND = new Color(0xf4f6f8);
    public static final Color TEXT = new Color(0x1a1a1a);
    public static final Color TEXT_MUTED = new Color(0x555555);

    private static int[] sequentialRamp(String metric) {
        int dot = metric.indexOf('.');
        return switch (dot < 0 ? metric : metric.substring(0, dot)) {
            case "gdp", "workplace" -> GOLD;
            case "education" -> BERRY;
            case "water", "glacier" -> BLUE;
            case "forest", "protected" -> GREEN;
            case "elev", "slope", "lowland", "unemployment" -> EARTH;
            case "heritage", "tourism" -> VIOLET;
            case "climate" -> switch (metric) {
                case "climate.precipitation" -> BLUE;
                case "climate.sunshine" -> EMBER;
                default -> VIRIDIS;
            };
            default -> VIRIDIS;
        };
    }

    /** Colour of class {@code i} of {@code n}, ordered from dark to bright. */
    public static Color sequentialClass(String metric, int i, int n) {
        double t = n <= 1 ? 0.5 : Math.clamp((double) i / (n - 1), 0, 1);
        double start = n > 1 && metric.startsWith("pop.") ? 0.125 : 0;
        return ramp(sequentialRamp(metric), start + (1 - start) * t);
    }

    /** Upper display bands for the published Austrian population scale. */
    static double[] mapClassBreaks(String metric, double[] breaks) {
        if (!"pop.total".equals(metric) || breaks.length == 0 || breaks[breaks.length - 1] != 3_400) {
            return breaks;
        }
        double[] extended = Arrays.copyOf(breaks, breaks.length + 2);
        extended[breaks.length] = 10_000;
        extended[breaks.length + 1] = 120_000;
        return extended;
    }

    public static Color temperature(double t) {
        return ramp(TEMPERATURE, (t + 1) / 2);
    }

    /** Signed lens values and release differences use the zero-centred ColorBrewer ramp. */
    public static Color diverging(double t) {
        double c = Math.max(-1.0, Math.min(1.0, t));
        return ramp(RDBU, (c + 1.0) / 2.0);
    }

    /** A clipped continuous legend with stops at the same anchors as the tile colours. */
    static Scene.GradientSymbol gradient(DoubleFunction<Color> palette, double low, double high) {
        if (low == high) {
            return new Scene.GradientSymbol(List.of(palette.apply(low)), List.of(0f));
        }
        List<Color> colors = new ArrayList<>();
        List<Float> fractions = new ArrayList<>();
        colors.add(palette.apply(low));
        fractions.add(0f);
        for (int i = -4; i <= 4; i++) {
            double t = i / 5.0;
            float fraction = (float) ((t - low) / (high - low));
            if (fraction > fractions.getLast() && fraction < 1f) {
                colors.add(palette.apply(t));
                fractions.add(fraction);
            }
        }
        colors.add(palette.apply(high));
        fractions.add(1f);
        return new Scene.GradientSymbol(colors, fractions);
    }

    /** Share of a colour's chroma kept by {@link #fog}. */
    static final double FOG_CHROMA = 0.35;
    /** Lightness range of {@link #fog}: {@code out = FOG_BASE + FOG_RANGE * grey / 255}. */
    static final double FOG_RANGE = 0.6;
    static final double FOG_BASE = 80;

    /**
     * Fog look: 65 % towards grey (Rec. 601 luma), then lightness compressed to {@code 80 + 0.6·v} (80..233), which
     * keeps light classes (plains) clearly darker than "outside" and the map background.
     */
    public static Color fog(Color c) {
        double luma = 0.299 * c.getRed() + 0.587 * c.getGreen() + 0.114 * c.getBlue();
        return new Color(fogChannel(c.getRed(), luma), fogChannel(c.getGreen(), luma), fogChannel(c.getBlue(), luma));
    }

    private static int fogChannel(int v, double luma) {
        double grey = FOG_CHROMA * v + (1 - FOG_CHROMA) * luma;
        return (int) Math.round(FOG_BASE + FOG_RANGE * grey);
    }

    private static Color ramp(int[] anchors, double t) {
        double x = clamp01(t) * (anchors.length - 1);
        int i = (int) Math.floor(x);
        if (i >= anchors.length - 1) {
            return new Color(anchors[anchors.length - 1]);
        }
        double f = x - i;
        int a = anchors[i];
        int b = anchors[i + 1];
        return new Color(lerp(a >> 16 & 0xff, b >> 16 & 0xff, f), lerp(a >> 8 & 0xff, b >> 8 & 0xff, f),
                lerp(a & 0xff, b & 0xff, f));
    }

    private static int lerp(int a, int b, double f) {
        return (int) Math.round(a + (b - a) * f);
    }

    private static double clamp01(double t) {
        return Double.isNaN(t) ? 0 : Math.max(0.0, Math.min(1.0, t));
    }
}
