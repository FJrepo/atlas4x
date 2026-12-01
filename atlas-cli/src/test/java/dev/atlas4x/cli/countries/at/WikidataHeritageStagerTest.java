package dev.atlas4x.cli.countries.at;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

class WikidataHeritageStagerTest {
    @Test
    void repairsTheCorruptedGermanLabelInThePinnedBinding() {
        assertEquals("Mondsee–See", WikidataHeritageStager.germanLabel("1363-061", "Q29583952", "Mondseeâ€“See"));
        assertEquals("Mondsee–See", WikidataHeritageStager.germanLabel("1363-061", "Q29583952", "Mondsee–See"));
        assertEquals("Bürs", WikidataHeritageStager.germanLabel("1363-061", "Q29583952", "Bürs"));
        assertEquals("Mondseeâ€“See", WikidataHeritageStager.germanLabel("1363-060", "Q29583952", "Mondseeâ€“See"));
    }
}
