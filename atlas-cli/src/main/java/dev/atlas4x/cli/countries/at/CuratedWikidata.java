package dev.atlas4x.cli.countries.at;

import dev.atlas4x.cli.common.InputLineage.Input;
import dev.atlas4x.cli.common.Mappers;
import dev.atlas4x.cli.release.Model.Label;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

/** Reviewed Wikidata entity revisions transcribed into the repository's Austrian landmark curation. */
final class CuratedWikidata {
    private static final String FILE = "curation/wonders.yaml";
    static final String SOURCE = "wikidata";
    static final String ASSET = "curated-revision";

    private CuratedWikidata() {
    }

    record Curated(String id, String qid, long revision, String revisionSha256, double lon, double lat,
            Label name, Label reason) {
        Curated {
            if (id == null || !id.matches("[a-z][a-z0-9-]+") || qid == null || !qid.matches("Q[1-9][0-9]*")
                    || revision <= 0 || revisionSha256 == null || !revisionSha256.matches("[0-9a-f]{64}")
                    || !Double.isFinite(lon) || Math.abs(lon) > 180 || !Double.isFinite(lat) || Math.abs(lat) > 90) {
                throw new IllegalArgumentException("Invalid curated Wikidata entry " + id + " (" + qid + ")");
            }
        }

        Input input() {
            return new Input(SOURCE, ASSET, qid + "-" + revision + ".json", revisionSha256);
        }
    }

    static List<Curated> load(Path root) throws IOException {
        return List.of(Mappers.YAML_STRICT.readValue(Files.readString(root.resolve(FILE)), Curated[].class));
    }
}
