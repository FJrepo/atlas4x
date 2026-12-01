package dev.atlas4x.cli.diff;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.atlas4x.cli.AtlasCommand;
import dev.atlas4x.cli.common.Files2;
import dev.atlas4x.cli.release.ReleaseReader;
import dev.atlas4x.cli.release.SyntheticRelease;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import picocli.CommandLine;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

class DiffCommandTest {

    @TempDir
    Path tmp;

    @Test
    void comparesByHexAndReportsMoversTransitionsFilesAndIdentity() throws Exception {
        Path a = SyntheticRelease.write(tmp.resolve("a"));
        Path b = SyntheticRelease.write(tmp.resolve("b"), new SyntheticRelease.Variant(
                "synthetic-test+rules-0.2.0", true, true, Map.of(SyntheticRelease.CENTER, 5000.0)));
        int center = ReleaseReader.read(b).indexOf(SyntheticRelease.CENTER).orElseThrow();
        Path terrain = b.resolve("tiles/terrain.class.json");
        var terrainJson = SyntheticRelease.readJson(terrain);
        ((ArrayNode) terrainJson.get("values")).set(center, "hills");
        SyntheticRelease.writeJson(terrain, terrainJson);

        setManifest(a, "sha256:" + "a".repeat(64), "rules-0.1.0", null, "a-only.txt");
        setManifest(b, "sha256:" + "b".repeat(64), "rules-0.2.0", "tiles/terrain.class.json", "b-only.txt");

        var diff = new ReleaseDiff(ReleaseReader.read(a), ReleaseReader.read(b));
        String report = diff.markdown(id -> null);
        assertEquals(report, diff.markdown(id -> null));
        assertTrue(report.contains("| Ruleset | rules-0.1.0 | rules-0.2.0 |"), report);
        assertTrue(report.contains("| Facts digest | sha256:" + "a".repeat(64) + " | sha256:" + "b".repeat(64)), report);
        assertTrue(report.contains("### pop.total\n\nTiles changed: 3."), report);
        assertTrue(report.contains("| " + SyntheticRelease.CENTER.key() + " | Bregenz | 4860 | 5000 | 140 |"), report);
        assertTrue(report.contains("| valley | hills | 1 |"), report);
        assertTrue(report.contains("| Changed | tiles/terrain.class.json |"), report);
        assertTrue(report.contains("| Added | b-only.txt |"), report);
        assertTrue(report.contains("| Removed | a-only.txt |"), report);
    }

    @Test
    void writesMarkdownAndLinksRenderedPngs() throws Exception {
        Path a = SyntheticRelease.write(tmp.resolve("a"));
        Path b = SyntheticRelease.write(tmp.resolve("b"), new SyntheticRelease.Variant(
                "synthetic-changed", false, false, Map.of(SyntheticRelease.CENTER, 7000.0)));
        Path report = tmp.resolve("my report.md");
        StringWriter stdout = new StringWriter();
        StringWriter stderr = new StringWriter();
        int result = new CommandLine(new AtlasCommand()).setOut(new PrintWriter(stdout)).setErr(new PrintWriter(stderr))
                .execute("diff", "--a", a.toString(), "--b", b.toString(), "--out", report.toString(), "--renders");
        assertEquals(0, result, stderr.toString());
        assertEquals("", stdout.toString());
        assertTrue(Files.readString(report).contains("[Delta map](my%20report.md-renders/pop.total.png)"));
        assertTrue(Files.size(tmp.resolve("my report.md-renders/pop.total.png")) > 100);
    }

    private static void setManifest(Path release, String digest, String ruleset, String changed, String extra)
            throws Exception {
        Path manifest = release.resolve("manifest.json");
        ObjectNode json = (ObjectNode) SyntheticRelease.readJson(manifest);
        json.put("factsDigest", digest);
        json.put("ruleset", ruleset);
        ObjectNode files = (ObjectNode) json.get("files");
        if (changed != null) {
            files.put(changed, "sha256:" + Files2.sha256(release.resolve(changed)));
        }
        Files.writeString(release.resolve(extra), extra);
        files.put(extra, "sha256:" + Files2.sha256(extra));
        SyntheticRelease.writeJson(manifest, json);
    }
}
