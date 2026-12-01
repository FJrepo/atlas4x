package dev.atlas4x.cli.reconcile;

import dev.atlas4x.cli.country.CountryModule;
import dev.atlas4x.cli.country.CountryModules;
import dev.atlas4x.cli.common.InputLineage;
import dev.atlas4x.cli.fetch.LockFile.Entry;
import dev.atlas4x.cli.stage.sources.CountryFootprintStager;
import dev.atlas4x.cli.world.World;
import dev.atlas4x.core.rules.TileFacts;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.stream.Stream;

/** Raw dependencies of the published facts layers, resolved against the staging generations leased by reconcile. */
public final class FactInputs {

    private final Map<String, List<Entry>> staged;
    private final Map<String, List<Entry>> layers = new TreeMap<>();

    private FactInputs(Map<String, List<Entry>> staged) {
        this.staged = staged;
    }

    static InputLineage record(ReconcileContext ctx, Map<String, List<Entry>> staged) {
        FactInputs inputs = new FactInputs(staged);
        inputs.layers(ctx.world());
        var layers = InputLineage.record(inputs.layers).layers();
        ctx.layerInputs().forEach((layer, entries) -> layers.merge(layer, entries, (a, b) ->
                Stream.concat(a.stream(), b.stream()).distinct()
                        .sorted(java.util.Comparator.comparing(InputLineage.Input::tuple)).toList()));
        return new InputLineage(layers);
    }

    private void layers(World world) {
        var boundaries = world.countries().stream().map(World.Country::boundarySource)
                .filter(java.util.Objects::nonNull).distinct().flatMap(source -> source(source).stream()).toList();
        var national = CountryModules.boundaries(world);
        var full = CountryModules.full(world);
        var adminSources = national.stream().flatMap(c -> c.adminSources().stream())
                .flatMap(id -> source(id).stream()).distinct().toList();
        var osm = source("osm");
        var dem = source("copernicus-dem-glo30");
        var built = asset("ghsl", "built-s");
        var nres = asset("ghsl", "built-s-nres");
        var ghslPop = asset("ghsl", "pop");
        var water = world.reconcile() != null && !world.reconcile().undeterminedWatersOrEmpty().isEmpty()
                ? osm : List.<Entry>of();
        var countryAreas = world.countries().stream().anyMatch(c -> CountryFootprintStager.supplies(c.boundarySource()))
                ? union(boundaries, water) : boundaries;
        var shares = union(countryAreas, water);
        var municipalPopulation = population(full);
        var footprints = CountryFootprintStager.PROVIDERS.stream().map(CountryFootprintStager::source)
                .map(this::source).filter(entries -> !entries.isEmpty()).findFirst().orElse(List.of());
        var census = Allocations.fogCountries(world).isEmpty() ? List.<Entry>of()
                : union(source("eurostat-geostat-2021"), footprints);
        var population = union(municipalPopulation, census, ghslPop, shares);
        var gdpCountries = full.stream().filter(c -> c.gdp().isPresent()).toList();
        var gdpSources = gdpCountries.stream().flatMap(c -> Stream.concat(
                Stream.of(c.gdp().orElseThrow().source(), c.boundarySource()), c.adminSources().stream()))
                .flatMap(id -> source(id).stream()).distinct().toList();
        var workplaces = world.gdpByWorkplace() ? gdpCountries.stream()
                .map(c -> c.gdp().orElseThrow().workplaceSource()).filter(java.util.Objects::nonNull)
                .flatMap(id -> asset(id, "ogd-csv").stream()).toList() : List.<Entry>of();
        var gdp = union(gdpSources, workplaces, population(gdpCountries), nres, ghslPop, shares);

        layer(shares, "tiles/index.json", "tiles/country-shares.json");
        layer(union(countryAreas, adminSources), "admin/units.json");
        layer(union(population, gdp), "tiles/fragments.json");
        metric(population, "pop.total", "pop.density");
        metric(gdp, "gdp.total");
        metric(built, "built.area", "built.share");
        metric(nres, "built.nres.area");
        metric(ghslPop, "ghsl.pop");
        metric(dem, "elev.mean", "elev.min", "elev.max", "elev.p10", "elev.p50", "elev.p90", "slope.mean",
                "slope.share.lt5", "slope.share.lt12", "slope.share.gt30", "lowland.share");
        metric(osm, "water.share", "glacier.share", "forest.share");
        layer(osm, "edges/crossings.json", "lines/rivers.json", "lines/roads-major.json", "lines/rail.json");
        layer(countryAreas, "lines/borders-country.json");
        var municipalityBorders = municipalityBorders(world);
        layer(municipalityBorders, "lines/borders-municipality.json");

        // Explorer groups the same facts by administrative unit and ranks member tiles by their population.
        var explorerUnits = union(population, adminSources);
        layer(explorerUnits, "explorer/catalog.json", "explorer/municipality/units.json", "explorer/district/units.json");
        full.forEach(c -> c.contributeLineage(this, world));
        var districtCountries = full.stream().filter(CountryModule::hasDistricts).toList();
        var districtBoundaries = districtCountries.stream().flatMap(c -> source(c.boundarySource()).stream())
                .distinct().toList();
        for (String level : List.of("municipality", "district")) {
            String prefix = "explorer/" + level + "/";
            var officialPopulation = level.equals("municipality") ? municipalPopulation : population(districtCountries);
            layer(officialPopulation, prefix + "pop.total.json");
            layer(union(officialPopulation, municipalityBorders), prefix + "pop.density.json");
            layer(level.equals("district") ? districtBoundaries : countryAreas, prefix + "area.km2.json");
            layer(gdp, prefix + "gdp.total.json");
            layer(union(built, shares), prefix + "built.share.json");
            layer(union(dem, shares), prefix + "elev.mean.json");
            layer(union(shares, TileFacts.METRIC_IDS.stream()
                    .flatMap(id -> layers.get("tiles/" + id + ".json").stream()).toList()), prefix + "terrain.dominant.json");
        }
    }

    private List<Entry> population(List<CountryModule> countries) {
        return countries.stream().flatMap(c -> source(c.population().orElseThrow().source()).stream()).toList();
    }

    public List<Entry> municipalityBorders(World world) {
        return CountryModules.boundaries(world).stream().filter(CountryModule::publishMunicipalityBorders)
                .flatMap(c -> source(c.boundarySource()).stream()).distinct().toList();
    }

    public List<Entry> forLayer(String path) {
        return layers.getOrDefault(path, List.of());
    }

    public List<Entry> source(String source) {
        return staged.getOrDefault(source, List.of());
    }

    public List<Entry> asset(String source, String asset) {
        return source(source).stream().filter(e -> e.asset().equals(asset)).toList();
    }

    public void metric(List<Entry> entries, String... ids) {
        for (String id : ids) {
            layer(entries, "tiles/" + id + ".json");
        }
    }

    public void layer(List<Entry> entries, String... paths) {
        for (String path : paths) {
            layers.merge(path, entries, FactInputs::union);
        }
    }

    @SafeVarargs
    public static List<Entry> union(List<Entry>... groups) {
        return Stream.of(groups).flatMap(List::stream).distinct().toList();
    }
}
