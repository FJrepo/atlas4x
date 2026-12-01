# Map palettes (normative for the web app and `atlas render`)

The web map and `atlas render` share the following value colours and class breaks. The Java implementation is
[`Palettes.java`](../atlas-cli/src/main/java/dev/atlas4x/cli/render/Palettes.java) and the web implementation is
[`palette.ts`](../web/src/app/map/palette.ts). The web themes apply their own coverage and surroundings colours.

## Ramps

```
Viridis      #440154 #472d7b #3b528b #2c728e #21918c #28ae80 #5ec962 #addc30 #fde725
Gold         #442504 #5f3800 #794e02 #926600 #ab7f00 #c4990e #d8b547 #ecd16d #ffee9d
Berry        #470c47 #661a5c #88286f #ac3680 #d1448e #e56c9a #f590aa #ffb5bf #ffddde
Blue         #082470 #0a3b8a #0d53a4 #116cbe #1685d8 #33a0e8 #50bbf7 #7dd3ff #b5e9ff
Green        #003823 #005030 #09693b #1f8345 #359d4e #65b35d #8dca6f #b3e183 #d8f899
Ember        #580016 #78101d #982521 #ba3922 #db4f1d #ee7440 #fe9764 #febf9c #fee4d3
Earth        #3f271c #573b2b #704f3a #8a6549 #a47c59 #b99673 #ceb18e #e4ccab #fae7c8
Violet       #281a65 #3f2d81 #59409d #7553b9 #9367d5 #ad83e0 #c79fea #dfbdf6 #f4dcfe
Temperature  #00386a #01569c #3f78b5 #719bc9 #a7c0dd #ebebeb #dcb2ab #c58479 #ad594c #932c21 #67160e
RdBu         #053061 #2166ac #4393c3 #92c5de #d1e5f0 #f7f7f7 #fddbc7 #f4a582 #d6604d #b2182b #67001f
```

Viridis is the CC0 palette by van der Walt and Smith. RdBu is the ColorBrewer palette by Cynthia Brewer.

Sequential ramps run **dark = low, bright = high** in both web themes and in CLI exports. Select the
family by metric ID. The same lookup applies to per-person lenses and Explorer scatter plot colours.

| Family | Metrics (match a dotted prefix or the exact ID shown) |
|---|---|
| Viridis | People and settlement (`pop.*`, `ghsl.*`, `built.*`), and the sequential fallback |
| Gold | Economy and work (`gdp.*`, `workplace.*`) |
| Berry | Education (`education.*`) |
| Blue | Water, glaciers and precipitation (`water.*`, `glacier.*`, `climate.precipitation`) |
| Green | Nature (`forest.*`, `protected.*`) |
| Ember | Sunshine (`climate.sunshine`) |
| Earth | Relief and unemployment (`elev.*`, `slope.*`, `lowland.*`, `unemployment.*`) |
| Violet | Culture and tourism (`heritage.*`, `tourism.*`) |
| Temperature | `climate.temperature` when displayed as a diverging lens |

Both unemployment measures use neutral earth tones. Categorical fills come from `scale.categories[].color`.
The browser uses `#ff00ff` for unknown codes. The CLI release reader validates category codes.

