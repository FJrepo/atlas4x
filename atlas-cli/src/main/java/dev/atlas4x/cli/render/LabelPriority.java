package dev.atlas4x.cli.render;

import dev.atlas4x.cli.release.Model.AdminUnit;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.Deque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Label priority and size tiers shared with the web overview map.
 * See docs/map-palettes.md and web/src/app/core/release/label-priority.ts.
 */
public final class LabelPriority {

    private static final int METROPOLIS_MIN = 1_000_000;
    private static final int OVERVIEW_MIN = 20_000;
    private static final int TOWN_MIN = 10_000;

    private LabelPriority() {
    }

    /**
     * A municipality to label; {@code region} (first level) and {@code district} (second level) are null when it gets
     * no guarantee at that level.
     */
    public record Candidate(String id, String name, String region, String district, double population) {

        public Candidate(String id, String name, String region, double population) {
            this(id, name, region, null, population);
        }
    }

    public record Ranked(Candidate candidate, boolean regionWinner, boolean districtWinner, int tier) {

        boolean overview() {
            return regionWinner || candidate.population() >= OVERVIEW_MIN;
        }
    }

    static final Comparator<Candidate> ORDER = Comparator.comparingDouble(Candidate::population).reversed()
            .thenComparing(Candidate::name).thenComparing(Candidate::id);

    /** Candidates in label priority order with their tiers. */
    public static List<Ranked> rank(Collection<Candidate> candidates) {
        List<Candidate> sorted = new ArrayList<>(candidates);
        sorted.sort(ORDER);
        Set<String> regions = new HashSet<>();
        Set<String> districts = new HashSet<>();
        List<Ranked> winners = new ArrayList<>();
        List<Ranked> rest = new ArrayList<>();
        for (Candidate c : sorted) {
            boolean winner = c.region() != null && regions.add(c.region());
            boolean districtWinner = c.district() != null && districts.add(c.district());
            (winner ? winners : rest).add(new Ranked(c, winner, districtWinner, tier(c.population(), winner, districtWinner)));
        }
        winners.addAll(rest);
        return winners;
    }

    /**
     * The order of a regional view: region winners, then district winners, then the rest; each group keeps the order
     * of {@link #rank} (population descending). {@code inArea} moves the labels of the framed unit ahead of the
     * winners outside it (null: all labels count as inside).
     */
    public static <T> List<T> regionalOrder(List<T> ranked, java.util.function.Predicate<T> regionWinner,
            java.util.function.Predicate<T> districtWinner, java.util.function.Predicate<T> inArea) {
        List<T> out = new ArrayList<>(ranked);
        out.sort(Comparator.comparingInt(r -> {
            boolean winner = regionWinner.test(r) || districtWinner.test(r);
            if (!winner) {
                return 4;
            }
            boolean inside = inArea == null || inArea.test(r);
            return (inside ? 0 : 2) + (regionWinner.test(r) ? 0 : 1);
        }));
        return out;
    }

    /** {@link #regionalOrder} of ranked candidates without an area. */
    public static List<Ranked> regionalOrder(List<Ranked> ranked) {
        return regionalOrder(ranked, Ranked::regionWinner, Ranked::districtWinner, null);
    }

    /** Size tier 1..6 of a label. */
    public static int tier(double population, boolean regionWinner, boolean districtWinner) {
        if (population >= METROPOLIS_MIN) {
            return 1;
        }
        if (regionWinner) {
            return 2;
        }
        if (districtWinner) {
            return 3;
        }
        return population >= OVERVIEW_MIN ? 4 : population >= TOWN_MIN ? 5 : 6;
    }

