package dev.atlas4x.cli.release;

import dev.atlas4x.cli.release.Model.Label;

/** Point associated with a validated World Heritage property or serial component. */
public record UnescoFeature(String id, String qid, int tile, Label name, double x, double y) {
    public static final String FILE = "tiles/unesco-features.json";
}
