package dev.atlas4x.cli.render;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.release.SyntheticRelease;
import dev.atlas4x.core.grid.Hex;
import io.quarkus.test.junit.main.LaunchResult;
import io.quarkus.test.junit.main.QuarkusMainLauncher;
import io.quarkus.test.junit.main.QuarkusMainTest;
import java.awt.image.BufferedImage;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import javax.imageio.ImageIO;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

@QuarkusMainTest
class RenderCommandTest {

    @TempDir
    Path tmp;

    @Test
    void renderTwiceGivesIdenticalBytes(QuarkusMainLauncher launcher) throws Exception {
        Path rel = SyntheticRelease.write(tmp.resolve("rel"));
        String sel = SyntheticRelease.CENTER.key();
        Path out1 = tmp.resolve("one.png");
        Path out2 = tmp.resolve("two.png");
        for (Path out : new Path[] {out1, out2}) {
            LaunchResult r = launcher.launch("render", "--release", rel.toString(), "--lens", "population",
                    "--width", "900", "--labels", "--lines", "rivers,borders-country", "--select", sel,
                    "--lang", "de", "--out", out.toString());
            assertEquals(0, r.exitCode(), r.getErrorOutput());
            assertTrue(r.getOutput().contains("wrote " + out), r.getOutput());
        }
        assertArrayEquals(Files.readAllBytes(out1), Files.readAllBytes(out2));
        BufferedImage img = ImageIO.read(out1.toFile());
        assertEquals(900, img.getWidth());
    }

    @Test
    void defaultLensBboxAndAllLines(QuarkusMainLauncher launcher) throws Exception {
        Path rel = SyntheticRelease.write(tmp.resolve("rel"));
        Path out = tmp.resolve("terrain.png");
        LaunchResult r = launcher.launch("render", "--release", rel.toString(), "--lines", "all",
                "--bbox", "4285000,2665000,4315000,2695000", "--width", "600", "--out", out.toString());
        assertEquals(0, r.exitCode(), r.getErrorOutput());
        assertTrue(r.getOutput().contains("lens terrain"), r.getOutput());
        assertEquals(600, ImageIO.read(out.toFile()).getWidth());
    }

    @Test
    void resolvesAnAreaWithoutBboxAndRejectsAmbiguousNames(QuarkusMainLauncher launcher) throws Exception {
        Path rel = SyntheticRelease.write(tmp.resolve("rel"));
        Path out = tmp.resolve("area.png");
        LaunchResult ambiguous = launcher.launch("render", "--release", rel.toString(), "--area", "Bregenz",
                "--out", out.toString());
        assertEquals(2, ambiguous.exitCode());
        assertTrue(ambiguous.getErrorOutput().contains("AT:bez:2026:802"));
        assertTrue(ambiguous.getErrorOutput().contains("AT:gem:2026:80207"));
        LaunchResult unknown = launcher.launch("render", "--release", rel.toString(), "--area", "Arlberg",
                "--out", out.toString());
        assertEquals(2, unknown.exitCode());
        assertTrue(unknown.getErrorOutput().contains("unknown --area"));
        LaunchResult padded = launcher.launch("render", "--release", rel.toString(), "--area", "horbranz",
                "--pad", "2000", "--out", out.toString());
        assertEquals(0, padded.exitCode(), padded.getErrorOutput());
        assertTrue(Files.exists(out));
        assertEquals(2, launcher.launch("render", "--release", rel.toString(), "--pad", "-1", "--area", "Hörbranz",
                "--out", out.toString()).exitCode());
    }

