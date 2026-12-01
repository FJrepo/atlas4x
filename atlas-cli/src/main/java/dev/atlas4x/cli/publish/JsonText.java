package dev.atlas4x.cli.publish;

import java.math.BigDecimal;
import java.math.BigInteger;
import java.util.List;
import java.util.Map;

/**
 * Deterministic JSON for release files. Objects keep insertion order, one member per line (2-space indent); arrays
 * of scalars are written on one line (columnar files stay compact), other arrays one element per line. Numbers must
 * be {@link BigDecimal} (written as plain decimals without trailing zeros, so the caller fixes the precision),
 * {@link Integer}, {@link Long} or {@link BigInteger}; doubles are rejected so that no unrounded value slips in.
 */
public final class JsonText {

    private JsonText() {
    }

    public static String write(Object value) {
        StringBuilder b = new StringBuilder();
        write(b, value, 0);
        return b.append('\n').toString();
    }

    /** Fixed decimal number: half-up rounding happens in the caller, here only trailing zeros are dropped. */
    public static BigDecimal num(BigDecimal v) {
        BigDecimal s = v.stripTrailingZeros();
        return s.signum() == 0 ? BigDecimal.ZERO : s;
    }

    private static void write(StringBuilder b, Object v, int indent) {
        switch (v) {
            case null -> b.append("null");
            case String s -> string(b, s);
            case Boolean bo -> b.append(bo);
            case Integer i -> b.append(i);
            case Long l -> b.append(l);
            case BigInteger i -> b.append(i);
            case BigDecimal d -> b.append(num(d).toPlainString());
            case Map<?, ?> m -> object(b, m, indent);
            case List<?> l -> array(b, l, indent);
            default -> throw new IllegalArgumentException("Unsupported JSON value type " + v.getClass().getName()
                    + " (round doubles to BigDecimal first)");
        }
    }

    private static void object(StringBuilder b, Map<?, ?> m, int indent) {
        if (m.isEmpty()) {
            b.append("{}");
            return;
        }
        b.append("{\n");
        int i = 0;
        for (Map.Entry<?, ?> e : m.entrySet()) {
            pad(b, indent + 1);
            string(b, String.valueOf(e.getKey()));
            b.append(": ");
            write(b, e.getValue(), indent + 1);
            b.append(++i < m.size() ? ",\n" : "\n");
        }
        pad(b, indent);
        b.append('}');
    }

    private static void array(StringBuilder b, List<?> l, int indent) {
        if (l.isEmpty()) {
            b.append("[]");
            return;
        }
        boolean scalar = l.stream().allMatch(x -> !(x instanceof Map) && !(x instanceof List<?> sub && !flatNumbers(sub)));
        if (scalar) {
            b.append('[');
            for (int i = 0; i < l.size(); i++) {
                if (i > 0) {
                    b.append(", ");
                }
                write(b, l.get(i), indent);
            }
            b.append(']');
            return;
        }
        b.append("[\n");
        for (int i = 0; i < l.size(); i++) {
            pad(b, indent + 1);
            write(b, l.get(i), indent + 1);
            b.append(i + 1 < l.size() ? ",\n" : "\n");
        }
        pad(b, indent);
        b.append(']');
    }

    /** Small lists of scalars (coordinate pairs) count as scalars for inline layout. */
    private static boolean flatNumbers(List<?> l) {
        return l.size() <= 2 && l.stream().allMatch(x -> !(x instanceof Map) && !(x instanceof List));
    }

    private static void pad(StringBuilder b, int indent) {
        b.append("  ".repeat(indent));
    }

    private static void string(StringBuilder b, String s) {
        b.append('"');
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"' -> b.append("\\\"");
                case '\\' -> b.append("\\\\");
                case '\n' -> b.append("\\n");
                case '\r' -> b.append("\\r");
                case '\t' -> b.append("\\t");
                default -> {
                    if (c < 0x20) {
                        b.append(String.format("\\u%04x", (int) c));
                    } else {
                        b.append(c);
                    }
                }
            }
        }
        b.append('"');
    }
}
