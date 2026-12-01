package dev.atlas4x.cli.release;

import dev.atlas4x.cli.common.AtlasPaths;
import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.common.SafeNames;
import dev.atlas4x.cli.facts.FactsSchema;
import dev.atlas4x.cli.rules.Ruleset;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import tools.jackson.core.StreamReadFeature;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** Mutable metadata kept next to the immutable release directories. */
public final class ReleaseAliases {
    public static final String FILE = "aliases.json";
    public static final String RULESETS_FILE = ".release-rulesets.json";
    private static final JsonMapper SIDECAR = JsonMapper.builder()
            .enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION)
            .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
            .build();

    public record RulesetStamp(String sha256, boolean defaultRuleset) {
    }

    private ReleaseAliases() {
    }

    public static Map<String, String> read(Path releases) throws IOException {
        Map<String, String> aliases = new TreeMap<>();
        for (var entry : readObject(releases.resolve(FILE)).properties()) {
            String alias = entry.getKey();
            String world = alias.endsWith("-public") ? alias.substring(0, alias.length() - 7) : alias;
            try {
                SafeNames.worldId(world);
                String id = entry.getValue().asString("");
                ReleaseId.parse(id);
                aliases.put(alias, id);
            } catch (IllegalArgumentException e) {
                throw new IOException("invalid alias " + alias + ": " + e.getMessage(), e);
            }
        }
        return aliases;
    }

    /** The original rules hash and default-ruleset provenance, outside the byte-stable release tree. */
    public static Map<String, RulesetStamp> readRulesets(Path releases) throws IOException {
        Map<String, RulesetStamp> stamps = new TreeMap<>();
        for (var entry : readObject(releases.resolve(RULESETS_FILE)).properties()) {
            JsonNode value = entry.getValue();
            JsonNode hash = value.path("sha256");
            JsonNode isDefault = value.path("defaultRuleset");
            if (!hash.asString("").matches("[0-9a-f]{64}") || !isDefault.isBoolean()) {
                throw new IOException("invalid ruleset provenance for " + entry.getKey());
            }
            stamps.put(entry.getKey(), new RulesetStamp(hash.asString(), isDefault.asBoolean()));
        }
        return stamps;
    }

    private static JsonNode readObject(Path path) throws IOException {
        if (Files.notExists(path, LinkOption.NOFOLLOW_LINKS)) {
            return SIDECAR.createObjectNode();
        }
        if (!Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS)) {
            throw new IOException("invalid metadata file " + path);
        }
        try {
            JsonNode json = SIDECAR.readTree(Files.readString(path));
            if (json.isObject()) {
                return json;
            }
        } catch (RuntimeException e) {
            throw new IOException("invalid metadata file " + path + ": " + e.getMessage(), e);
        }
        throw new IOException(path + " must contain a JSON object");
    }

    /** Accept explicit paths as before. Resolve bare aliases and ids under the workspace release directory. */
    public static Path resolve(Path input, Path root) throws IOException {
        if (input.isAbsolute() || input.getParent() != null || Files.exists(input)) {
            return input;
        }
        Path releases;
        try {
            releases = FactsSchema.releasesDir(AtlasPaths.resolve(root));
        } catch (IllegalStateException e) {
            return input;
        }
        String name = input.toString();
        String id = read(releases).get(name);
        if (id != null) {
            return SafeNames.within(releases, id);
        }
        Path installed = SafeNames.within(releases, SafeNames.basename(name));
        return Files.isDirectory(installed) ? installed : input;
    }

    /** Verify the aliases beside an installed release, including historical default rules editions. */
    public static List<String> check(Path releases, AtlasPaths paths) throws IOException {
        Map<String, String> aliases = read(releases);
        List<String> errors = new ArrayList<>();
        if (aliases.isEmpty()) {
            return errors;
        }
        Map<String, RulesetStamp> stamps = readRulesets(releases);
        String currentDefault = null;
        for (var entry : aliases.entrySet()) {
            String alias = entry.getKey();
            String id = entry.getValue();
            try {
                Path file = SafeNames.within(releases, id, "manifest.json");
                JsonNode manifest = Mappers.JSON.readTree(file);
                ReleaseId release = ReleaseId.fromManifest(manifest);
                String world = SafeNames.worldId(manifest.path("world").asString(""));
                String expected = world + (release.publicRelease() ? "-public" : "");
                if (!id.equals(manifest.path("releaseId").asString()) || !alias.equals(expected)
                        || !release.rulesEdition() || !release.edition().equals(manifest.path("ruleset").asString())) {
                    throw new IllegalArgumentException("target must be a rules edition for " + alias);
                }
                RulesetStamp stamp = stamps.get(id);
                if (stamp == null && currentDefault == null) {
                    // A portable installation may contain only the public index and aliases.
                    currentDefault = Ruleset.load(paths, "default").id();
                }
                if (stamp == null ? !release.edition().equals(currentDefault) : !stamp.defaultRuleset()) {
                    throw new IllegalArgumentException("target must be built from rulesets/default");
                }
            } catch (IOException | RuntimeException e) {
                errors.add(alias + " → " + id + ": " + e.getMessage());
            }
        }
        return errors;
    }
}