    @Test
    void usageErrors(QuarkusMainLauncher launcher) throws Exception {
        Path rel = SyntheticRelease.write(tmp.resolve("rel"));
        Path out = tmp.resolve("x.png");
        LaunchResult r = launcher.launch("render", "--release", rel.toString(), "--lens", "nope", "--out", out.toString());
        assertEquals(2, r.exitCode());
        assertTrue(r.getErrorOutput().contains("unknown lens 'nope'; lenses: terrain, elevation"), r.getErrorOutput());
        r = launcher.launch("render", "--release", rel.toString(), "--lines", "canals", "--out", out.toString());
        assertEquals(2, r.exitCode());
        assertTrue(r.getErrorOutput().contains("unknown line layer 'canals'"), r.getErrorOutput());
        assertEquals(2, launcher.launch("render", "--release", rel.toString(), "--lang", "fr", "--out",
                out.toString()).exitCode());
        assertEquals(2, launcher.launch("render", "--release", rel.toString(), "--width", "10", "--out",
                out.toString()).exitCode());
        assertEquals(2, launcher.launch("render", "--release", rel.toString(), "--bbox", "1,2,3", "--out",
                out.toString()).exitCode());
        assertEquals(2, launcher.launch("render", "--lens", "terrain").exitCode());
        r = launcher.launch("render", "--release", rel.toString(), "--corridor-mesh", "--out", out.toString());
        assertEquals(2, r.exitCode());
        assertTrue(r.getErrorOutput().contains("--corridor-mesh needs --corridors"), r.getErrorOutput());
        assertTrue(Files.notExists(out));
    }

    @Test
    void invalidReleaseIsExitCode1(QuarkusMainLauncher launcher) throws Exception {
        Path rel = SyntheticRelease.write(tmp.resolve("rel"));
        Files.delete(rel.resolve("lenses.json"));
        LaunchResult r = launcher.launch("render", "--release", rel.toString(), "--out", tmp.resolve("x.png").toString());
        assertEquals(1, r.exitCode());
        assertTrue(r.getErrorOutput().contains("lenses.json: required file is missing"), r.getErrorOutput());
    }

    @Test
    void diffPrintsSummary(QuarkusMainLauncher launcher) throws Exception {
        Path a = SyntheticRelease.write(tmp.resolve("a"));
        Hex inc = SyntheticRelease.baseHexes().get(12);
        Hex dec = SyntheticRelease.baseHexes().get(10);
        Path b = SyntheticRelease.write(tmp.resolve("b"), new SyntheticRelease.Variant("synthetic-b", true, true,
                Map.of(inc, SyntheticRelease.pop(inc) + 500, dec, SyntheticRelease.pop(dec) - 120)));
        Path out = tmp.resolve("diff.png");
        LaunchResult r = launcher.launch("render", "diff", "--a", a.toString(), "--b", b.toString(),
                "--metric", "pop.total", "--width", "800", "--out", out.toString());
        assertEquals(0, r.exitCode(), r.getErrorOutput());
        String s = r.getOutput();
        assertTrue(s.contains("tiles: common 19, only in A 1, only in B 1"), s);
        assertTrue(s.contains("changed: 2 of 19 common tiles; unchanged 14; no value in A or B 3"), s);
        assertTrue(s.contains("max increase: +500 at " + inc.key() + " (8,640 -> 9,140)"), s);
        assertTrue(s.contains("max decrease: -120 at " + dec.key() + " (6,000 -> 5,880)"), s);
        assertEquals(800, ImageIO.read(out.toFile()).getWidth());

        r = launcher.launch("render", "diff", "--a", a.toString(), "--b", b.toString(), "--metric", "pop.total",
                "--relative", "--out", tmp.resolve("rel.png").toString());
        assertEquals(0, r.exitCode(), r.getErrorOutput());
        assertTrue(r.getOutput().contains("max decrease: -2.0 % at " + dec.key()), r.getOutput());

        r = launcher.launch("render", "diff", "--a", a.toString(), "--b", b.toString(), "--metric", "nope",
                "--out", tmp.resolve("n.png").toString());
        assertEquals(1, r.exitCode());
        assertTrue(r.getErrorOutput().contains("metric 'nope' is not in release A"), r.getErrorOutput());
    }
}
