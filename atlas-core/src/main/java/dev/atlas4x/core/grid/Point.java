package dev.atlas4x.core.grid;

/**
 * A point in the grid's projected CRS (x = easting, y = northing, metres).
 *
 * @param x easting
 * @param y northing
 */
public record Point(double x, double y) {

    /** Euclidean distance, computed as {@code sqrt(dx*dx + dy*dy)} (not {@code hypot}) for cross-language parity. */
    public double distance(Point other) {
        double dx = x - other.x;
        double dy = y - other.y;
        return Math.sqrt(dx * dx + dy * dy);
    }
}
