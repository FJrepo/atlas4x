package dev.atlas4x.cli.release;

import dev.atlas4x.cli.release.Model.AdminUnit;
import dev.atlas4x.cli.release.Model.CountryShares;
import dev.atlas4x.cli.release.Model.Credit;
import dev.atlas4x.cli.release.Model.Fragments;
import dev.atlas4x.cli.release.Model.Lens;
import dev.atlas4x.cli.release.Model.LineLayer;
import dev.atlas4x.cli.release.Model.Manifest;
import dev.atlas4x.cli.release.Model.Metric;
import dev.atlas4x.core.grid.Hex;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.OptionalInt;
import java.util.stream.Collectors;

/**
 * A release loaded and validated by {@link ReleaseReader}. Tiles are addressed by their index in
 * {@code tiles/index.json}; every per-tile array has {@link #tileCount()} entries in that order.
 */
public final class Release {

    private final Path dir;
    private final Manifest manifest;
    private final int[] q;
    private final int[] r;
    private final String[] country;
    private final String[] role;
    private final Map<Hex, Integer> indexByHex;
    private final List<Metric> metrics;
    private final Map<String, MetricValues> values;
    private final List<Lens> lenses;
    private final CountryShares countryShares;
    private final boolean[] fog;
    private final List<AdminUnit> units;
    private final Fragments fragments;
    private final Map<String, Settlement> settlements;
    private final List<Credit> credits;
    private final Map<String, LineLayer> lines;
    private final List<LakeFeature> lakes;
    private final List<LakeShape> lakeShapes;
    private final List<UnescoFeature> unesco;
    private final List<WonderFeature> wonders;
    private final Explorer explorer;
    private final List<String> warnings;
    private final List<String> integrityProblems;

    Release(Path dir, Manifest manifest, int[] q, int[] r, String[] country, String[] role, List<Metric> metrics,
            Map<String, MetricValues> values, List<Lens> lenses, CountryShares countryShares, List<AdminUnit> units,
            Fragments fragments, List<Credit> credits, Map<String, LineLayer> lines, Explorer explorer,
            List<LakeFeature> lakes, List<LakeShape> lakeShapes, List<UnescoFeature> unesco, List<WonderFeature> wonders,
            List<String> warnings, List<String> integrityProblems) {
        this.dir = dir;
        this.manifest = manifest;
        this.q = q;
        this.r = r;
        this.country = country;
        this.role = role;
        this.metrics = List.copyOf(metrics);
        this.values = Map.copyOf(values);
        this.lenses = List.copyOf(lenses);
        this.countryShares = countryShares;
        this.fog = fogTiles(manifest, role, countryShares);
        this.units = List.copyOf(units);
        this.fragments = fragments;
        this.settlements = settlements(fragments);
        this.credits = List.copyOf(credits);
        this.lines = Collections.unmodifiableMap(lines);
        this.lakes = List.copyOf(lakes);
        this.lakeShapes = List.copyOf(lakeShapes);
        this.unesco = List.copyOf(unesco);
        this.wonders = List.copyOf(wonders);
        this.explorer = explorer;
        this.warnings = List.copyOf(warnings);
        this.integrityProblems = List.copyOf(integrityProblems);
        Map<Hex, Integer> idx = new HashMap<>();
        for (int i = 0; i < q.length; i++) {
            idx.put(new Hex(q[i], r[i]), i);
        }
        this.indexByHex = Map.copyOf(idx);
    }

    public Path dir() {
        return dir;
    }

    public Manifest manifest() {
        return manifest;
    }

    public int tileCount() {
        return q.length;
    }

    public Hex hex(int tile) {
        return new Hex(q[tile], r[tile]);
    }

    /** Majority country of a tile (ISO code) or null. */
    public String country(int tile) {
        return country[tile];
    }

    /** Role of the tile's majority country ({@code full}, {@code fog}, …) or null. */
    public String role(int tile) {
        return role[tile];
    }

    /** Whether to desaturate value colours on this tile, independent of its majority country. */
    public boolean fog(int tile) {
        return fog[tile];
    }

    private static boolean[] fogTiles(Manifest manifest, String[] role, CountryShares shares) {
        boolean[] fog = new boolean[role.length];
        if (!manifest.files().containsKey("tiles/country-shares.json")) {
            for (int i = 0; i < role.length; i++) {
                fog[i] = role[i] == null || "fog".equals(role[i]);
            }
            return fog;
        }
        var full = manifest.countries().stream()
                .filter(country -> "full".equals(country.role()))
                .map(Model.CountryRole::iso).collect(Collectors.toSet());
        double[] coverage = new double[role.length];
        for (int i = 0; i < shares.tile().length; i++) {
            if (full.contains(shares.iso()[i])) {
                coverage[shares.tile()[i]] += shares.share()[i];
            }
        }
        for (int i = 0; i < fog.length; i++) {
            fog[i] = coverage[i] < 0.25;
        }
        return fog;
    }

