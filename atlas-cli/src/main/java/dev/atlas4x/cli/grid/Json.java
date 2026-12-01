package dev.atlas4x.cli.grid;

/**
 * Minimal deterministic JSON formatting helpers for the grid exports. Doubles are written with
 * {@link Double#toString(double)}, which on Java 19+ yields the shortest decimal that round-trips to the same double
 * (e.g. {@code 5000.0}, {@code 4284628.4956}, {@code 1.0E-6}). Strings written here are ASCII identifiers only.
 */
final class Json {

    private Json() {
    }

    static String num(double d) {
        if (!Double.isFinite(d)) {
            throw new IllegalArgumentException("JSON cannot encode " + d);
        }
        if (d == 0.0) {
            return "0.0"; // normalise -0.0
        }
        return Double.toString(d);
    }

    static String str(String s) {
        StringBuilder b = new StringBuilder(s.length() + 2).append('"');
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '"' || c == '\\') {
                b.append('\\').append(c);
            } else if (c < 0x20 || c > 0x7e) {
                b.append(String.format("\\u%04x", (int) c));
            } else {
                b.append(c);
            }
        }
        return b.append('"').toString();
    }
}
