package dev.atlas4x.cli.fetch;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.Test;

class UrlTemplateTest {

    @Test
    void expandsRepeatedPathPlaceholders() {
        assertEquals("https://h/Copernicus_DSM_COG_10_N46_00_E009_00_DEM/Copernicus_DSM_COG_10_N46_00_E009_00_DEM.tif",
                UrlTemplate.expand("https://h/{tile}/{tile}.tif", Map.of("tile", "Copernicus_DSM_COG_10_N46_00_E009_00_DEM")));
    }

    @Test
    void listParameterRepeatsQueryParameter() {
        String url = UrlTemplate.expand(
                "https://e/data/nama_10r_3gdp?lang=EN&freq=A&unit=MIO_EUR&geo={nuts3}&time={year}",
                Map.of("nuts3", List.of("AT334", "AT341", "AT342"), "year", "2023"));
        assertEquals("https://e/data/nama_10r_3gdp?lang=EN&freq=A&unit=MIO_EUR&geo=AT334&geo=AT341&geo=AT342&time=2023", url);
    }

    @Test
    void encodesValuesAndAllowsEmptySuffix() {
        assertEquals("https://h/a%20b/x.csv", UrlTemplate.expand("https://h/{p}/x{suffix}.csv", Map.of("p", "a b", "suffix", "")));
        assertEquals("https://h/q?x=a%26b", UrlTemplate.expand("https://h/q?x={v}", Map.of("v", "a&b")));
        assertEquals("https://h/E2020/t", UrlTemplate.expand("https://h/E{epoch}/t", Map.of("epoch", 2020.0)));
    }

    @Test
    void rejectsMissingUnusedAndMisplacedLists() {
        assertThrows(IllegalArgumentException.class, () -> UrlTemplate.expand("https://h/{a}", Map.of()));
        assertThrows(IllegalArgumentException.class, () -> UrlTemplate.expand("https://h/x", Map.of("a", "1")));
        assertThrows(IllegalArgumentException.class, () -> UrlTemplate.expand("https://h/{a}", Map.of("a", List.of("1"))));
        assertThrows(IllegalArgumentException.class, () -> UrlTemplate.expand("https://h/q?g={a}", Map.of("a", List.of())));
    }

    @Test
    void placeholdersAndFileName() {
        assertEquals(Set.of("epoch", "tile"), UrlTemplate.placeholders("https://h/E{epoch}/{tile}_{epoch}.zip"));
        assertEquals("VGD_Tirol_20260402.zip", UrlTemplate.fileName("https://h/shp/VGD_Tirol_20260402.zip"));
        assertEquals("nama_10r_3gdp", UrlTemplate.fileName("https://h/data/nama_10r_3gdp?geo=AT1"));
    }
}
