package dev.atlas4x.cli.registry;

import dev.atlas4x.cli.common.Mappers;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * The source registry ({@code sources.yaml}, schema v1). Only the fields the pipeline uses are modelled; the
 * descriptive rest of the file is ignored here (it is the audit record).
 */
public record Registry(int schemaVersion, String auditedOn, List<Source> sources) {

    private static final Pattern KEBAB = Pattern.compile("[a-z0-9]+(-[a-z0-9]+)*");

    public record Source(String id, String name, String owner, String tier, String landingUrl, List<Asset> download,
            Access access, Licence licence, String attribution, String redistribution, String shareAlike,
            String commercialUse, Audit audit, List<String> requiredNotices, String changes) {

        public Optional<Asset> asset(String assetId) {
            return download.stream().filter(a -> a.id().equals(assetId)).findFirst();
        }

        /** Legal notices that every release using this source must carry verbatim (empty if none). */
        public List<String> requiredNoticesOrEmpty() {
            return requiredNotices == null ? List.of() : requiredNotices;
        }
    }

    public record Asset(String id, String url, String method, List<String> files, String format, String crs,
            String approxSize, String vintage, String notes) {

        public List<String> filesOrEmpty() {
            return files == null ? List.of() : files;
        }
    }

    public record Access(String mode, String howToObtain) {
    }

    public record Licence(String name, String url) {
    }

    public record Audit(String status) {
    }

    public static Registry load(Path file) throws IOException {
        Registry r;
        try {
            r = Mappers.YAML_LENIENT.readValue(Files.readString(file), Registry.class);
        } catch (tools.jackson.core.JacksonException e) {
            throw new IOException("Cannot parse " + file + ": " + e.getOriginalMessage(), e);
        }
        List<String> errors = r.validate();
        if (!errors.isEmpty()) {
            throw new IOException("Invalid registry " + file + ":\n  " + String.join("\n  ", errors));
        }
        return r;
    }

    /** Structural checks the pipeline relies on. Returns a list of problems (empty when valid). */
    public List<String> validate() {
        List<String> errors = new ArrayList<>();
        if (schemaVersion != 1) {
            errors.add("schemaVersion must be 1, got " + schemaVersion);
        }
        if (sources == null || sources.isEmpty()) {
            errors.add("no sources");
            return errors;
        }
        Set<String> ids = new HashSet<>();
        for (Source s : sources) {
            if (s.id() == null || !KEBAB.matcher(s.id()).matches()) {
                errors.add("source id must be kebab-case: " + s.id());
                continue;
            }
            if (!ids.add(s.id())) {
                errors.add("duplicate source id: " + s.id());
            }
            if (s.licence() == null || s.licence().name() == null) {
                errors.add(s.id() + ": licence.name missing");
            }
            if (s.redistribution() != null && !Set.of("yes", "no", "conditional").contains(s.redistribution())) {
                errors.add(s.id() + ": redistribution must be yes, no or conditional");
            }
            if (s.changes() != null && s.changes().isBlank()) {
                errors.add(s.id() + ": empty changes note");
            }
            for (String n : s.requiredNoticesOrEmpty()) {
                if (n == null || n.isBlank()) {
                    errors.add(s.id() + ": empty entry in requiredNotices");
                }
            }
            if (s.access() == null || s.access().mode() == null) {
                errors.add(s.id() + ": access.mode missing");
            }
            if (s.download() == null || s.download().isEmpty()) {
                errors.add(s.id() + ": no download assets");
                continue;
            }
            Set<String> assetIds = new HashSet<>();
            for (Asset a : s.download()) {
                if (a.id() == null || a.url() == null) {
                    errors.add(s.id() + ": asset without id or url");
                } else if (!assetIds.add(a.id())) {
                    errors.add(s.id() + ": duplicate asset id " + a.id());
                }
            }
        }
        return errors;
    }

    public Optional<Source> source(String id) {
        return sources.stream().filter(s -> s.id().equals(id)).findFirst();
    }

    public Source require(String id) {
        return source(id).orElseThrow(() -> new IllegalArgumentException("Unknown source '" + id
                + "' (see sources.yaml)"));
    }
}
