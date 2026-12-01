package dev.atlas4x.cli.render;

import dev.atlas4x.cli.release.Model.AdminUnit;
import dev.atlas4x.cli.release.Release;
import java.text.Normalizer;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.BitSet;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * A resolved {@code --area} admin unit.
 *
 * @param unit    the unit
 * @param tiles   tiles assigned to the unit: among all units of the same level, the unit has the largest area share
 *                of the tile ({@link #assign}). Every tile belongs to at most one unit per level, so the counts of
 *                all states add up to the national count. Used for the legend counts and the outline.
 * @param touched every tile with a fragment of the unit or its descendants (frames the view)
 */
record AdminArea(AdminUnit unit, BitSet tiles, BitSet touched) {

    /** IDs can disambiguate names. State names take precedence over districts and municipalities. */
    static AdminUnit find(List<AdminUnit> units, String query) {
        String name = fold(query);
        List<AdminUnit> matches = new ArrayList<>();
        for (AdminUnit unit : units) {
            if (!List.of("state", "district", "municipality").contains(unit.level())) {
                continue;
            }
            if (unit.id().equals(query.strip())) {
                return unit;
            }
            if (fold(unit.name()).equals(name)) {
                matches.add(unit);
            }
        }
        List<AdminUnit> states = matches.stream().filter(u -> "state".equals(u.level())).toList();
        if (!states.isEmpty()) {
            matches = states;
        }
        if (matches.size() > 1) {
            List<String> candidates = matches.stream().sorted(Comparator.comparing(AdminUnit::id))
                    .map(u -> u.name() + " (" + u.level() + ", " + u.id() + ")").toList();
            throw new IllegalArgumentException("ambiguous --area '" + query + "'; use one of these unit IDs: "
                    + String.join(", ", candidates));
        }
        return matches.isEmpty() ? null : matches.getFirst();
    }

    private static String fold(String name) {
        return Normalizer.normalize(name.strip(), Normalizer.Form.NFKD).replaceAll("\\p{M}", "")
                .toLowerCase(Locale.ROOT).replace("ß", "ss");
    }

    static AdminArea from(Release release, AdminUnit unit) {
        Map<String, List<String>> children = new HashMap<>();
        for (AdminUnit child : release.units()) {
            for (String parent : child.parents()) {
                children.computeIfAbsent(parent, ignored -> new ArrayList<>()).add(child.id());
            }
        }
        Set<String> members = new HashSet<>();
        ArrayDeque<String> pending = new ArrayDeque<>();
        pending.add(unit.id());
        while (!pending.isEmpty()) {
            String id = pending.removeFirst();
            if (members.add(id)) {
                pending.addAll(children.getOrDefault(id, List.of()));
            }
        }
        BitSet touched = new BitSet(release.tileCount());
        var fragments = release.fragments();
        for (int i = 0; i < fragments.tile().length; i++) {
            if (members.contains(fragments.unit()[i])) {
                touched.set(fragments.tile()[i]);
            }
        }
        if (touched.isEmpty()) {
            throw new IllegalArgumentException("--area '" + unit.name() + "' has no tile fragments in this release");
        }
        String[] owner = assign(release, unit.level());
        BitSet tiles = new BitSet(release.tileCount());
        for (int i = 0; i < owner.length; i++) {
            if (unit.id().equals(owner[i])) {
                tiles.set(i);
            }
        }
        return new AdminArea(unit, tiles, touched);
    }

    /**
     * For every tile, the unit of {@code level} with the largest area share of the tile, or null when no unit of that
     * level has a fragment there. The share of a unit is the sum of the {@code areaShare} of the fragments of the
     * unit and its descendants. Only units of the manifest's full-coverage countries compete, the countries whose
     * tiles the legend counts, so every counted tile goes to one of their units (a tile 30 % Vorarlberg and 70 %
     * Graubünden counts for Vorarlberg). Ties go to the lower unit id (Java {@code String} order).
     */
    static String[] assign(Release release, String level) {
        Set<String> full = new HashSet<>();
        release.manifest().countries().forEach(c -> {
            if ("full".equals(c.role())) {
                full.add(c.iso());
            }
        });
        Map<String, AdminUnit> byId = new HashMap<>();
        LabelPriority.byId(release.units()).forEach((id, u) -> {
            if (full.contains(u.iso())) {
                byId.put(id, u);
            }
        });
        Map<String, String> ancestor = new HashMap<>();
        var fragments = release.fragments();
        int n = release.tileCount();
        List<Map<String, Double>> shares = new ArrayList<>(n);
        for (int i = 0; i < n; i++) {
            shares.add(null);
        }
        for (int i = 0; i < fragments.tile().length; i++) {
            int tile = fragments.tile()[i];
            if (tile < 0 || tile >= n) {
                continue;
            }
            String owner = ancestor.computeIfAbsent(fragments.unit()[i], id -> ancestorAt(id, level, byId));
            double share = fragments.areaShare()[i];
            if (owner == null || !(share > 0)) {
                continue;
            }
            if (shares.get(tile) == null) {
                shares.set(tile, new HashMap<>());
            }
            shares.get(tile).merge(owner, share, Double::sum);
        }
        String[] out = new String[n];
        for (int i = 0; i < n; i++) {
            Map<String, Double> tileShares = shares.get(i);
            if (tileShares == null) {
                continue;
            }
            String best = null;
            double bestShare = -1;
            for (var e : tileShares.entrySet()) {
                if (e.getValue() > bestShare || (e.getValue() == bestShare && e.getKey().compareTo(best) < 0)) {
                    best = e.getKey();
                    bestShare = e.getValue();
                }
            }
            out[i] = best;
        }
        return out;
    }

    /** The unit itself when it has {@code level}, else its first ancestor of that level (breadth-first), or null. */
    private static String ancestorAt(String id, String level, Map<String, AdminUnit> byId) {
        ArrayDeque<String> queue = new ArrayDeque<>(List.of(id));
        Set<String> seen = new HashSet<>();
        while (!queue.isEmpty()) {
            AdminUnit u = byId.get(queue.removeFirst());
            if (u == null || !seen.add(u.id())) {
                continue;
            }
            if (level.equals(u.level())) {
                return u.id();
            }
            if (u.parents() != null) {
                queue.addAll(u.parents());
            }
        }
        return null;
    }

    double[] bbox(Release release, Double pad) {
        return SceneSupport.extent(touched.stream().mapToObj(release::hex).toList(), pad);
    }
}
