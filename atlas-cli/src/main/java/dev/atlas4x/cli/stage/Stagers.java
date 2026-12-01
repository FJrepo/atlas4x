package dev.atlas4x.cli.stage;

import dev.atlas4x.cli.country.CountryModule;
import dev.atlas4x.cli.country.CountryModules;
import dev.atlas4x.cli.stage.sources.CensusGridStager;
import dev.atlas4x.cli.stage.sources.DemStager;
import dev.atlas4x.cli.stage.sources.GdpStager;
import dev.atlas4x.cli.stage.sources.GhslStager;
import dev.atlas4x.cli.stage.sources.CountryFootprintStager;
import dev.atlas4x.cli.stage.sources.OsmStager;
import dev.atlas4x.cli.stage.sources.WikidataStager;
import java.util.List;

/**
 * All stagers in run order: boundaries first, because the table stagers check their joins against the staged
 * boundaries. Country-specific stagers are supplied by their modules (see docs/pipeline.md).
 */
public final class Stagers {

    public static final List<SourceStager> ALL = ordered();

    private static List<SourceStager> ordered() {
        var stagers = new java.util.LinkedHashMap<String, SourceStager>();
        List<SourceStager> national = CountryModules.all().stream().flatMap(c -> c.stagers().stream()).toList();
        var boundaries = CountryModules.all().stream().map(CountryModule::boundarySource).collect(
                java.util.stream.Collectors.toSet());
        national.stream().filter(s -> boundaries.contains(s.source())).forEach(s -> register(stagers, s));
        CountryFootprintStager.PROVIDERS.forEach(stager -> register(stagers, stager));
        national.stream().filter(s -> !boundaries.contains(s.source())).forEach(s -> register(stagers, s));
        List.<SourceStager>of(new GdpStager(), new DemStager(), new GhslStager(), new CensusGridStager(),
                new OsmStager(), new WikidataStager()).forEach(s -> register(stagers, s));
        return List.copyOf(stagers.values());
    }

    private static void register(java.util.Map<String, SourceStager> stagers, SourceStager stager) {
        if (stagers.putIfAbsent(stager.source(), stager) != null) {
            throw new IllegalStateException("Duplicate stager for " + stager.source());
        }
    }

    private Stagers() {
    }
}
