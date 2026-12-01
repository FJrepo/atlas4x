package dev.atlas4x.cli.release;

import dev.atlas4x.cli.common.SafeNames;
import dev.atlas4x.cli.facts.FactsSchema;
import java.math.BigInteger;
import java.util.regex.Pattern;
import tools.jackson.databind.JsonNode;

/** The published release id and its corresponding manifest fields. */
public record ReleaseId(String facts, String edition, BigInteger revision, boolean publicRelease) {

    private static final String FACTS = "[a-z0-9-]+-[0-9]+\\.[0-9]+";
    private static final Pattern FACTS_PATTERN = Pattern.compile(FACTS);
    private static final Pattern ID = Pattern.compile(
            "(" + FACTS + ")\\+(facts|rules-[0-9]+\\.[0-9]+\\.[0-9]+)"
                    + "(?:\\.r([1-9][0-9]*))?(-public)?");

    public static boolean isFactsId(String id) {
        return id != null && FACTS_PATTERN.matcher(id).matches();
    }

    public static ReleaseId parse(String id) {
        var match = ID.matcher(SafeNames.basename(id));
        if (!match.matches() || "1".equals(match.group(3))) {
            throw new IllegalArgumentException("invalid release id " + id
                    + " (expected <factsId>+<edition>[.r<N>][-public], N >= 2)");
        }
        return new ReleaseId(match.group(1), match.group(2),
                match.group(3) == null ? BigInteger.ONE : new BigInteger(match.group(3)), match.group(4) != null);
    }

    public static ReleaseId fromManifest(JsonNode manifest) {
        String id = manifest.path("releaseId").asString("");
        ReleaseId parsed = parse(id);
        JsonNode field = manifest.get("releaseRevision");
        boolean first = BigInteger.ONE.equals(parsed.revision());
        if (first ? field != null
                : field == null || !field.isIntegralNumber() || !parsed.revision().equals(field.bigIntegerValue())) {
            throw new IllegalArgumentException("manifest.releaseRevision must "
                    + (first ? "be absent for " + id : "be the integer " + parsed.revision() + " for " + id));
        }
        if (manifest.has("facts") && !parsed.facts().equals(manifest.path("facts").asString())) {
            throw new IllegalArgumentException("manifest.facts disagrees with " + id);
        }
        String ruleset = parsed.rulesEdition() ? parsed.edition() : FactsSchema.FACTS_ONLY_RULESET;
        if (manifest.has("ruleset") && !ruleset.equals(manifest.path("ruleset").asString())) {
            throw new IllegalArgumentException("manifest.ruleset disagrees with " + id);
        }
        String audience = parsed.publicRelease() ? "public" : "local";
        if (!audience.equals(manifest.path("audience").asString("local"))) {
            throw new IllegalArgumentException("manifest.audience disagrees with " + id);
        }
        return parsed;
    }

    public boolean rulesEdition() {
        return !"facts".equals(edition);
    }

    @Override
    public String toString() {
        return facts + "+" + edition + (BigInteger.ONE.equals(revision) ? "" : ".r" + revision)
                + (publicRelease ? "-public" : "");
    }
}
