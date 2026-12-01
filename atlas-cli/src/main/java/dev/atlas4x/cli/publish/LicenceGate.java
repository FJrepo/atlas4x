package dev.atlas4x.cli.publish;

import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.registry.Registry;
import dev.atlas4x.cli.release.Explorer;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.regex.Pattern;
import tools.jackson.databind.JsonNode;

/**
 * The licence gate of a {@code public} release (docs/pipeline.md#audience-and-licence-gate), run by
 * {@code atlas publish --audience public} before the release is installed and again by {@code atlas verify}. It reads
 * the release files ({@code manifest.json}, {@code metrics.json}, {@code credits.json}) and checks them against
 * {@code sources.yaml}; every input is a source listed in {@code manifest.inputs}, a metric's or Explorer column's {@code sources}, or {@code credits.json}.
 *
 * <ul>
 *   <li>the source is in the registry, audited ({@code audit.status: verified}) and not a GISCO administrative
 *       boundary product (see docs/pipeline.md#audience-and-licence-gate);</li>
 *   <li>{@code redistribution: no} → refused; missing → refused;</li>
 *   <li>its credit exists and carries the registry attribution verbatim ({@code {accessDate}} filled with a date),
 *       every {@code requiredNotices} entry verbatim in {@code notices}, and for {@code conditional} sources the
 *       registry change note or the legacy default in {@code changes};</li>
 *   <li>the manifest declares {@code "databaseLicence": "ODbL-1.0"} (the whole tile dataset
 *       is offered under the ODbL). Each {@code shareAlike: odbl} credit links the ODbL text; for OSM the credit links
 *       {@value #OSM_COPYRIGHT}.</li>
 * </ul>
 */
public final class LicenceGate {

    public static final String LOCAL = "local";
    public static final String PUBLIC = "public";
    public static final Set<String> AUDIENCES = Set.of(LOCAL, PUBLIC);

    /** Default for spatial sources and older releases without source-specific change notes. */
    public static final String CHANGES_NOTE = "Clipped, reprojected and aggregated by Atlas4X.";
    /** Database licence of a public release. */
    public static final String ODBL = "ODbL-1.0";
    public static final String ODBL_URL = "https://opendatacommons.org/licenses/odbl/";
    public static final String OSM_COPYRIGHT = "https://www.openstreetmap.org/copyright";
    static final String OSM = "osm";

    /**
     * GISCO administrative boundaries (NUTS, countries, LAU/communes, coastlines …: the {@code distribution/} tree of
     * gisco-services) carry non-transferable, non-commercial terms and are never inputs of a public release. The 2021
     * census grid ({@code gisco-services…/census/}) is a separate CC BY 4.0 product and allowed.
     */
    static final Pattern GISCO_BOUNDARIES = Pattern.compile("(?i)^https?://gisco-services\\.ec\\.europa\\.eu/distribution/.*");

    private static final Pattern DATE = Pattern.compile("\\d{4}-\\d{2}-\\d{2}|n\\.d\\.");

    private LicenceGate() {
    }

