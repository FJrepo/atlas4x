package dev.atlas4x.cli.common;

import dev.atlas4x.cli.registry.Registry;
import dev.atlas4x.cli.world.World;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Set;
import java.util.TreeSet;

/** Paths + registry (+ world) loaded together, as every pipeline command needs them. */
public record Workspace(AtlasPaths paths, Registry registry, World world) {

    public static Workspace load(Path rootOverride, String worldId) throws IOException {
        AtlasPaths paths = AtlasPaths.resolve(rootOverride);
        if (worldId != null) {
            SafeNames.worldId(worldId); // before anything is opened
        }
        Registry registry = Registry.load(paths.registryFile());
        World world = worldId == null ? null : World.load(paths.worldFile(worldId), registry);
        if (world != null && !world.id().equals(worldId)) {
            throw new IOException(paths.worldFile(worldId) + " declares id '" + world.id() + "'");
        }
        return new Workspace(paths, registry, world);
    }

    /** Credentials configured in the environment (names as used by {@code requiresCredential}). */
    /**
     * Null if the world has its own inputs, else the message for {@code atlas fetch/stage}: a world with
     * {@code stagingWorld} reconciles the staged data of that world.
     */
    public String sharedStagingMessage(String command) {
        if (world == null || world.stagingWorld() == null) {
            return null;
        }
        return "World " + world.id() + " reuses the staged data of world " + world.stagingWorld()
                + " (stagingWorld): run atlas " + command + " --world " + world.stagingWorld();
    }

    public static Set<String> configuredCredentials() {
        Set<String> creds = new TreeSet<>();
        String clms = System.getenv("ATLAS_CLMS_SERVICE_KEY");
        if (clms != null && !clms.isBlank() && Files.isRegularFile(Path.of(clms))) {
            creds.add("clms");
        }
        return creds;
    }
}
