package dev.atlas4x.core.grid;

import java.util.Objects;

/**
 * Parameters of a pointy-top hex grid in a projected CRS (x = easting, y = northing, metres).
 *
 * <p>All derived values are computed in IEEE-754 double arithmetic in exactly the order documented here, so that
 * the TypeScript and SQL ports reproduce them bit for bit:
 * <ul>
 *   <li>{@code edgeLength R = widthMeters / sqrt(3)} (centre-to-vertex distance = edge length)</li>
 *   <li>{@code rowSpacing = 1.5 * R}</li>
 *   <li>{@code cellArea = widthMeters * widthMeters * sqrt(3) / 2}</li>
 * </ul>
 *
 * @param id          grid id; changing any parameter requires a new id
 * @param widthMeters flat-to-flat width {@code w}
 * @param originX     projected x of the centre of hex (0, 0)
 * @param originY     projected y of the centre of hex (0, 0)
 */
public record GridSpec(String id, double widthMeters, double originX, double originY) {

    /** The normative Atlas4X grid: EPSG:3035, pointy-top, 5 km flat-to-flat, origin at projected (0, 0). */
    public static final GridSpec EU3035_HEX5K_V1 = new GridSpec("eu3035-hex5k-v1", 5000.0, 0.0, 0.0);

    /** CRS of {@link #EU3035_HEX5K_V1}. */
    public static final String EU3035_CRS = "EPSG:3035";

    public GridSpec {
        Objects.requireNonNull(id, "id");
        if (id.isBlank()) {
            throw new IllegalArgumentException("grid id must not be blank");
        }
        if (!(widthMeters > 0) || !Double.isFinite(widthMeters)) {
            throw new IllegalArgumentException("widthMeters must be finite and > 0: " + widthMeters);
        }
        if (!Double.isFinite(originX) || !Double.isFinite(originY)) {
            throw new IllegalArgumentException("origin must be finite");
        }
    }

    /** Edge length {@code R = w / sqrt(3)}, also the centre-to-vertex distance. */
    public double edgeLength() {
        return widthMeters / Math.sqrt(3.0);
    }

    /** Vertical distance between hex rows, {@code 1.5 * R}. */
    public double rowSpacing() {
        return 1.5 * edgeLength();
    }

    /** Area of one cell in square metres, {@code w * w * sqrt(3) / 2}. */
    public double cellArea() {
        return widthMeters * widthMeters * Math.sqrt(3.0) / 2.0;
    }
}
