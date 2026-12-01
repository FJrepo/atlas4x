package dev.atlas4x.cli.publish;

import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.common.Mappers;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeMap;
import tools.jackson.databind.JsonNode;

/**
 * The committed facts registry {@code worlds/facts-registry.json}: the persistent identity history of facts ids. Each
 * entry binds one facts id to one world and one facts digest ({@link FactsDigest}); a retired id is never published
 * again. It does not depend on what is in a releases directory, so a fresh build and an upgrade of an existing
 * {@code data/releases/} make the same decision.
 *
 * <pre>
 * { "schemaVersion": 1,
 *   "entries": [ { "factsId": "fixture-2026.1", "world": "fixture", "digest": "sha256:…", "status": "active",
 *                  "note": "…" }, … ] }
 * </pre>
 * Entries sorted by {@code factsId}, no timestamps; {@code digest} may be null only for a retired id whose data state
 * is unknown; {@code note} may be null.
 */
public final class FactsRegistry {

    public static final String FILE = "facts-registry.json";
    public static final String ACTIVE = "active";
    public static final String RETIRED = "retired";
    static final Set<String> STATUSES = Set.of(ACTIVE, RETIRED);

    /** One facts id. */
    public record Entry(String factsId, String world, String digest, String status, String note) {
    }

    /** The publish (or verify) decision for a facts id and digest. */
    public enum Decision {
        /** Registered as active with this digest. */
        OK,
        /** Not in the registry. */
        UNREGISTERED,
        /** Registered as retired. */
        RETIRED,
        /** Registered with another digest. */
        OTHER_DIGEST,
        /** Registered for another world. */
        OTHER_WORLD
    }

    /** A publish refused because of the facts identity (exit code 3). */
    public static final class Refused extends IOException {
        private final Decision decision;

        public Refused(Decision decision, String message) {
            super(message);
            this.decision = decision;
        }

        public Decision decision() {
            return decision;
        }
    }

    private final Map<String, Entry> entries;

    private FactsRegistry(Map<String, Entry> entries) {
        this.entries = entries;
    }

    /** {@code <repository root>/worlds/facts-registry.json}. */
    public static Path file(Path repositoryRoot) {
        return repositoryRoot.resolve("worlds").resolve(FILE);
    }

    /** An empty registry. */
    public static FactsRegistry empty() {
        return new FactsRegistry(new TreeMap<>());
    }

    /** Reads and validates a registry file; a missing file is an empty registry. */
    public static FactsRegistry load(Path file) throws IOException {
        if (!Files.exists(file)) {
            return empty();
        }
        JsonNode root;
        try {
            root = Mappers.JSON.readTree(Files.readString(file));
        } catch (tools.jackson.core.JacksonException e) {
            throw new IOException(file + ": " + e.getOriginalMessage(), e);
        }
        if (root.path("schemaVersion").asInt(0) != 1 || !root.path("entries").isArray()) {
            throw new IOException(file + ": needs schemaVersion 1 and an entries array");
        }
        Map<String, Entry> m = new TreeMap<>();
        List<String> errors = new ArrayList<>();
        for (JsonNode e : root.path("entries")) {
            Entry x = new Entry(text(e, "factsId"), text(e, "world"), text(e, "digest"), text(e, "status"),
                    text(e, "note"));
            String err = validate(x);
            if (err != null) {
                errors.add(err);
            } else if (m.put(x.factsId(), x) != null) {
                errors.add("facts id " + x.factsId() + " is listed twice");
            }
        }
        if (!errors.isEmpty()) {
            throw new IOException(file + ": " + String.join("; ", errors));
        }
        return new FactsRegistry(m);
    }

