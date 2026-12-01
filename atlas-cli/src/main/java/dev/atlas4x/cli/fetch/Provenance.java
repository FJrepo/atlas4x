package dev.atlas4x.cli.fetch;

import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.common.Mappers;
import java.io.IOException;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.Files;
import java.nio.file.Path;

/**
 * {@code <file>.provenance.json}, written next to each cached raw file: where and when it came from, its hash
 * and the licence it is held under. {@code fetchedAt} is null when an existing cache file was adopted.
 */
public record Provenance(int provenanceVersion, String source, String asset, String file, String url, String method,
        String request, String requestSha256, String fetchedAt, long size, String sha256, String etag,
        String lastModified, String contentType, String licence, String licenceUrl, String userAgent) {

    public static final int VERSION = 1;

    public static Path pathFor(Path rawFile) {
        return rawFile.resolveSibling(rawFile.getFileName() + ".provenance.json");
    }

    public static Provenance read(Path rawFile) throws IOException {
        Path p = pathFor(rawFile);
        if (!Files.isRegularFile(p)) {
            return null;
        }
        return Mappers.JSON.readValue(Files.readString(p), Provenance.class);
    }

    public void write(Path rawFile) throws IOException {
        Files2.writeAtomic(pathFor(rawFile), Mappers.toJson(this));
    }

    /** Installs a complete sidecar only if another fetch has not already supplied one. */
    boolean writeIfAbsent(Path rawFile) throws IOException {
        Path sidecar = pathFor(rawFile);
        Path temp = Files.createTempFile(sidecar.getParent(), ".provenance-", ".tmp");
        try {
            Files.writeString(temp, Mappers.toJson(this));
            Files.createLink(sidecar, temp);
            return true;
        } catch (FileAlreadyExistsException e) {
            return false;
        } finally {
            Files.delete(temp);
        }
    }
}
