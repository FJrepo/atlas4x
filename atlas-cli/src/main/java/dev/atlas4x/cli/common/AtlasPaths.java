package dev.atlas4x.cli.common;

import java.nio.file.Files;
import java.nio.file.Path;

/**
 * Directory layout used by the data pipeline.
 *
 * <ul>
 *   <li>{@code root}: repository (worktree) root, holds {@code sources.yaml} and {@code worlds/};</li>
 *   <li>{@code cacheDir}: shared raw cache ({@code $ATLAS_CACHE_DIR}, default {@code ~/.cache/atlas4x});
 *       raw downloads live in {@code raw/<source>/<asset>/<file>};</li>
 *   <li>{@code dataDir}: git-ignored derived data ({@code $ATLAS_DATA_DIR}, default {@code <root>/data}).</li>
 * </ul>
 */
public record AtlasPaths(Path root, Path cacheDir, Path dataDir) {

    /** Resolves the layout from an explicit root, {@code $ATLAS_ROOT}, or the nearest parent with sources.yaml. */
    public static AtlasPaths resolve(Path rootOverride) {
        Path root = rootOverride;
        if (root == null) {
            String env = System.getenv("ATLAS_ROOT");
            root = env != null && !env.isBlank() ? Path.of(env) : findRoot(Path.of("").toAbsolutePath());
        }
        root = root.toAbsolutePath().normalize();
        if (!Files.isRegularFile(root.resolve("sources.yaml"))) {
            throw new IllegalStateException("No sources.yaml in " + root
                    + " (run from the repository root, set ATLAS_ROOT or pass --root)");
        }
        String cacheEnv = System.getenv("ATLAS_CACHE_DIR");
        Path cache = cacheEnv != null && !cacheEnv.isBlank() ? Path.of(cacheEnv)
                : Path.of(System.getProperty("user.home"), ".cache", "atlas4x");
        String dataEnv = System.getenv("ATLAS_DATA_DIR");
        Path data = dataEnv != null && !dataEnv.isBlank() ? Path.of(dataEnv) : root.resolve("data");
        return new AtlasPaths(root, cache.toAbsolutePath().normalize(), data.toAbsolutePath().normalize());
    }

    private static Path findRoot(Path start) {
        for (Path p = start; p != null; p = p.getParent()) {
            if (Files.isRegularFile(p.resolve("sources.yaml")) && Files.isDirectory(p.resolve("worlds"))) {
                return p;
            }
        }
        return start;
    }

    public Path registryFile() {
        return root.resolve("sources.yaml");
    }

    /** {@code worlds/<id>.yaml}; the id is validated ({@link SafeNames#worldId}) before any file is opened. */
    public Path worldFile(String worldId) {
        return SafeNames.within(root.resolve("worlds"), SafeNames.worldId(worldId) + ".yaml");
    }

    public Path lockFile(String worldId) {
        return SafeNames.within(root.resolve("worlds"), SafeNames.worldId(worldId) + ".lock.json");
    }

    public Path rawDir() {
        return cacheDir.resolve("raw");
    }

    /**
     * {@code <cache>/raw/<source>/<asset>/<file>}: source and asset must be ids and file a safe basename
     * ({@link SafeNames}), and the result stays inside the raw cache.
     */
    public Path rawFile(String source, String asset, String file) {
        return SafeNames.within(rawDir(), SafeNames.id(source, "source id"), SafeNames.id(asset, "asset id"),
                SafeNames.basename(file));
    }

    public Path stagingDir(String worldId) {
        return SafeNames.within(dataDir.resolve("staging"), SafeNames.worldId(worldId));
    }
}
