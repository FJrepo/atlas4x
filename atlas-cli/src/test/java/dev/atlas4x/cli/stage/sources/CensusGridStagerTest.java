package dev.atlas4x.cli.stage.sources;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import org.junit.jupiter.api.Test;

/** The census CSV header is validated against the expected schema before it becomes DDL. */
class CensusGridStagerTest {

    static final String HEADER = "GRD_ID,T,M,F,Y_LT15,Y_1564,Y_GE65,EMP,NAT,EU_OTH,OTH,SAME,CHG_IN,CHG_OUT,"
            + "LAND_SURFACE,POPULATED,CNTR_ID";

    @Test
    void theV3HeaderIsAccepted() {
        assertEquals(CensusGridStager.COLUMNS, CensusGridStager.columns(HEADER));
        assertEquals(CensusGridStager.COLUMNS, CensusGridStager.columns("﻿" + HEADER + "\r"));
    }

    @Test
    void unexpectedHeadersAreRejectedBeforeAnyDdl() {
        for (String bad : List.of(
                HEADER.replace("T,M", "T text); DROP TABLE meta.stage_run; --,M"), // injection attempt
                HEADER.replace(",CNTR_ID", ",CNTR_ID,EXTRA"), // unknown column
                HEADER.replace(",CNTR_ID", ""), // missing column
                HEADER.replace(",M,", ",T,"), // duplicate
                "T," + HEADER.replace(",T,", ","), // GRD_ID not first
                HEADER.replace("EU_OTH", "EU-OTH"), // not an identifier
                "")) {
            IllegalStateException e = assertThrows(IllegalStateException.class, () -> CensusGridStager.columns(bad),
                    bad);
            assertTrue(e.getMessage().contains("census CSV"), e.getMessage());
        }
        assertThrows(IllegalStateException.class, () -> CensusGridStager.columns(null));
    }
}
