package dev.atlas4x.cli.country;

import java.util.List;

/** Optional national municipal profile data, backed by reconciled distributions, median ages and population series. */
public record MunicipalProfile(String iso, String unitPrefix, String factsId, int municipalityCount,
        List<Topic> topics, Median median, Trend trend) {

    public record Band(String key, String de, String en) {
    }

    public record Topic(String id, String source, String period, String methodDe, String methodEn, List<Band> bands,
            boolean residentPopulation) {
        public String column(Band band, String unit) {
            return id + "." + band.key() + "." + unit;
        }
    }

    public record Median(String id, String source, String period, String methodDe, String methodEn) {
    }

    public record Trend(String file, String source, List<Integer> years) {
    }
}
