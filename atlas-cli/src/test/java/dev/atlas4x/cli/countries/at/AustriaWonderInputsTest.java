package dev.atlas4x.cli.countries.at;

import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.common.AtlasPaths;
import dev.atlas4x.cli.world.World;
import java.util.List;
import org.junit.jupiter.api.Test;

class AustriaWonderInputsTest {
    @Test
    void wondersRequireParksAndTheUnescoSnapshotBeforeReconciliation() throws Exception {
        World at = World.load(AtlasPaths.resolve(null).worldFile("at"));
        var austria = new Austria();
        assertTrue(austria.factSources(at, at).containsAll(List.of(NationalParksStager.SOURCE,
                WikidataHeritageStager.SOURCE, WonderFacts.WIKIDATA)));

        for (String missing : List.of(NationalParksStager.SOURCE, WikidataHeritageStager.SOURCE)) {
            var inputs = at.inputsOrEmpty().stream()
                    .filter(input -> !missing.equals(input.source()) && !BdaMonumentsStager.SOURCE.equals(input.source()))
                    .toList();
            World staging = new World(1, at.id(), at.name(), at.gridId(), at.bbox(), at.stagingHaloM(),
                    at.countries(), inputs);
            var error = assertThrows(IllegalStateException.class, () -> austria.factSources(at, staging));
            assertTrue(error.getMessage().contains("staging inputs for wonders"), error.getMessage());
            assertTrue(error.getMessage().contains(missing), error.getMessage());
        }
    }
}
