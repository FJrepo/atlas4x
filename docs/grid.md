# Grid `eu3035-hex5k-v1` — reference for porters

This specification defines the shared grid. Reference implementation: `atlas-core`, package
`dev.atlas4x.core.grid` (`GridSpec`, `Hex`, `Direction`, `Edge`, `Point`, `HexGrid`, `TileIds`).
`atlas-core` generates the tiles, and PostGIS consumes those polygons. The TypeScript grid implementation
must reproduce the Java test vectors in `fixtures/grid/eu3035-hex5k-v1.vectors.json`.

## Parameters

| Item | Value |
|---|---|
| Grid id | `eu3035-hex5k-v1` (any parameter change ⇒ new id) |
| CRS | EPSG:3035; **x = easting, y = northing** (metres, north up) |
| Orientation | pointy-top |
| Width `w` (flat-to-flat) | `5000` |
| Edge length `R` (= centre-to-vertex) | `w / sqrt(3)` = `2886.751345948129` |
| Row spacing | `1.5 * R` = `4330.127018922193` |
| Cell area | `w * w * sqrt(3) / 2` = `21650635.094610967` m² |
| Origin | projected `(0, 0)` is the centre of hex `(0, 0)` |
| Tie tolerance | `1e-6` m |

## Formulas (IEEE-754 double, in exactly this operation order)

Use only `+ - * /` and `sqrt` (no trigonometry, no `hypot`). All four operations and `sqrt` are correctly rounded
in Java, JavaScript and PostgreSQL `double precision`, so ports get **bit-identical** coordinates.

```
R          = w / sqrt(3)
rowSpacing = 1.5 * R
centre(q, r):  x = originX + w * (q + r / 2)          // r/2 as a float division
               y = originY + rowSpacing * r
```

`r` increases **northward**; `q` increases eastward along a row. With origin `(0, 0)` the additions are exact.

### Vertices

Six vertices in fixed order `k = 0..5`, clockwise from north: N, NE, SE, S, SW, NW (angles 90°, 30°, −30°, −90°,
−150°, 150° from +x). Computed without trigonometry (`R·cos 30° = w/2` exactly):

| k | name | x | y |
|---|---|---|---|
| 0 | N | `cx` | `cy + R` |
| 1 | NE | `cx + w/2` | `cy + R/2` |
| 2 | SE | `cx + w/2` | `cy - R/2` |
| 3 | S | `cx` | `cy - R` |
| 4 | SW | `cx - w/2` | `cy - R/2` |
| 5 | NW | `cx - w/2` | `cy + R/2` |

`w/2` and `R/2` are computed as `w / 2` and `R / 2` (exact halvings).

Note: a vertex shared by neighbouring tiles is computed from different centres, so its coordinates agree only to
about 1e-9 m, **not bit for bit**. Compare shared vertices with a tolerance (≤ 1e-6 m) or address them canonically.

### Directions and neighbours

Fixed order (index `i = 0..5`), counter-clockwise from east:

| i | dir | dq | dr |
|---|---|---|---|
| 0 | E | +1 | 0 |
| 1 | NE | 0 | +1 |
| 2 | NW | −1 | +1 |
| 3 | W | −1 | 0 |
| 4 | SW | 0 | −1 |
| 5 | SE | +1 | −1 |

`neighbours(h)` is always returned in this order. `opposite(i) = (i + 3) mod 6`.
Distance: `(|dq| + |dr| + |dq + dr|) / 2`.

### Edges

An edge is `(tile, dir)`. Canonical form has `dir ∈ {E, NE, NW}`; each shared edge is stored once:

```
W  of (q, r) = E  of (q − 1, r)
SW of (q, r) = NE of (q,     r − 1)
SE of (q, r) = NW of (q + 1, r − 1)
```

Edge in direction `i` runs between vertices `(1 − i) mod 6` and `(2 − i) mod 6`:
E → (v1, v2), NE → (v0, v1), NW → (v5, v0), W → (v4, v5), SW → (v3, v4), SE → (v2, v3).
`edgeEndpoints` **canonicalises first** and returns the endpoints from the canonical tile's vertices in that order,
so both representations of an edge give bit-identical endpoints.

### Point → hex

```
rf = (y − originY) / rowSpacing
qf = (x − originX) / w − rf / 2
cube-round (qf, rf):  sf = −qf − rf; q = round(qf); r = round(rf); s = round(sf)
                      if |q−qf| > |r−rf| and |q−qf| > |s−sf|:  q = −r − s
                      else if |r−rf| > |s−sf|:                  r = −q − s
candidates = (q, r) and its 6 neighbours
d(h)       = sqrt(dx*dx + dy*dy) from (x, y) to centre(h)
dmin       = min d over the candidates
result     = among candidates with d(h) − dmin ≤ 1e-6: the largest q, then the largest r
```

