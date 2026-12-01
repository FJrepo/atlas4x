package dev.atlas4x.core.rules;

/**
 * The per-tile facts the terrain rules read (metric ids of the facts release in brackets). Shares are 0..1 of the tile
 * area, slopes in degrees, elevations in metres. {@code NaN} means "no value".
 *
 * @param waterShare   [water.share] area share of water polygons
 * @param glacierShare [glacier.share] area share of glacier polygons
 * @param builtShare   [built.share] built-up share (GHSL), used to keep built-up lake-shore tiles on land
 * @param lowlandShare [lowland.share] valley-floor proxy: cells ≤ tile p10 + 100 m with slope &lt; 12°
 * @param slopeMean    [slope.mean] mean slope
 * @param flatShare    [slope.share.lt5] share of cells with slope &lt; 5°
 * @param steepShare   [slope.share.gt30] share of cells with slope &gt; 30°
 * @param elevP10      [elev.p10] 10th percentile of elevation (valley-floor elevation)
 * @param elevP50      [elev.p50] median elevation
 * @param elevP90      [elev.p90] 90th percentile of elevation
 */
public record TileFacts(double waterShare, double glacierShare, double builtShare, double lowlandShare,
        double slopeMean, double flatShare, double steepShare, double elevP10, double elevP50, double elevP90) {

    /** Metric ids of the facts release, in the order of the record components. */
    public static final java.util.List<String> METRIC_IDS = java.util.List.of("water.share", "glacier.share",
            "built.share", "lowland.share", "slope.mean", "slope.share.lt5", "slope.share.gt30", "elev.p10",
            "elev.p50", "elev.p90");

    /** Builds the facts from values in {@link #METRIC_IDS} order. */
    public static TileFacts of(double[] v) {
        if (v.length != METRIC_IDS.size()) {
            throw new IllegalArgumentException("expected " + METRIC_IDS.size() + " values, got " + v.length);
        }
        return new TileFacts(v[0], v[1], v[2], v[3], v[4], v[5], v[6], v[7], v[8], v[9]);
    }

    /** True if every fact has a value. */
    public boolean complete() {
        return !(Double.isNaN(waterShare) || Double.isNaN(glacierShare) || Double.isNaN(builtShare)
                || Double.isNaN(lowlandShare) || Double.isNaN(slopeMean) || Double.isNaN(flatShare)
                || Double.isNaN(steepShare) || Double.isNaN(elevP10) || Double.isNaN(elevP50)
                || Double.isNaN(elevP90));
    }

    /** Relief inside the tile: {@code elevP90 − elevP10}. */
    public double relief() {
        return elevP90 - elevP10;
    }
}
