package dev.atlas4x.cli.render;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import dev.atlas4x.cli.release.Release;
import dev.atlas4x.cli.release.ReleaseAliases;
import dev.atlas4x.cli.release.ReleaseReader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

/**
 * Label checks on the published Austria release, the views of the reference renders. The release is the one the
 * {@code at} alias in {@code data/releases/aliases.json} points at; skipped when none is installed (data is never
 * committed). Set
 * {@code -Datlas.labels.print=true} to print the placed labels of every view.
 */
class RealReleaseLabelsTest {

    private static final Path RELEASES = Path.of("..", "data", "releases");
    private static final List<String> LINES = List.of("rivers", "borders-country", "roads-major", "rail");
    private static Release release;

    @BeforeAll
    static void read() throws Exception {
        String id = Files.isRegularFile(RELEASES.resolve(ReleaseAliases.FILE))
                ? ReleaseAliases.read(RELEASES).get("at") : null;
        Path at = id == null ? null : RELEASES.resolve(id);
        if (at != null && Files.isRegularFile(at.resolve("manifest.json"))) {
            release = ReleaseReader.read(at);
        }
    }

    private static List<String> placed(String lens, String area, Double pad) throws Exception {
        AdminArea adminArea = area == null ? null : AdminArea.from(release, AdminArea.find(release.units(), area));
        double[] bbox = adminArea == null ? null : adminArea.bbox(release, pad);
        List<Scene.SceneEdge> edges = "passable".equals(lens)
                ? CorridorEdges.read(release).edges().stream().filter(Scene.SceneEdge::keyEdge).toList() : null;
        Scene scene = LensScene.build(release, release.lens(lens), new LensScene.Options("en", bbox, true, LINES,
                null, edges, area, null, adminArea));
        MapRenderer renderer = new MapRenderer(scene, 1600);
        renderer.render();
        List<String> names = new ArrayList<>();
        renderer.placedLabels().forEach(p -> names.add(p.name()));
        if (area == null || "Kärnten".equals(area)) {
            var klagenfurt = renderer.placedLabels().stream()
                    .filter(p -> p.name().equals("Klagenfurt am Wörthersee")).findFirst().orElseThrow();
            var villach = renderer.placedLabels().stream()
                    .filter(p -> p.name().equals("Villach")).findFirst().orElseThrow();
            assertTrue(!klagenfurt.textArea().intersects(villach.dotArea()),
                    "Klagenfurt's label clears the Villach dot");
        }
        if (Boolean.getBoolean("atlas.labels.print")) {
            System.out.println(area + " " + lens + " (" + names.size() + "): " + String.join(", ", names));
        }
        return names;
    }

    @Test
    void expectedTownsAppearAndBothLensesShowTheSameLabels() throws Exception {
        assumeTrue(release != null, "the Austria release is optional");
        Map<String, List<String>> expected = new TreeMap<>();
        expected.put("", List.of("Wien", "Graz", "Linz", "Salzburg", "Innsbruck", "Villach", "Dornbirn",
                "St. Pölten", "Eisenstadt", "Bregenz", "Klagenfurt am Wörthersee"));
        expected.put("Tirol", List.of("Innsbruck", "Reutte", "Lienz", "Imst", "Kufstein", "Schwaz"));
        expected.put("Salzburg", List.of("Salzburg", "Bischofshofen", "Zell am See", "Tamsweg", "Hallein"));
        expected.put("Steiermark", List.of("Graz", "Bruck an der Mur", "Judenburg", "Leoben"));
        expected.put("Kärnten", List.of("Klagenfurt am Wörthersee", "Villach", "Spittal an der Drau", "Wolfsberg",
                "St. Veit an der Glan"));
        expected.put("Wien", List.of("Wien", "Baden"));
        for (var e : expected.entrySet()) {
            String area = e.getKey().isEmpty() ? null : e.getKey();
            Double pad = "Wien".equals(area) ? 20_000.0 : null;
            List<String> terrain = placed("terrain", area, pad);
            List<String> passable = placed("passable", area, pad);
            assertEquals(terrain, passable, "labels of " + e.getKey() + " depend on the lens");
            for (String town : e.getValue()) {
                assertTrue(terrain.contains(town), town + " missing in " + e.getKey() + ": " + terrain);
            }
            if ("Tirol".equals(area)) {
                assertTrue(terrain.contains("Kitzbühel") || terrain.contains("St. Johann in Tirol"), terrain::toString);
            }
        }
    }

    @Test
    void partialTirolDoesNotPromoteStAntonOverBludenz() throws Exception {
        String id = Files.isRegularFile(RELEASES.resolve(ReleaseAliases.FILE))
                ? ReleaseAliases.read(RELEASES).get("fixture") : null;
        Path fixture = id == null ? null : RELEASES.resolve(id);
        assumeTrue(fixture != null && Files.isRegularFile(fixture.resolve("manifest.json")),
                "the published fixture is optional");
        var labels = LensScene.labels(ReleaseReader.read(fixture));
        var anton = labels.stream().filter(label -> label.text().equals("St. Anton am Arlberg")).findFirst().orElseThrow();
        var bludenz = labels.stream().filter(label -> label.text().equals("Bludenz")).findFirst().orElseThrow();
        assertEquals(6, anton.tier());
        assertEquals(3, bludenz.tier());
    }

    @Test
    void stateCountsAddUpToTheNationalCount() {
        assumeTrue(release != null, "the Austria release is optional");
        String[] owner = AdminArea.assign(release, "state");
        var terrain = release.values("terrain.class");
        int national = 0;
        int nationalGlacier = 0;
        Map<String, Integer> states = new TreeMap<>();
        Map<String, Integer> glacier = new TreeMap<>();
        for (int i = 0; i < release.tileCount(); i++) {
            if (!release.fog(i)) {
                national++;
                boolean ice = "glacier".equals(terrain.code(i));
                nationalGlacier += ice ? 1 : 0;
                if (owner[i] != null && "AT".equals(release.unit(owner[i]).iso())) {
                    states.merge(owner[i], 1, Integer::sum);
                    if (ice) {
                        glacier.merge(release.unit(owner[i]).name(), 1, Integer::sum);
                    }
                }
            }
        }
        if (Boolean.getBoolean("atlas.labels.print")) {
            System.out.println("glacier tiles: national " + nationalGlacier + ", by state " + glacier);
        }
        assertEquals(national, states.values().stream().mapToInt(Integer::intValue).sum(), states::toString);
        assertEquals(nationalGlacier, glacier.values().stream().mapToInt(Integer::intValue).sum(), glacier::toString);
    }
}
