package dev.atlas4x.cli.country;

import dev.atlas4x.cli.stage.sources.CountryFootprintStager;
import dev.atlas4x.cli.world.World;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.ServiceLoader;
import java.util.TreeMap;

public final class CountryModules {
    private static final Map<String, CountryModule> MODULES = load();

    private CountryModules() {
    }

    private static Map<String, CountryModule> load() {
        Map<String, CountryModule> modules = new TreeMap<>();
        for (CountryModule module : ServiceLoader.load(CountryModule.class, CountryModule.class.getClassLoader())) {
            if (!module.iso().matches("[A-Z]{2}") || modules.putIfAbsent(module.iso(), module) != null) {
                throw new IllegalStateException("Invalid or duplicate country module: " + module.iso());
            }
        }
        return Collections.unmodifiableMap(modules);
    }

    public static List<CountryModule> all() {
        return List.copyOf(MODULES.values());
    }

    public static Optional<CountryModule> find(String iso) {
        return Optional.ofNullable(MODULES.get(iso));
    }

    /** Inputs with country-specific reporting coverage. */
    public static List<String> nationalMetricInputs(List<String> inputs) {
        return inputs.stream().filter(id -> MODULES.values().stream().anyMatch(c -> c.reportsMetric(id))).toList();
    }

    /** National boundary adapters selected by the world, in world precedence order. */
    public static List<CountryModule> boundaries(World world) {
        return world.countries().stream().filter(c -> c.boundarySource() != null)
                .filter(c -> !CountryFootprintStager.supplies(c.boundarySource()))
                .map(CountryModules::boundary).toList();
    }

    public static List<CountryModule> full(World world) {
        return world.countries().stream().filter(c -> "full".equals(c.role()) && c.boundarySource() != null)
                .map(c -> {
                    CountryModule module = boundary(c);
                    if (module.population().isEmpty()) {
                        throw new IllegalStateException("Full country " + c.code() + " needs a population adapter");
                    }
                    return module;
                }).toList();
    }

    private static CountryModule boundary(World.Country country) {
        return find(country.code()).filter(m -> m.boundarySource().equals(country.boundarySource()))
                .orElseThrow(() -> new IllegalStateException("No boundary adapter for " + country.code()
                        + " using " + country.boundarySource()));
    }
}