`ramp(anchors, t)` clamps `t` to [0, 1] (NaN counts as 0) and linearly interpolates per sRGB
channel between adjacent anchors. For `x = t·(n−1)`, use anchors at `floor(x)` and the next index
with weight `x − floor(x)`. Round each channel half up. Class `i` of `n` uses `t = i/(n−1)`,
or 0.5 for one class. For multi-class `pop.*` lenses, the light web map and light `atlas render` export
sample Viridis from its second anchor, using `t = 1/8 + (7/8)·i/(n−1)`. The night web map uses
the full ramp. The [release format](release-format.md#metricsjson-catalogue) defines class
boundaries and the fallback bins.

For an Austrian population scale whose top published break is 3,400, append 10,000 and
120,000 as display breaks. The top class is open-ended.

### Continuous scales

Temperature uses a temperature-specific blue–red ramp with a neutral centre. Upper and lower domains
and clipping are calculated from the full lens column, independent of the viewport, crop and labels.

1. Sort the non-null values. The centre is their arithmetic mean, or zero for an empty column.
2. Take the values at zero-based indices `floor(0.02·n)` and `floor(0.98·n)`. The radius is the
   ceiling of the larger absolute distance from the mean to those two values, or zero for an empty column.
3. Map `v` to `t = (v − mean)/radius` (zero for radius zero) and feed `(t + 1)/2` into the ramp.
4. The legend covers the observed range intersected with `[mean − radius, mean + radius]`. The
   gradient stops sit at their proportional positions in that range. The web places the mean mark at
   its proportional position and shows degrees to one decimal.

Other signed lenses and `atlas render diff` use **RdBu** with a zero centre and radius
`max(|min|, |max|)` across the entire lens or difference column. Each non-zero difference is mapped
to `sign(t)·(0.15 + 0.85·|t|)` to distinguish it from unchanged tiles. Decreases are blue and increases
are red. A temperature **difference** also uses this zero-centred RdBu scale.

**Austrian protected areas and climate.** National park and Natura 2000 coverage use the green palette
with fixed lower bounds `[0, 0.0001, 0.05, 0.25, 0.5, 0.75]`. The first class singles out zero coverage
at the published precision. Precipitation and sunshine use sequential quantile classes.

**Fog and states in the common palette:** the fog transform applies only to value colours. No-value and `outside` fills keep their
colours on fog tiles.

**Which tiles are fogged:** a tile gets the fog transform when the sum of its shares
(`tiles/country-shares.json`) for countries with role `full` in the manifest is **< 0.25**. Tiles with ≥ 0.25 full
coverage are drawn in full colour even when their majority country is a fog country (e.g. Vaduz's tile, about 44 %
LI, 56 % CH). Tiles mostly outside all known countries (role `null`) are
fogged too. Without `country-shares.json`, fall back to the tile's role (`fog` or `null` → fogged). The legend's fog
entry identifies the neighbouring area and says "Outside data coverage". For categorical metrics the swatch uses the
most frequent value category among fog tiles, with ties resolved in catalogue order.

Apply this transform per channel to a fogged value colour:

```
luma = 0.299·r + 0.587·g + 0.114·b
grey = 0.35·v + 0.65·luma          (per channel: keep 35 % of the chroma)
out  = round(80 + 0.6·grey)        (lightness compressed into 80..233)
```

### Yields (web)

Rules editions with yields get the **Yields** lens group: **All yields** (the sum of a
tile's six pip columns, 0–30) and one lens per yield. The release publishes no yield lenses; the web
derives them from the `yield.*` rule metrics. The presentation tables are
`web/src/app/yields/yield-style.ts` (fills), `yield-icons.ts` (tokens) and
`web/src/app/map/yield-pip-layout.ts` (pip sizes and placement).

**Fills.** A single yield uses a calm six-step ramp from a quiet tile colour (0 pips) to the yield's
hue (5 pips): mix(base, end, t) with t = 0, 0.2, 0.38, 0.56, 0.77, 1. The base is `#f1efe7` on the
light map and `#2a3546` on the night map, distinct from the no-data and outside fills.

| Yield | Light, 0 → 5 pips | Night, 0 → 5 pips |
|---|---|---|
| Food | `#f1efe7` `#cdd8be` `#adc39a` `#8cad75` `#66954b` `#3d7a1c` | `#2a3546` `#43544f` `#5a7057` `#718b5f` `#8cac69` `#a9cf73` |
| Production | `#f1efe7` `#e1cdbe` `#d3af99` `#c59075` `#b56d4a` `#a3461b` | `#2a3546` `#514a4f` `#745d57` `#97705f` `#bf8768` `#ec9f72` |
| Gold | `#f1efe7` `#ded3b9` `#cebb8f` `#bda266` `#a98535` `#946500` | `#2a3546` `#50524d` `#726c54` `#94875a` `#bca562` `#e8c76a` |
| Science | `#f1efe7` `#c7d2da` `#a0b8ce` `#7a9ec3` `#4e7fb5` `#1d5ea6` | `#2a3546` `#3c5067` `#4d6985` `#5e81a3` `#719ec6` `#86bdec` |
| Culture | `#f1efe7` `#d6cbd9` `#bdaacc` `#a489bf` `#8863b0` `#68399f` | `#2a3546` `#494b67` `#645f85` `#8073a3` `#a08ac6` `#c3a3ec` |
| Tourism | `#f1efe7` `#e2c8cb` `#d5a5b2` `#c88299` `#b9597c` `#a82c5c` | `#2a3546` `#4f465a` `#70566d` `#92657f` `#b87795` `#e38bac` |

## Reference values (for tests)

| Call | Expected |
|---|---|
| `sequentialClass(i, 6)`, i = 0..5 | `#440154 #404385 #2a788e #27a882 #7ed14e #fde725` |
| Light web and CLI Population, i = 0..5 | `#472d7b #355f8c #238b8c #33b37a #8dd444 #fde725` |
| Night web Population, i = 0..5 | `#440154 #404385 #2a788e #27a882 #7ed14e #fde725` |
| Light web and CLI Austrian Population, i = 0..7 | `#472d7b #3b528b #2c728e #21918c #28ae80 #5ec962 #addc30 #fde725` |
| `temperatureColor(−1 / 0 / 0.8)` | `#00386a / #ebebeb / #932c21` |
| `diverging(−1 / −0.5 / 0 / 0.25 / 1)` | `#053061 / #6bacd1 / #f7f7f7 / #fbceb6 / #67001f` |
| `fog(#ff0000 / #5e8c61 / #7a6e7d / #e6dd8c)` | `#a36e6e / #939d94 / #979497 / #d4d2c1` |
