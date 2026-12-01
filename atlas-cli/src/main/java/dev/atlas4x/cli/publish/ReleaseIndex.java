package dev.atlas4x.cli.publish;

import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.common.SafeNames;
import dev.atlas4x.cli.facts.FactsSchema;
import dev.atlas4x.cli.release.Model.Manifest;
import dev.atlas4x.cli.release.ReleaseFormatException;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import tools.jackson.databind.JsonNode;

/**
 * {@code data/releases/index.json} (release-format "Release index"): an array of {@code {id, title}}, newest first.
 * {@link #update} puts the just-published release first, keeps the other entries whose directory still exists (in
 * their order) and writes the file atomically (temporary file, fsync, rename) under the {@link ReleaseLock} of the
 * directory, so concurrent publishers cannot lose each other's entries. A missing or unreadable index is rebuilt.
 */
public final class ReleaseIndex {

    public static final String FILE = "index.json";

    private ReleaseIndex() {
    }

    /** Puts {@code releaseId} first (moving it if listed) and rewrites the index. */
    public static void update(Path releasesDir, String releaseId, Map<String, Object> title) throws IOException {
        write(releasesDir, releaseId, title, true);
    }

    /**
     * Adds {@code releaseId} first if it is not listed; an entry that is already listed keeps its place, so a no-op
     * republish does not reorder the index. Entries whose directory is gone are dropped.
     */
    public static void ensure(Path releasesDir, String releaseId, Map<String, Object> title) throws IOException {
        write(releasesDir, releaseId, title, false);
    }

    private static void write(Path releasesDir, String releaseId, Map<String, Object> title, boolean moveFirst)
            throws IOException {
        SafeNames.basename(releaseId);
        try (ReleaseLock lock = ReleaseLock.acquire(releasesDir)) {
            Path file = releasesDir.resolve(FILE);
            List<Map<String, Object>> old;
            try {
                old = read(file);
            } catch (IOException e) {
                try {
                    old = recover(releasesDir);
                    moveFirst = true;
                } catch (IOException | RuntimeException recovery) {
                    recovery.addSuppressed(e);
                    throw new IOException("Cannot recover " + file + ": " + recovery.getMessage(), recovery);
                }
            }
            boolean listed = old.stream().anyMatch(e -> releaseId.equals(e.get("id")));
            Map<String, Object> self = entry(releaseId, title);
            List<Map<String, Object>> entries = new ArrayList<>();
            if (moveFirst || !listed) {
                entries.add(self);
            }
            for (Map<String, Object> e : old) {
                String id = (String) e.get("id");
                if (id.equals(releaseId)) {
                    if (!moveFirst) {
                        entries.add(self);
                    }
                } else if (Files.isRegularFile(SafeNames.within(releasesDir, id, "manifest.json"))) {
                    entries.add(e);
                }
            }
            Path tmp = releasesDir.resolve("." + FILE + ".tmp-" + ProcessHandle.current().pid() + "-"
                    + Thread.currentThread().threadId());
            try {
                try (FileChannel ch = FileChannel.open(tmp, StandardOpenOption.CREATE, StandardOpenOption.WRITE,
                        StandardOpenOption.TRUNCATE_EXISTING)) {
                    ByteBuffer b = ByteBuffer.wrap(JsonText.write(entries).getBytes(StandardCharsets.UTF_8));
                    while (b.hasRemaining()) {
                        ch.write(b);
                    }
                    ch.force(true);
                }
                Files.move(tmp, file, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            } finally {
                Files.deleteIfExists(tmp);
            }
        }
    }

    /** True if {@code index.json} lists {@code releaseId}. */
    public static boolean lists(Path releasesDir, String releaseId) throws IOException {
        return read(releasesDir.resolve(FILE)).stream().anyMatch(e -> releaseId.equals(e.get("id")));
    }

    /** Entries of an existing index. A missing or malformed index must be recovered by the publisher. */
    static List<Map<String, Object>> read(Path file) throws IOException {
        List<Map<String, Object>> out = new ArrayList<>();
        if (!Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS)) {
            throw new IOException("missing or invalid release index " + file);
        }
        try {
            JsonNode n = Mappers.JSON.reader().with(tools.jackson.databind.DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
                    .readTree(Files.readString(file));
            if (!n.isArray() || n.isEmpty()) {
                throw new IOException(file + " must contain a non-empty array");
            }
            Set<String> seen = new HashSet<>();
            for (JsonNode e : n) {
                JsonNode idNode = e.path("id");
                String id = SafeNames.basename(idNode.isString() ? idNode.asString() : null);
                JsonNode labels = e.path("title");
                if (!seen.add(id) || !labels.isObject() || labels.isEmpty()
                        || labels.values().stream().anyMatch(v -> !v.isString() || v.asString().isBlank())) {
                    throw new IOException("invalid or duplicate release index entry " + id);
                }
                Map<String, Object> title = new LinkedHashMap<>();
                labels.properties().forEach(p -> title.put(p.getKey(), p.getValue().asString()));
                out.add(entry(id, title));
            }
        } catch (RuntimeException ex) {
            throw new IOException("invalid release index " + file, ex);
        }
        return out;
    }

    private record Installed(Map<String, Object> entry, java.nio.file.attribute.FileTime modified) {
    }

    private static List<Map<String, Object>> recover(Path dir) throws IOException {
        List<Installed> installed = new ArrayList<>();
        try (var children = Files.list(dir)) {
            for (Path child : children.sorted().toList()) {
                String id = child.getFileName().toString();
                if (id.startsWith(".") || !Files.isDirectory(child)) {
                    continue;
                }
                Path file = SafeNames.within(dir, SafeNames.basename(id), "manifest.json");
                if (Files.notExists(file)) {
                    continue;
                }
                try {
                    Manifest manifest = ReleaseInstaller.readIntact(child).manifest();
                    if (!id.equals(manifest.releaseId())) {
                        throw new IOException(file + " declares release " + manifest.releaseId() + ", expected " + id);
                    }
                    installed.add(new Installed(entry(id, recoveredTitle(manifest)), Files.getLastModifiedTime(file)));
                } catch (ReleaseFormatException e) {
                    throw new IOException("invalid installed release " + child + ": " + e.getMessage(), e);
                }
            }
        }
        // A lost index has no ordering history. Use manifest modification time, then the ID.
        installed.sort(Comparator.comparing(Installed::modified).reversed()
                .thenComparing(i -> (String) i.entry().get("id")));
        return installed.stream().map(Installed::entry).toList();
    }

    private static Map<String, Object> recoveredTitle(Manifest m) {
        String ruleset = m.ruleset();
        boolean factsOnly = ruleset == null || FactsSchema.FACTS_ONLY_RULESET.equals(ruleset);
        String de = factsOnly ? " · nur Fakten" : " · Regelwerk " + ruleset;
        String en = factsOnly ? " · facts only" : " · ruleset " + ruleset;
        if (LicenceGate.PUBLIC.equals(m.audience())) {
            de += " · öffentlich";
            en += " · public";
        }
        Map<String, Object> title = new LinkedHashMap<>();
        title.put("de", m.title().de() + de);
        title.put("en", m.title().en() + en);
        return title;
    }

    private static Map<String, Object> entry(String id, Map<String, Object> title) {
        Map<String, Object> entry = new LinkedHashMap<>();
        entry.put("id", id);
        entry.put("title", title);
        return entry;
    }
}