    static String validate(Entry e) {
        if (e.factsId() == null || !e.factsId().matches("[a-z0-9][a-z0-9.-]{0,127}")) {
            return "bad factsId " + e.factsId();
        }
        if (e.world() == null || !e.world().matches("[a-z0-9][a-z0-9-]{0,63}")) {
            return e.factsId() + ": bad world " + e.world();
        }
        if (!STATUSES.contains(e.status())) {
            return e.factsId() + ": status must be active or retired, not " + e.status();
        }
        if (e.digest() != null && !e.digest().matches("sha256:[0-9a-f]{64}")) {
            return e.factsId() + ": digest must be sha256:<64 hex> or null";
        }
        if (e.digest() == null && ACTIVE.equals(e.status())) {
            return e.factsId() + ": an active facts id needs a digest";
        }
        return null;
    }

    private static String text(JsonNode n, String field) {
        JsonNode v = n.get(field);
        return v == null || v.isNull() ? null : v.asString();
    }

    public Optional<Entry> get(String factsId) {
        return Optional.ofNullable(entries.get(factsId));
    }

    public List<Entry> entries() {
        return List.copyOf(entries.values());
    }

    /** The decision for publishing (or verifying) facts id {@code factsId} of {@code world} with {@code digest}. */
    public Decision check(String factsId, String world, String digest) {
        Entry e = entries.get(factsId);
        if (e == null) {
            return Decision.UNREGISTERED;
        }
        if (RETIRED.equals(e.status())) {
            return Decision.RETIRED;
        }
        if (!e.world().equals(world)) {
            return Decision.OTHER_WORLD;
        }
        return e.digest().equals(digest) ? Decision.OK : Decision.OTHER_DIGEST;
    }

    /** A message for a decision other than {@link Decision#OK} ({@code file}: the registry file, for the text). */
    public String explain(Decision d, String factsId, String world, String digest, Path file) {
        Entry e = entries.get(factsId);
        String where = file == null ? FILE : file.toString();
        return switch (d) {
            case OK -> "facts id " + factsId + " is registered with this digest";
            case UNREGISTERED -> "facts id " + factsId + " is not registered in " + where + " (digest "
                    + digest + "). Publish once with --register to record it (then commit " + where
                    + "), or use the id registered for this data state.";
            case RETIRED -> "facts id " + factsId + " is retired in " + where
                    + (e.note() == null ? "" : " (" + e.note() + ")") + ". A new data state needs a new facts id: "
                    + "change release.facts in worlds/" + world + ".yaml and publish with --register.";
            case OTHER_WORLD -> "facts id " + factsId + " is registered for world " + e.world() + ", not " + world
                    + ".";
            case OTHER_DIGEST -> "facts id " + factsId + " is registered in " + where + " with digest "
                    + e.digest() + ", but this data state has " + digest + ". One facts id "
                    + "identifies one data state: give the new data state a new facts id (release.facts in worlds/"
                    + world + ".yaml) and publish with --register.";
        };
    }

    /** A copy with {@code entry} added (replacing nothing: the id must be new). */
    public FactsRegistry with(Entry entry) {
        String err = validate(entry);
        if (err != null) {
            throw new IllegalArgumentException(err);
        }
        if (entries.containsKey(entry.factsId())) {
            throw new IllegalArgumentException("facts id " + entry.factsId() + " is already registered");
        }
        Map<String, Entry> m = new TreeMap<>(entries);
        m.put(entry.factsId(), entry);
        return new FactsRegistry(m);
    }

    /** The file text: deterministic, entries sorted by facts id, no timestamps. */
    public String toJson() {
        List<Map<String, Object>> list = new ArrayList<>();
        for (Entry e : entries.values()) {
            Map<String, Object> o = new LinkedHashMap<>();
            o.put("factsId", e.factsId());
            o.put("world", e.world());
            o.put("digest", e.digest());
            o.put("status", e.status());
            o.put("note", e.note());
            list.add(o);
        }
        Map<String, Object> root = new LinkedHashMap<>();
        root.put("schemaVersion", 1);
        root.put("entries", list);
        return JsonText.write(root);
    }

    /** Writes the registry atomically. */
    public void save(Path file) throws IOException {
        Files2.writeAtomic(file, toJson());
    }
}
