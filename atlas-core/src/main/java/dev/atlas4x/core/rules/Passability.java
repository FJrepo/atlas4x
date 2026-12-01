package dev.atlas4x.core.rules;

import dev.atlas4x.core.grid.Direction;
import dev.atlas4x.core.grid.Edge;
import dev.atlas4x.core.grid.Hex;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/**
 * Movement graph of a world view: tiles are nodes; an edge between two tiles is passable if both tiles are passable
 * (terrain), or if a corridor crosses it (a road or railway, tunnels included). Impassable tiles can therefore be
 * crossed along corridors: the Arlberg pass tile is mountains, but the road and rail tunnels and the pass road link
 * Klösterle with St. Anton.
 *
 * <p>Connected components are computed over passable edges only. Component ids are deterministic: numbered in the order
 * of each component's smallest tile index. Edges to tiles outside the tile list are ignored.
 */
public final class Passability {

    private final List<Hex> tiles;
    private final Map<Hex, Integer> index;
    private final boolean[] passable;
    private final Map<Edge, ?> corridors;
    private final int[] component;
    private final int[] sizes;

    private Passability(List<Hex> tiles, Map<Hex, Integer> index, boolean[] passable, Map<Edge, ?> corridors,
            int[] component, int[] sizes) {
        this.tiles = tiles;
        this.index = index;
        this.passable = passable;
        this.corridors = corridors;
        this.component = component;
        this.sizes = sizes;
    }

    /**
     * Builds the graph.
     *
     * @param tiles     tiles in release order (index = position)
     * @param passable  per tile: passable terrain
     * @param corridors corridor per canonical edge (values are not inspected; any entry makes the edge passable)
     */
    public static Passability compute(List<Hex> tiles, boolean[] passable, Map<Edge, ?> corridors) {
        Objects.requireNonNull(tiles, "tiles");
        if (passable.length != tiles.size()) {
            throw new IllegalArgumentException("passable has " + passable.length + " entries, tiles " + tiles.size());
        }
        Map<Hex, Integer> index = new HashMap<>();
        for (int i = 0; i < tiles.size(); i++) {
            if (index.put(tiles.get(i), i) != null) {
                throw new IllegalArgumentException("duplicate tile " + tiles.get(i).key());
            }
        }
        for (Edge e : corridors.keySet()) {
            if (!e.isCanonical()) {
                throw new IllegalArgumentException("corridor edge is not canonical: " + e);
            }
        }
        int n = tiles.size();
        int[] parent = new int[n];
        for (int i = 0; i < n; i++) {
            parent[i] = i;
        }
        Passability tmp = new Passability(tiles, index, passable.clone(), Map.copyOf(corridors), null, null);
        for (int i = 0; i < n; i++) {
            for (Direction d : Direction.values()) {
                if (!d.isCanonical()) {
                    continue;
                }
                Integer j = index.get(tiles.get(i).neighbour(d));
                if (j != null && tmp.edgePassable(i, j, new Edge(tiles.get(i), d))) {
                    union(parent, i, j);
                }
            }
        }
        int[] comp = new int[n];
        Arrays.fill(comp, -1);
        Map<Integer, Integer> rootToId = new HashMap<>();
        List<Integer> sizes = new ArrayList<>();
        for (int i = 0; i < n; i++) {
            int root = find(parent, i);
            Integer id = rootToId.get(root);
            if (id == null) {
                id = sizes.size();
                rootToId.put(root, id);
                sizes.add(0);
            }
            comp[i] = id;
            sizes.set(id, sizes.get(id) + 1);
        }
        return new Passability(tiles, index, tmp.passable, tmp.corridors, comp,
                sizes.stream().mapToInt(Integer::intValue).toArray());
    }

    private boolean edgePassable(int i, int j, Edge canonical) {
        return (passable[i] && passable[j]) || corridors.containsKey(canonical);
    }

    private static int find(int[] parent, int i) {
        while (parent[i] != i) {
            parent[i] = parent[parent[i]];
            i = parent[i];
        }
        return i;
    }

    private static void union(int[] parent, int a, int b) {
        int ra = find(parent, a);
        int rb = find(parent, b);
        if (ra != rb) {
            // the smaller index becomes the root, so the result does not depend on the edge order
            parent[Math.max(ra, rb)] = Math.min(ra, rb);
        }
    }

    public int tileCount() {
        return tiles.size();
    }

    /** Index of a tile, or -1 if it is not in the graph. */
    public int indexOf(Hex hex) {
        Integer i = index.get(hex);
        return i == null ? -1 : i;
    }

    public boolean tilePassable(int tile) {
        return passable[tile];
    }

    /** True if the edge (any direction) joins two tiles of the graph and is passable. */
    public boolean edgePassable(Edge edge) {
        Edge c = edge.canonical();
        Integer i = index.get(c.tile());
        Integer j = index.get(c.otherTile());
        return i != null && j != null && edgePassable(i, j, c);
    }

    /** Component id of a tile (0-based, ordered by the component's smallest tile index). */
    public int component(int tile) {
        return component[tile];
    }

    public int componentCount() {
        return sizes.length;
    }

    /** Number of tiles in a component. */
    public int componentSize(int componentId) {
        return sizes[componentId];
    }

    /** True if both tiles are in the same component. */
    public boolean connected(int a, int b) {
        return component[a] == component[b];
    }

    /** Number of passable tiles. */
    public int passableTileCount() {
        int c = 0;
        for (boolean b : passable) {
            if (b) {
                c++;
            }
        }
        return c;
    }
}