    /** Problems of a public release in {@code dir} (empty when it passes). */
    public static List<String> check(Path dir, Registry registry) throws IOException {
        JsonNode manifest = read(dir.resolve("manifest.json"));
        JsonNode credits = read(dir.resolve("credits.json"));
        JsonNode metrics = read(dir.resolve("metrics.json"));
        List<String> problems = new ArrayList<>();
        if (!PUBLIC.equals(manifest.path("audience").asString(""))) {
            problems.add("manifest.audience is '" + manifest.path("audience").asString("") + "', not public");
        }
        if (!ODBL.equals(manifest.path("databaseLicence").asString(""))) {
            problems.add("manifest.databaseLicence must be " + ODBL + " (public database licence)");
        }
        Set<String> inputs = new TreeSet<>();
        Map<String, Set<String>> assets = new HashMap<>();
        for (JsonNode in : manifest.path("inputs")) {
            inputs.add(in.path("source").asString());
            assets.computeIfAbsent(in.path("source").asString(), k -> new TreeSet<>()).add(in.path("asset").asString());
        }
        for (JsonNode m : metrics) {
            m.path("sources").forEach(s -> inputs.add(s.asString()));
        }
        if (manifest.path("files").has(Explorer.CATALOG)) {
            JsonNode explorer = read(dir.resolve(Explorer.CATALOG));
            for (JsonNode column : explorer.path("columns")) {
                column.path("sources").forEach(s -> inputs.add(s.asString()));
            }
        }
        Map<String, JsonNode> credit = new HashMap<>();
        for (JsonNode c : credits) {
            credit.put(c.path("source").asString(), c);
            inputs.add(c.path("source").asString());
        }
        for (String id : inputs) {
            var src = registry.source(id);
            if (src.isEmpty()) {
                problems.add(id + ": not in sources.yaml");
                continue;
            }
            Registry.Source s = src.get();
            if (s.id().startsWith("gisco") || s.download().stream().anyMatch(a -> a.url() != null
                    && GISCO_BOUNDARIES.matcher(a.url()).matches() && (!assets.containsKey(id)
                            || assets.get(id).contains(a.id())))) {
                problems.add(id + ": GISCO administrative boundaries are never inputs of a public release");
            }
            if (s.redistribution() == null) {
                problems.add(id + ": no redistribution status in sources.yaml");
            } else if ("no".equals(s.redistribution())) {
                problems.add(id + ": redistribution: no (" + s.name() + ")");
            }
            if (s.audit() == null || !"verified".equals(s.audit().status())) {
                problems.add(id + ": audit status is " + (s.audit() == null ? "missing" : s.audit().status())
                        + ", a public release needs verified");
            }
            JsonNode c = credit.get(id);
            if (c == null) {
                problems.add(id + ": no entry in credits.json");
                continue;
            }
            if (s.attribution() != null && !attributionMatches(s.attribution(), c.path("attribution").asString(""))) {
                problems.add(id + ": credit attribution differs from sources.yaml");
            }
            Set<String> notices = new TreeSet<>();
            c.path("notices").forEach(n -> notices.add(n.asString()));
            for (String n : s.requiredNoticesOrEmpty()) {
                if (!notices.contains(n)) {
                    problems.add(id + ": required notice missing in credits.json: \"" + abbreviate(n) + "\"");
                }
            }
            String changes = c.path("changes").asString("");
            if ("conditional".equals(s.redistribution()) && !changeNote(s).equals(changes)
                    && !CHANGES_NOTE.equals(changes)) {
                problems.add(id + ": change note \"" + changeNote(s) + "\" missing in credits.json");
            }
            if ("odbl".equals(s.shareAlike())) {
                boolean linked = c.path("licenceUrl").asString("").startsWith(ODBL_URL)
                        || notices.stream().anyMatch(n -> n.contains(ODBL_URL));
                if (!linked) {
                    problems.add(id + ": credit does not link the ODbL (" + ODBL_URL + "…)");
                }
                if (OSM.equals(id) && !OSM_COPYRIGHT.equals(c.path("url").asString(""))) {
                    problems.add(id + ": credit url must be " + OSM_COPYRIGHT);
                }
            }
        }
        return problems;
    }

    static String changeNote(Registry.Source source) {
        return source.changes() == null ? CHANGES_NOTE : source.changes();
    }

    /** The registry attribution with {@code {accessDate}} matching an ISO date or {@code n.d.}, trimmed. */
    static boolean attributionMatches(String template, String actual) {
        String t = template.trim();
        StringBuilder re = new StringBuilder();
        int i = 0;
        int k;
        while ((k = t.indexOf("{accessDate}", i)) >= 0) {
            re.append(Pattern.quote(t.substring(i, k))).append("(?:").append(DATE.pattern()).append(')');
            i = k + "{accessDate}".length();
        }
        re.append(Pattern.quote(t.substring(i)));
        return Pattern.compile(re.toString()).matcher(actual).matches();
    }

    private static String abbreviate(String s) {
        return s.length() > 60 ? s.substring(0, 57) + "…" : s;
    }

    private static JsonNode read(Path p) throws IOException {
        if (!Files.isRegularFile(p)) {
            throw new IOException("missing " + p.getFileName());
        }
        return Mappers.JSON.readTree(p.toFile());
    }
}