    private record Settlement(int tile, double peak, double population) {
        Settlement combine(Settlement other) {
            boolean preferOther = other.peak > peak || (other.peak == peak && other.tile < tile);
            Settlement anchor = preferOther ? other : this;
            return new Settlement(anchor.tile, anchor.peak, population + other.population);
        }
    }

    private static Map<String, Settlement> settlements(Fragments fragments) {
        if (fragments.pop() == null) {
            return Map.of();
        }
        Map<String, Settlement> settlements = new HashMap<>();
        for (int row = 0; row < fragments.tile().length; row++) {
            double pop = fragments.pop()[row];
            if (!Double.isNaN(pop)) {
                settlements.merge(fragments.unit()[row], new Settlement(fragments.tile()[row], pop, pop),
                        Settlement::combine);
            }
        }
        return settlements;
    }

    /** Most populous fragment's tile, falling back to the unit's point-on-surface tile. */
    public OptionalInt settlementTile(AdminUnit unit) {
        Settlement settlement = settlements.get(unit.id());
        if (settlement != null) {
            return OptionalInt.of(settlement.tile());
        }
        return unit.tile() == null ? OptionalInt.empty() : OptionalInt.of(unit.tile());
    }

    /** Sum of published fragment populations for the unit, or zero when unavailable. */
    public double unitPopulation(AdminUnit unit) {
        Settlement settlement = settlements.get(unit.id());
        return settlement == null ? 0 : settlement.population();
    }

    /** Index of a hex in this release, if it is part of it. */
    public OptionalInt indexOf(Hex hex) {
        Integer i = indexByHex.get(hex);
        return i == null ? OptionalInt.empty() : OptionalInt.of(i);
    }

    public List<Metric> metrics() {
        return metrics;
    }

    public Metric metric(String id) {
        for (Metric m : metrics) {
            if (m.id().equals(id)) {
                return m;
            }
        }
        return null;
    }

    public MetricValues values(String metricId) {
        return values.get(metricId);
    }

    public List<Lens> lenses() {
        return lenses;
    }

    public Lens lens(String id) {
        for (Lens l : lenses) {
            if (l.id().equals(id)) {
                return l;
            }
        }
        return null;
    }

    public CountryShares countryShares() {
        return countryShares;
    }

    public List<AdminUnit> units() {
        return units;
    }

    public AdminUnit unit(String id) {
        for (AdminUnit u : units) {
            if (u.id().equals(id)) {
                return u;
            }
        }
        return null;
    }

    public Fragments fragments() {
        return fragments;
    }

    public List<Credit> credits() {
        return credits;
    }

    public Credit credit(String source) {
        for (Credit c : credits) {
            if (c.source().equals(source)) {
                return c;
            }
        }
        return null;
    }

    /** Line layers by name, sorted by name. */
    public Map<String, LineLayer> lines() {
        return lines;
    }

    /** The optional administrative tables, or null when the release has no Explorer. */
    public Explorer explorer() {
        return explorer;
    }

    public List<WonderFeature> wonders() {
        return wonders;
    }

    public List<UnescoFeature> unesco() {
        return unesco;
    }

    public List<LakeFeature> lakes() {
        return lakes;
    }

    public List<LakeShape> lakeShapes() {
        return lakeShapes;
    }

    /** Non-fatal findings of the reader (for example hash mismatches or missing optional files). */
    public List<String> warnings() {
        return warnings;
    }

    /** Manifest hash failures, also included in the reader's warnings. */
    public List<String> integrityProblems() {
        return integrityProblems;
    }

    /** Release files without a manifest entry, excluding the manifest itself. */
    public List<String> unlistedFiles() throws IOException {
        String separator = dir.getFileSystem().getSeparator();
        try (var paths = Files.walk(dir)) {
            return paths.filter(p -> !Files.isDirectory(p, LinkOption.NOFOLLOW_LINKS))
                    .map(p -> dir.relativize(p).toString().replace(separator, "/"))
                    .filter(p -> !p.equals("manifest.json") && !manifest.files().containsKey(p)).sorted().toList();
        } catch (UncheckedIOException e) {
            throw e.getCause();
        }
    }
}
