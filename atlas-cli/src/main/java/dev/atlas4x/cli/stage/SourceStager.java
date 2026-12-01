package dev.atlas4x.cli.stage;

import dev.atlas4x.cli.world.World;
import java.util.List;

/**
 * Stages one registry source into its own schema {@code stg_<id>} (already reset by the caller) and/or rasters
 * under {@code data/staging/<world>/}. Implementations read pinned raw files only (offline).
 */
public interface SourceStager {

    /** Registry source id. */
    String source();

    /** Bump when this stager or a resource it uses can change its outputs. */
    default int stageVersion() {
        return 1;
    }

    /** Sources read at stage time, including optional validation inputs. */
    default List<String> upstreamSources(World world) {
        return List.of();
    }

    /** Durable outputs such as a GDAL VRT may reference the verified inputs. */
    default boolean retainsRawInputs() {
        return false;
    }

    void stage(StageContext ctx, SourceReport report) throws Exception;
}
