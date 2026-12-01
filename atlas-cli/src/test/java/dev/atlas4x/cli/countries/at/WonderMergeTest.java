package dev.atlas4x.cli.countries.at;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

import dev.atlas4x.cli.release.Model.Label;
import dev.atlas4x.cli.release.WonderFeature;
import dev.atlas4x.cli.release.WonderFeature.Site;
import java.util.List;
import org.junit.jupiter.api.Test;

/** A curated landmark that is already a statistical wonder appears once, as the statistical wonder. */
class WonderMergeTest {
    private static WonderFeature wonder(String id, String kind, String qid, Label reason) {
        Label name = new Label(id, id);
        return new WonderFeature(id, kind, name, null, reason, List.of("wikidata"),
                List.of(new Site(id, qid, name, 0, 0, 0, List.of())));
    }

    @Test
    void curatedDuplicateOfAStatisticalWonderIsMergedAndKeepsItsReason() {
        Label reason = new Label("Gipfel", "Summit");
        var merged = WonderFacts.mergeCurated(
                List.of(wonder("highest-peak", "peak", "Q3388", null)),
                List.of(wonder("curated-grossglockner", "curated", "Q3388", reason),
                        wonder("curated-erzberg", "curated", "Q694596", reason)));
        assertEquals(List.of("highest-peak", "curated-erzberg"), merged.stream().map(WonderFeature::id).toList());
        assertEquals(reason, merged.getFirst().reason());
    }

    @Test
    void theDemCellIsNotAPlaceAndNeverAbsorbsACuratedPeak() {
        var merged = WonderFacts.mergeCurated(
                List.of(wonder("highest-dem-cell", "peak", "Q694570", null)),
                List.of(wonder("curated-wildspitze", "curated", "Q694570", new Label("a", "b"))));
        assertEquals(2, merged.size());
        assertNull(merged.getFirst().reason());
    }
}
