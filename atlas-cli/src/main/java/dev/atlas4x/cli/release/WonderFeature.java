package dev.atlas4x.cli.release;

import dev.atlas4x.cli.release.Model.Label;
import java.math.BigDecimal;
import java.util.List;

/** A national superlative, park, UNESCO property or curated landmark in a facts edition. */
public record WonderFeature(String id, String kind, Label name, Statistic statistic, Label reason,
        List<String> sources, List<Site> sites) {
    public static final String FILE = "tiles/wonder-features.json";

    public record Statistic(Label name, BigDecimal value, String unit, Label method, Label resolution) {
    }

    public record Site(String id, String qid, Label name, int tile, double x, double y, List<String> municipalities) {
    }
}
