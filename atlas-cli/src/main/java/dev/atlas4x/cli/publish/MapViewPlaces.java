package dev.atlas4x.cli.publish;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import tools.jackson.databind.JsonNode;

/** The hover and municipality label inputs of the web reader's indexPlaces/rankLabels. */
final class MapViewPlaces {
    // ECMAScript String.trim whitespace and line terminators.
    private static final Pattern BLANK = Pattern.compile("[\\p{Zs}\\t\\n\\r\\f\\x0B\\u2028\\u2029\\uFEFF]*");

    private MapViewPlaces() {
    }

    private record Candidate(int index, String id, String name, double population) {
    }

    static Map<String, Object> derive(int tileCount, JsonNode units, JsonNode fragments, Set<String> fullCountries) {
        Map<String, Integer> municipalities = new HashMap<>();
        for (int i = 0; i < units.size(); i++) {
            JsonNode unit = units.get(i);
            if ("municipality".equals(unit.path("level").asString())
                    && !BLANK.matcher(unit.path("name").asString()).matches()) {
                municipalities.put(unit.path("id").asString(), i);
            }
        }
        Integer[] dominant = new Integer[tileCount];
        double[] biggest = new double[tileCount];
        Integer[] anchor = new Integer[units.size()];
        double[] peak = new double[units.size()];
        double[] population = new double[units.size()];
        JsonNode tiles = fragments.path("tile");
        JsonNode owners = fragments.path("unit");
        JsonNode shares = fragments.path("areaShare");
        JsonNode persons = fragments.path("pop");
        for (int row = 0; row < tiles.size(); row++) {
            Integer admin = municipalities.get(owners.get(row).asString());
            if (admin == null) {
                continue;
            }
            int tile = tiles.get(row).intValue();
            double area = shares.get(row).asDouble();
            if (Double.isFinite(area) && area > biggest[tile]) {
                biggest[tile] = area;
                dominant[tile] = admin;
            }
            JsonNode value = persons.path(row);
            if (value.isNumber() && Double.isFinite(value.asDouble())) {
                double p = value.asDouble();
                population[admin] += p;
                if (anchor[admin] == null || p > peak[admin] || (p == peak[admin] && tile < anchor[admin])) {
                    anchor[admin] = tile;
                    peak[admin] = p;
                }
            }
        }
        BigDecimal[] settlementPopulation = new BigDecimal[units.size()];
        Integer[] rank = new Integer[units.size()];
        List<Candidate> candidates = new ArrayList<>();
        for (int i = 0; i < units.size(); i++) {
            JsonNode unit = units.get(i);
            String id = unit.path("id").asString();
            if (!Integer.valueOf(i).equals(municipalities.get(id))
                    || !fullCountries.contains(unit.path("iso").asString())) {
                anchor[i] = null;
                continue;
            }
            JsonNode centroidTile = unit.path("tile");
            if (anchor[i] == null && centroidTile.isIntegralNumber()) {
                anchor[i] = centroidTile.intValue();
            }
            if (anchor[i] != null) {
                settlementPopulation[i] = BigDecimal.valueOf(population[i]);
                candidates.add(new Candidate(i, id, unit.path("name").asString(), population[i]));
            }
        }
        candidates.sort(Comparator.comparingDouble(Candidate::population).reversed()
                .thenComparing(Candidate::name).thenComparing(Candidate::id));
        for (int i = 0; i < candidates.size(); i++) {
            rank[candidates.get(i).index()] = i;
        }
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("dominantMunicipality", Arrays.asList(dominant));
        result.put("settlementTile", Arrays.asList(anchor));
        result.put("settlementPopulation", Arrays.asList(settlementPopulation));
        result.put("populationRank", Arrays.asList(rank));
        return result;
    }
}