The half-way rounding mode does not matter (Java uses `rint`, JavaScript `Math.round` is fine): the
nearest-centre step over the 7 candidates decides. Resulting tie rule on cell boundaries:

| point on | goes to |
|---|---|
| E edge of `h` | E neighbour `(q+1, r)` |
| NE edge of `h` | NE neighbour `(q, r+1)` |
| NW edge of `h` | `h` (larger q) |
| N vertex | `(q, r+1)` |
| NE / SE vertex | `(q+1, r)` |
| S vertex | `(q+1, r−1)` |
| SW / NW vertex | `h` |

### Tiles intersecting a bbox (`HexGrid.hexesIntersecting`)

Every hex whose **closed** cell polygon intersects the **closed** bbox (touching counts, like `ST_Intersects`),
ordered by `r` ascending, then `q` ascending. The intersection test uses the projected hex vertices.
After the x ranges overlap, the vertical slice closest to the hex centre gives the largest y interval in
the box's x range. Compare the box's y range against that closed interval.

## Tile addresses and ids

- Files and APIs: `(q, r)` as an int32 pair; string key `"q_r"`, e.g. `"549_616"`, `"-3_-7"`.
- Packed 64-bit ids (`TileIds`) are **Java-internal only** and never appear in release JSON:
  bits 63–56 grid code (unsigned, `1` = `eu3035-hex5k-v1`), bits 55–28 `q`, bits 27–0 `r`, each a signed 28-bit
  two's-complement field (range −134,217,728 … 134,217,727). Example: `(549, 616)` → `72057741408993896`.

Known value: Vaduz, EPSG:3035 `(4284628.4956, 2669833.2614)` → hex `(549, 616)`, centre `(4285000, 2667358.24…)`.

## Test vector file

`fixtures/grid/eu3035-hex5k-v1.vectors.json`, schema `atlas4x-grid-vectors/1`:

```jsonc
{
  "schema": "atlas4x-grid-vectors/1",
  "generator": { "command": "atlas grid vectors", "seed": 20261126, "numberFormat": "…" },
  "grid": { "id", "crs", "orientation", "widthMeters", "edgeLength", "rowSpacing", "cellArea",
            "originX", "originY", "tieToleranceMeters",
            "directions": [ { "name": "E", "dq": 1, "dr": 0 }, … ],   // fixed order
            "vertexOrder": [ "N", "NE", "SE", "S", "SW", "NW" ],
            "tileIdGridCode": 1 },
  "points": [ { "kind": "random", "x": …, "y": …, "q": …, "r": … }, … ],   // 2,100 points
  "hexes": [ {                                                             // 204 hexes
      "q": 549, "r": 616, "key": "549_616",
      "id": "72057741408993896",                 // packed id as a decimal string (Java reference only)
      "center": [x, y],
      "vertices": [[x, y] × 6],                  // order N, NE, SE, S, SW, NW
      "neighbours": [[q, r] × 6],                // order E, NE, NW, W, SW, SE
      "edges": [ {                               // one per direction, order E, NE, NW, W, SW, SE
          "dir": "SW", "tile": [549, 615], "canonicalDir": "NE",   // canonical form of (this hex, dir)
          "endpoints": [[x, y], [x, y]] } × 6 ] }, … ]
}
```

Point kinds: `random` (seeded, x 2.5e6–7.5e6, y 1.3e6–5.5e6), `fixture` (inside the fixture bbox),
`negative` (x, y in −3e5…1e5), `edge` (exactly on an edge, t = 0.25 / 0.5), `vertex` (exactly on a vertex),
`near-edge` (1 mm off an edge midpoint on either side) and `near-vertex` (1 mm from a vertex towards the centre).
Hexes include `(0, 0)` and its neighbours, negative hexes, Vaduz, a sample of fixture tiles, random European tiles
and the four corners of the packed-id range (their coordinates print in exponent notation, e.g. `1.0066329525E12`).

**Number format:** Java `Double.toString` (shortest decimal that round-trips to the same double; `-0.0` is written
as `0.0`). Any IEEE-754 JSON parser reads back the exact doubles, so ports should compare centres, vertices and
endpoints with `===` / `=`, and point→hex results exactly.

**Regenerate** (output is byte-identical across runs; a test fails if the committed file is stale):

```bash
./mvnw -q -B package -DskipTests
java -jar atlas-cli/target/quarkus-app/quarkus-run.jar grid vectors --out fixtures/grid/eu3035-hex5k-v1.vectors.json
```

## CLI

```bash
atlas grid vectors --out <file>                              # the vector file above
atlas grid tiles --bbox minX,minY,maxX,maxY --out <file>     # {"grid": "...", "count": n, "q": [...], "r": [...]}
```

`atlas grid tiles` uses `hexesIntersecting` (closed intersection, order r then q). The fixture bbox
`4271000,2631000,4352000,2724000` yields 390 tiles.
