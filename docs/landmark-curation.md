# Austrian landmark curation

[The curated YAML](../curation/wonders.yaml) contains 50 landmarks and named peaks. Entries are grouped by nature, culture and technology. Names use the pinned Wikidata German and
English labels, with the language-neutral label used for Heukuppe. Coordinates use the unadjusted WGS84
[P625](https://www.wikidata.org/wiki/Property:P625) claim, longitude first. The bilingual reasons are original
Atlas4X text. Wikidata structured data is CC0.

Tier 1 is for nationally recognisable landmarks and major geographic anchors that merit an overview marker.
Tier 2 is for regional destinations, notable summits and infrastructure that distinguish a region.
Tier 3 is for local detail at closer zoom. The tier is an editorial map priority. There are 16 tier 1 entries.

## Verified inventory

The checks project the exact P625 point to EPSG:3035, require `ST_Covers` for Austria and the
named municipality, then confirm the municipality’s ID and name in the published `admin/units.json`.
Wikidata municipal assignments (P131 and municipality code P964) were cross-checked where present.
Wien includes its districts. Wikidata supplies only a state-level P131 for Heukuppe, Schafbergbahn
and the Arlberg road tunnel. Their municipality in the table identifies the verified marker point.
For routes, lakes and other extended features, the point represents the feature and the municipality
applies to that point.

Peak heights come from the linked [P2044](https://www.wikidata.org/wiki/Property:P2044) statement
in metres, with the survey or official mapping reference attached to that statement. Where several
elevations are available, the preferred claim with a suitable reference takes precedence. For Rote Wand,
for example, the preferred VOGIS value is 2703.0 m and the other claim in the same revision is 2704 m.

| ID | Landmark (de) | Group | Type | Tier | Longitude | Latitude | Municipality (GKZ) | Wikidata P625 and labels | P2044 value and reference |
| --- | --- | --- | --- | ---: | ---: | ---: | --- | --- | --- |
| `grossglockner` | Großglockner | nature | peak | 1 | 12.69385 | 47.074528 | Kals am Großglockner (70712) | [Q3388](https://www.wikidata.org/wiki/Special:PermanentLink/2546874636#P625) | [3798 m](https://www.wikidata.org/wiki/Special:PermanentLink/2546874636#Q3388$5CC6302B-5374-4E4E-8273-9AE3A0A84239) · [Austrian Map](https://www.wikidata.org/wiki/Q23196) |
| `grossvenediger` | Großvenediger | nature | peak | 1 | 12.346389 | 47.108889 | Prägraten am Großvenediger (70723) | [Q697907](https://www.wikidata.org/wiki/Special:PermanentLink/2565265255#P625) | [3657 m](https://www.wikidata.org/wiki/Special:PermanentLink/2565265255#Q697907$5F40E160-64FA-46D5-9587-2C44775713A8) · [Austrian Map](https://www.wikidata.org/wiki/Q23196) |
| `weisskugel` | Weißkugel | nature | peak | 2 | 10.726096 | 46.797819 | Sölden (70220) | [Q701816](https://www.wikidata.org/wiki/Special:PermanentLink/2565122521#P625) | [3738 m](https://www.wikidata.org/wiki/Special:PermanentLink/2565122521#Q701816$6A3C9B36-4BA8-4D70-8D6C-850EBB339858) · [Austrian Map](https://www.wikidata.org/wiki/Q23196) |
| `schesaplana` | Schesaplana | nature | peak | 2 | 9.707361 | 47.053846 | Brand (80105) | [Q15241](https://www.wikidata.org/wiki/Special:PermanentLink/2558530052#P625) | [2965 m](https://www.wikidata.org/wiki/Special:PermanentLink/2558530052#Q15241$40D00B66-FD44-4188-9AD6-781370034465) · [VOGIS](https://www.wikidata.org/wiki/Q2533479) |
| `parseierspitze` | Parseierspitze | nature | peak | 2 | 10.478229 | 47.1742699 | Grins (70607) | [Q697931](https://www.wikidata.org/wiki/Special:PermanentLink/2566053238#P625) | [3036 m](https://www.wikidata.org/wiki/Special:PermanentLink/2566053238#Q697931$76F3AE8C-BCEC-4525-9AA4-48AD81319473) · [tiris](https://www.wikidata.org/wiki/Q20183069) |
| `rote-wand` | Rote Wand | nature | peak | 2 | 9.985097 | 47.186342 | Sonntag (80124) | [Q688481](https://www.wikidata.org/wiki/Special:PermanentLink/2550080629#P625) | [2703.0 m](https://www.wikidata.org/wiki/Special:PermanentLink/2550080629#Q688481$1f61f3dc-41cc-ab70-2fc7-30f402d94221) · [VOGIS](https://www.wikidata.org/wiki/Q2533479) |
| `hoher-ifen` | Hoher Ifen | nature | peak | 2 | 10.1004539 | 47.3545272 | Mittelberg (80228) | [Q315293](https://www.wikidata.org/wiki/Special:PermanentLink/2498881675#P625) | [2230 m](https://www.wikidata.org/wiki/Special:PermanentLink/2498881675#Q315293$3CAD9EF3-6AEA-4C5B-9DDB-8FC57990E193) · [VOGIS](https://www.wikidata.org/wiki/Q2533479) |
| `oetscher` | Ötscher | nature | peak | 2 | 15.202166666666667 | 47.862 | Gaming (32001) | [Q307436](https://www.wikidata.org/wiki/Special:PermanentLink/2499683098#P625) | [1893 m](https://www.wikidata.org/wiki/Special:PermanentLink/2499683098#Q307436$155ADA32-1C0A-4C3D-AC38-42CB991A8ADF) · [NÖ Atlas](https://atlas.noe.gv.at/) |
| `heukuppe` | Heukuppe | nature | peak | 2 | 15.6894731 | 47.6889865 | Neuberg an der Mürz (62144) | [Q21871661](https://www.wikidata.org/wiki/Special:PermanentLink/2498924237#P625) | [2007 m](https://www.wikidata.org/wiki/Special:PermanentLink/2498924237#Q21871661$626e4db7-4bf0-03ca-ad1a-fbab237e8935) · [Austrian Map](https://www.wikidata.org/wiki/Q23196) |
| `hochobir` | Hochobir | nature | peak | 2 | 14.4872 | 46.5061 | Gallizien (20806) | [Q460659](https://www.wikidata.org/wiki/Special:PermanentLink/2517822087#P625) | [2139 m](https://www.wikidata.org/wiki/Special:PermanentLink/2517822087#Q460659$BD664AFF-94B3-4413-904C-FB5C843F504C) · [Austrian Map](https://www.wikidata.org/wiki/Q23196) |
| `hochlantsch` | Hochlantsch | nature | peak | 3 | 15.4242 | 47.3628 | Breitenau am Hochlantsch (62105) | [Q21871837](https://www.wikidata.org/wiki/Special:PermanentLink/2549974142#P625) | [1720 m](https://www.wikidata.org/wiki/Special:PermanentLink/2549974142#Q21871837$58A59CEA-F4CF-47D4-BCDD-113A80853DBA) · [Austrian Map](https://www.wikidata.org/wiki/Q23196) |
| `krimmler-wasserfaelle` | Krimmler Wasserfälle | nature | waterfall | 1 | 12.171388888889 | 47.198055555556 | Krimml (50607) | [Q639731](https://www.wikidata.org/wiki/Special:PermanentLink/2575171645#P625) | — |
| `eisriesenwelt` | Eisriesenwelt | nature | cave | 1 | 13.189722222222 | 47.502777777778 | Werfen (50424) | [Q254117](https://www.wikidata.org/wiki/Special:PermanentLink/2565116411#P625) | — |
| `dachstein-rieseneishoehle` | Dachstein-Rieseneishöhle | nature | cave | 2 | 13.7186 | 47.5348 | Obertraun (40712) | [Q23286](https://www.wikidata.org/wiki/Special:PermanentLink/2516823951#P625) | — |
| `lurgrotte` | Lurgrotte | nature | cave | 2 | 15.3796 | 47.227 | Semriach (60645) | [Q1275277](https://www.wikidata.org/wiki/Special:PermanentLink/2486313393#P625) | — |
| `vorderer-gosausee` | Vorderer Gosausee | nature | lake | 2 | 13.50451 | 47.52926 | Gosau (40706) | [Q21863773](https://www.wikidata.org/wiki/Special:PermanentLink/2515444602#P625) | — |
| `hallstaetter-see` | Hallstätter See | nature | lake | 1 | 13.660555555556 | 47.578611111111 | Hallstatt (40709) | [Q666705](https://www.wikidata.org/wiki/Special:PermanentLink/2529789780#P625) | — |
| `achensee` | Achensee | nature | lake | 2 | 11.716666666667 | 47.433333333333 | Eben am Achensee (70907) | [Q615711](https://www.wikidata.org/wiki/Special:PermanentLink/2529270931#P625) | — |
| `gruener-see` | Grüner See | nature | lake | 2 | 15.05583333 | 47.54166667 | Tragöß-Sankt Katharein (62148) | [Q5612902](https://www.wikidata.org/wiki/Special:PermanentLink/2575209067#P625) | — |
| `traunsee` | Traunsee | nature | lake | 2 | 13.8 | 47.866666666667 | Gmunden (40705) | [Q250907](https://www.wikidata.org/wiki/Special:PermanentLink/2517624998#P625) | — |
| `pasterze` | Pasterze | nature | glacier | 1 | 12.723333 | 47.085556 | Heiligenblut am Großglockner (20610) | [Q684169](https://www.wikidata.org/wiki/Special:PermanentLink/2573966346#P625) | — |
| `schloegener-schlinge` | Schlögener Schlinge | nature | river-bend | 2 | 13.86 | 48.4367 | Hofkirchen im Mühlkreis (41312) | [Q382367](https://www.wikidata.org/wiki/Special:PermanentLink/2344626868#P625) | — |
| `hochosterwitz` | Burg Hochosterwitz | culture | castle | 1 | 14.45241 | 46.75593 | St. Georgen am Längsee (20523) | [Q679248](https://www.wikidata.org/wiki/Special:PermanentLink/2574355195#P625) | — |
| `stift-melk` | Benediktinerstift Melk | culture | abbey | 1 | 15.33123 | 48.22843 | Melk (31524) | [Q660082](https://www.wikidata.org/wiki/Special:PermanentLink/2557764462#P625) | — |
| `stift-admont` | Stift Admont | culture | abbey | 2 | 14.46216 | 47.57502 | Admont (61253) | [Q667615](https://www.wikidata.org/wiki/Special:PermanentLink/2522327543#P625) | — |
| `stift-goettweig` | Stift Göttweig | culture | abbey | 2 | 15.612330555555555 | 48.36658888888889 | Furth bei Göttweig (31309) | [Q697421](https://www.wikidata.org/wiki/Special:PermanentLink/2557764472#P625) | — |
| `schloss-ambras` | Schloss Ambras | culture | palace | 2 | 11.434722222222 | 47.256666666667 | Innsbruck (70101) | [Q700764](https://www.wikidata.org/wiki/Special:PermanentLink/2566834190#P625) | — |
| `burg-kreuzenstein` | Burg Kreuzenstein | culture | castle | 3 | 16.3089 | 48.3792 | Leobendorf (31216) | [Q669642](https://www.wikidata.org/wiki/Special:PermanentLink/2574355191#P625) | — |
| `festung-kufstein` | Festung Kufstein | culture | fortress | 2 | 12.169138888889 | 47.581222222222 | Kufstein (70513) | [Q700709](https://www.wikidata.org/wiki/Special:PermanentLink/2574355230#P625) | — |
| `stephansdom` | Stephansdom | culture | church | 1 | 16.373256 | 48.208427 | Wien (90001) | [Q5943](https://www.wikidata.org/wiki/Special:PermanentLink/2565136867#P625) | — |
| `hundertwasserhaus` | Hundertwasserhaus | culture | residential-building | 2 | 16.3939 | 48.2075 | Wien (90001) | [Q493126](https://www.wikidata.org/wiki/Special:PermanentLink/2513533631#P625) | — |
| `basilika-mariazell` | Basilika Mariazell | culture | church | 1 | 15.318611111111 | 47.772777777778 | Mariazell (62142) | [Q669743](https://www.wikidata.org/wiki/Special:PermanentLink/2550078837#P625) | — |
| `hohensalzburg` | Festung Hohensalzburg | culture | fortress | 1 | 13.0473 | 47.795 | Salzburg (50101) | [Q679292](https://www.wikidata.org/wiki/Special:PermanentLink/2574355197#P625) | — |
| `schoenbrunn` | Schloss Schönbrunn | culture | palace | 1 | 16.31227 | 48.18479 | Wien (90001) | [Q131330](https://www.wikidata.org/wiki/Special:PermanentLink/2574732521#P625) | — |
| `goldenes-dachl` | Goldenes Dachl | culture | oriel | 2 | 11.3933 | 47.2686 | Innsbruck (70101) | [Q700208](https://www.wikidata.org/wiki/Special:PermanentLink/2569278038#P625) | — |
| `grazer-uhrturm` | Grazer Uhrturm | culture | clock-tower | 2 | 15.43771 | 47.07356 | Graz (60101) | [Q353239](https://www.wikidata.org/wiki/Special:PermanentLink/2489455607#P625) | — |
| `esterhazy` | Schloss Esterházy | culture | palace | 1 | 16.51928 | 47.84648 | Eisenstadt (10101) | [Q686787](https://www.wikidata.org/wiki/Special:PermanentLink/2512723761#P625) | — |
| `burg-forchtenstein` | Burg Forchtenstein | culture | castle | 2 | 16.331688888888888 | 47.709738888888886 | Forchtenstein (10602) | [Q877030](https://www.wikidata.org/wiki/Special:PermanentLink/2574355285#P625) | — |
| `schattenburg` | Schattenburg | culture | castle | 3 | 9.59934 | 47.2365 | Feldkirch (80404) | [Q690288](https://www.wikidata.org/wiki/Special:PermanentLink/2574355208#P625) | — |
| `grossglockner-hochalpenstrasse` | Großglockner-Hochalpenstraße | technology | road | 1 | 12.84222222 | 47.0825 | Rauris (50617) | [Q694270](https://www.wikidata.org/wiki/Special:PermanentLink/2550081220#P625) | — |
| `wiener-riesenrad` | Wiener Riesenrad | technology | ferris-wheel | 1 | 16.395919444444445 | 48.21683055555555 | Wien (90001) | [Q697578](https://www.wikidata.org/wiki/Special:PermanentLink/2432271267#P625) | — |
| `bergisel-schanze` | Bergiselschanze | technology | ski-jump | 2 | 11.399166666667 | 47.248888888889 | Innsbruck (70101) | [Q672833](https://www.wikidata.org/wiki/Special:PermanentLink/2461641573#P625) | — |
| `kraftwerk-kaprun` | Kraftwerk Kaprun | technology | power-plant | 2 | 12.7214 | 47.1786 | Kaprun (50606) | [Q1786130](https://www.wikidata.org/wiki/Special:PermanentLink/1936795872#P625) | — |
| `kalte-rinne-viadukt` | Kalte-Rinne-Viadukt | technology | railway-viaduct | 2 | 15.80565 | 47.65725 | Breitenstein (31805) | [Q83353732](https://www.wikidata.org/wiki/Special:PermanentLink/2550707871#P625) | — |
| `koelnbrein-staumauer` | Kölnbrein-Staumauer | technology | dam | 2 | 13.33952 | 47.07939 | Malta (20619) | [Q378432](https://www.wikidata.org/wiki/Special:PermanentLink/2485202114#P625) | — |
| `europabruecke` | Europabrücke | technology | bridge | 2 | 11.401944 | 47.202222 | Schönberg im Stubaital (70350) | [Q520543](https://www.wikidata.org/wiki/Special:PermanentLink/2419075050#P625) | — |
| `schafbergbahn` | Schafbergbahn | technology | railway | 2 | 13.4304 | 47.7565 | St. Gilgen (50330) | [Q871828](https://www.wikidata.org/wiki/Special:PermanentLink/2220640766#P625) | — |
| `arlberg-strassentunnel` | Arlberg Straßentunnel | technology | road-tunnel | 2 | 10.186388888888889 | 47.12694444444445 | Klösterle (80112) | [Q669602](https://www.wikidata.org/wiki/Special:PermanentLink/2443346859#P625) | — |
| `erzberg` | Erzberg | technology | mine | 1 | 14.911666666667 | 47.525 | Eisenerz (61101) | [Q700232](https://www.wikidata.org/wiki/Special:PermanentLink/2568096467#P625) | — |
| `zwentendorf` | Kernkraftwerk Zwentendorf | technology | power-plant | 2 | 15.8847 | 48.3544 | Zwentendorf an der Donau (32141) | [Q593463](https://www.wikidata.org/wiki/Special:PermanentLink/2549145024#P625) | — |

## Verification

The curation test reads the table and the [pinned YAML](../curation/wonders.yaml).
With the original Wikidata responses available, set `ATLAS_TEST_LANDMARK_WIKIDATA_DIR` to
the directory containing `<QID>-<revision>.json` files to check the source bytes and claims.
For the spatial checks, set `ATLAS_TEST_LANDMARK_RELEASE` to the Austrian release directory
and `ATLAS_TEST_LANDMARK_JDBC_URL` to its publishing database.

```bash
./mvnw -B -pl atlas-cli -am -Dtest=WonderFactsCurationTest -Dsurefire.failIfNoSpecifiedTests=false test
```

The published wonder layer merges a curated item with an existing statistical wonder when the
Wikidata site matches. Großglockner therefore appears as the recorded highest peak with its
curated description. The highest DEM cell remains a separate measurement. The release
credits Wikidata for the coordinates and labels, and BEV for municipal associations.
