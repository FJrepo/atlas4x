package dev.atlas4x.cli.fetch;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Expands the braced placeholders of registry URLs ({@code https://host/{tile}/{tile}.tif},
 * {@code ...?geo={nuts3}&time={year}}).
 *
 * <ul>
 *   <li>Path placeholders take a scalar, percent-encoded as a path segment.</li>
 *   <li>A query parameter whose whole value is one placeholder ({@code geo={nuts3}}) may take a list; it is
 *       repeated per element ({@code geo=AT341&geo=AT342}), as the Eurostat API expects.</li>
 *   <li>Every placeholder needs a value and every given parameter must be used.</li>
 * </ul>
 */
public final class UrlTemplate {

    private static final Pattern PLACEHOLDER = Pattern.compile("\\{([A-Za-z0-9_]+)}");

    private UrlTemplate() {
    }

    public static Set<String> placeholders(String template) {
        Set<String> names = new TreeSet<>();
        Matcher m = PLACEHOLDER.matcher(template);
        while (m.find()) {
            names.add(m.group(1));
        }
        return names;
    }

    public static String expand(String template, Map<String, Object> params) {
        Set<String> used = new HashSet<>();
        int q = template.indexOf('?');
        String path = q < 0 ? template : template.substring(0, q);
        String query = q < 0 ? null : template.substring(q + 1);

        StringBuilder out = new StringBuilder(replaceScalars(path, params, used, true));
        if (query != null) {
            List<String> pairs = new ArrayList<>();
            for (String pair : query.split("&", -1)) {
                int eq = pair.indexOf('=');
                Matcher whole = eq < 0 ? null : PLACEHOLDER.matcher(pair.substring(eq + 1));
                if (whole != null && whole.matches() && params.get(whole.group(1)) instanceof List<?> list) {
                    String key = pair.substring(0, eq);
                    if (list.isEmpty()) {
                        throw new IllegalArgumentException("Parameter '" + whole.group(1) + "' is an empty list");
                    }
                    used.add(whole.group(1));
                    for (Object v : list) {
                        pairs.add(key + "=" + encodeQuery(scalar(whole.group(1), v)));
                    }
                } else {
                    pairs.add(replaceScalars(pair, params, used, false));
                }
            }
            out.append('?').append(String.join("&", pairs));
        }
        Set<String> unused = new TreeSet<>(params.keySet());
        unused.removeAll(used);
        if (!unused.isEmpty()) {
            throw new IllegalArgumentException("Unused URL parameters " + unused + " for " + template);
        }
        return out.toString();
    }

    private static String replaceScalars(String part, Map<String, Object> params, Set<String> used, boolean path) {
        Matcher m = PLACEHOLDER.matcher(part);
        StringBuilder b = new StringBuilder();
        while (m.find()) {
            String name = m.group(1);
            if (!params.containsKey(name)) {
                throw new IllegalArgumentException("Missing URL parameter '" + name + "'");
            }
            Object v = params.get(name);
            if (v instanceof List<?>) {
                throw new IllegalArgumentException("Parameter '" + name
                        + "' is a list; lists are only allowed as a whole query parameter value");
            }
            used.add(name);
            String s = scalar(name, v);
            m.appendReplacement(b, Matcher.quoteReplacement(path ? encodePath(s) : encodeQuery(s)));
        }
        m.appendTail(b);
        return b.toString();
    }

    private static String scalar(String name, Object v) {
        if (v == null) {
            throw new IllegalArgumentException("Parameter '" + name + "' is null");
        }
        if (v instanceof Double d && d == Math.rint(d)) {
            return Long.toString(d.longValue());
        }
        return v.toString();
    }

    static String encodePath(String s) {
        StringBuilder b = new StringBuilder();
        for (byte by : s.getBytes(StandardCharsets.UTF_8)) {
            int c = by & 0xff;
            if (c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '.'
                    || c == '_' || c == '~') {
                b.append((char) c);
            } else {
                b.append('%').append(String.format("%02X", c));
            }
        }
        return b.toString();
    }

    static String encodeQuery(String s) {
        return URLEncoder.encode(s, StandardCharsets.UTF_8);
    }

    /** Last path segment of an expanded URL, percent-decoded. */
    public static String fileName(String url) {
        String path = url.contains("?") ? url.substring(0, url.indexOf('?')) : url;
        String seg = path.substring(path.lastIndexOf('/') + 1);
        return java.net.URLDecoder.decode(seg.replace("+", "%2B"), StandardCharsets.UTF_8);
    }
}