    /**
     * A named region or district must have its point-on-surface tile in the world, and a strict majority of its
     * published municipality anchors must also be inside. The NUTS-2 and country fallbacks use the member count.
     */
    static Set<String> coveredGroups(Map<String, AdminUnit> units, Set<String> fullCountries, int tileCount) {
        record Coverage(int inside, int total) {
            Coverage plus(Coverage next) {
                return new Coverage(inside + next.inside, total + next.total);
            }
        }
        Map<String, Coverage> coverage = new HashMap<>();
        for (AdminUnit unit : units.values()) {
            if (!"municipality".equals(unit.level()) || !fullCountries.contains(unit.iso())) {
                continue;
            }
            Coverage member = new Coverage(hasAnchor(unit, tileCount) ? 1 : 0, 1);
            String region = region(unit, units, fullCountries);
            coverage.merge(region, member, Coverage::plus);
            String district = district(unit, units, fullCountries);
            if (district != null) {
                coverage.merge(district, member, Coverage::plus);
            }
        }
        Set<String> covered = new HashSet<>();
        coverage.forEach((group, counts) -> {
            int separator = group.indexOf(':');
            String level = group.substring(0, separator);
            if (counts.inside() * 2 > counts.total()
                    && ("country".equals(level) || "nuts2".equals(level)
                        || hasAnchor(units.get(group.substring(separator + 1)), tileCount))) {
                covered.add(group);
            }
        });
        return covered;
    }

    private static boolean hasAnchor(AdminUnit unit, int tileCount) {
        return unit != null && unit.tile() != null && unit.tile() >= 0 && unit.tile() < tileCount;
    }

    /**
     * First-level region key of a unit ({@code state:<id>}, {@code nuts2:<code>} or {@code country:<iso>}), or null
     * when the unit's country is not in {@code fullCountries}.
     */
    public static String region(AdminUnit unit, Map<String, AdminUnit> byId, Set<String> fullCountries) {
        if (unit.iso() == null || !fullCountries.contains(unit.iso())) {
            return null;
        }
        String nuts2 = null;
        Deque<String> queue = new ArrayDeque<>(unit.parents() == null ? List.of() : unit.parents());
        Set<String> seen = new HashSet<>();
        while (!queue.isEmpty()) {
            AdminUnit p = byId.get(queue.removeFirst());
            if (p == null || !seen.add(p.id())) {
                continue;
            }
            if ("state".equals(p.level())) {
                return "state:" + p.id();
            }
            if (nuts2 == null && "nuts3".equals(p.level()) && p.code() != null && p.code().length() >= 4) {
                nuts2 = "nuts2:" + p.code().substring(0, 4);
            }
            if (p.parents() != null) {
                queue.addAll(p.parents());
            }
        }
        return nuts2 != null ? nuts2 : "country:" + unit.iso();
    }

    /**
     * Second-level unit key of a unit ({@code district:<id>} for its first {@code district} ancestor, breadth-first,
     * else {@code nuts3:<id>} for its first {@code nuts3} ancestor), or null outside {@code fullCountries} or without
     * such an ancestor.
     */
    public static String district(AdminUnit unit, Map<String, AdminUnit> byId, Set<String> fullCountries) {
        if (unit.iso() == null || !fullCountries.contains(unit.iso())) {
            return null;
        }
        String nuts3 = null;
        Deque<String> queue = new ArrayDeque<>(unit.parents() == null ? List.of() : unit.parents());
        Set<String> seen = new HashSet<>();
        while (!queue.isEmpty()) {
            AdminUnit p = byId.get(queue.removeFirst());
            if (p == null || !seen.add(p.id())) {
                continue;
            }
            if ("district".equals(p.level())) {
                return "district:" + p.id();
            }
            if (nuts3 == null && "nuts3".equals(p.level())) {
                nuts3 = "nuts3:" + p.id();
            }
            if (p.parents() != null) {
                queue.addAll(p.parents());
            }
        }
        return nuts3;
    }

    /** Units by id, for {@link #region}. */
    public static Map<String, AdminUnit> byId(Collection<AdminUnit> units) {
        Map<String, AdminUnit> out = new HashMap<>();
        for (AdminUnit u : units) {
            out.putIfAbsent(u.id(), u);
        }
        return out;
    }
}
