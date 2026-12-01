package dev.atlas4x.cli.stage;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;

/**
 * Runs the pinned GDAL / osmium / psql tools through the repository wrappers ({@code scripts/gdal.sh},
 * {@code scripts/osmium.sh}, {@code scripts/psql.sh}), so image versions come from docker/compose.yml only.
 * Paths passed to the tools must lie in the worktree, {@code data/} or the raw cache (mounted at host paths).
 * {@code PG:} in GDAL connects to the database named by {@code ATLAS_DB_NAME}, which is set to the database of
 * the JDBC URL so Java and GDAL always write to the same database.
 */
public final class Tools {

    private final Path root;
    private final String dbName;
    private final Consumer<String> log;

    public Tools(Path root, String dbName, Consumer<String> log) {
        this.root = root;
        this.dbName = dbName;
        this.log = log;
    }

    public String dbName() {
        return dbName;
    }

    /** Runs a GDAL command (e.g. "ogr2ogr", ...). Returns stdout. */
    public String gdal(List<String> args) throws IOException, InterruptedException {
        return run("gdal.sh", args);
    }

    public String gdal(String... args) throws IOException, InterruptedException {
        return gdal(List.of(args));
    }

    public String osmium(List<String> args) throws IOException, InterruptedException {
        return run("osmium.sh", args);
    }

    public String osmium(String... args) throws IOException, InterruptedException {
        return osmium(List.of(args));
    }

    private String run(String script, List<String> args) throws IOException, InterruptedException {
        List<String> cmd = new ArrayList<>();
        cmd.add(root.resolve("scripts").resolve(script).toString());
        cmd.addAll(args);
        log.accept("  $ " + script + " " + abbreviate(String.join(" ", args)));
        ProcessBuilder pb = new ProcessBuilder(cmd).directory(root.toFile());
        pb.environment().put("ATLAS_DB_NAME", dbName);
        pb.redirectInput(ProcessBuilder.Redirect.from(new File("/dev/null")));
        Path out = Files.createTempFile("atlas-tool-", ".out");
        Path err = Files.createTempFile("atlas-tool-", ".err");
        try {
            pb.redirectOutput(out.toFile());
            pb.redirectError(err.toFile());
            int code = pb.start().waitFor();
            String stdout = Files.readString(out, StandardCharsets.UTF_8);
            String stderr = Files.readString(err, StandardCharsets.UTF_8);
            if (code != 0) {
                throw new IOException(script + " " + abbreviate(String.join(" ", args)) + " failed with exit code "
                        + code + ":\n" + tail(stderr.isBlank() ? stdout : stderr, 3000));
            }
            String warnings = stderr.lines().filter(l -> l.contains("ERROR") || l.contains("Warning")
                    || l.contains("WARNING")).limit(5).reduce((a, b) -> a + "\n" + b).orElse("");
            if (!warnings.isBlank()) {
                log.accept("    " + warnings.replace("\n", "\n    "));
            }
            return stdout;
        } finally {
            Files.deleteIfExists(out);
            Files.deleteIfExists(err);
        }
    }

    private static String abbreviate(String s) {
        return s.length() > 400 ? s.substring(0, 400) + " …" : s;
    }

    private static String tail(String s, int max) {
        return s.length() > max ? "…" + s.substring(s.length() - max) : s;
    }

    /** Database name of a JDBC URL ({@code jdbc:postgresql://host:port/db?params}). */
    public static String dbNameOf(String jdbcUrl) {
        String s = jdbcUrl;
        int q = s.indexOf('?');
        if (q >= 0) {
            s = s.substring(0, q);
        }
        String db = s.substring(s.lastIndexOf('/') + 1);
        if (!db.matches("[a-z0-9_]+")) {
            throw new IllegalArgumentException("Unexpected database name in " + jdbcUrl);
        }
        return db;
    }
}
