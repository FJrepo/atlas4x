package dev.atlas4x.cli.facts;

/** Shared metric identifiers. */
public final class EnvironmentMetrics {

    public static final String PARKS = "protected.nationalpark";
    public static final String NATURA_2000 = "protected.natura2000";
    public static final String TEMPERATURE = "climate.temperature";
    public static final String PRECIPITATION = "climate.precipitation";
    public static final String SUNSHINE = "climate.sunshine";

    public static boolean isProtectedAreaShare(String id) {
        return PARKS.equals(id) || NATURA_2000.equals(id);
    }

    private EnvironmentMetrics() {
    }
}
