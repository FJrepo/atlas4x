package dev.atlas4x.cli.publish;

import dev.atlas4x.cli.common.Mappers;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.concurrent.Callable;
import picocli.CommandLine.Command;
import picocli.CommandLine.Option;
import tools.jackson.databind.JsonNode;

/** Publishes the public site's advisor asset metadata from the local production metadata. */
@Command(name = "public-advisors", mixinStandardHelpOptions = true,
        description = "Publish the public advisor portrait metadata.")
public class PublicAdvisorsCommand implements Callable<Integer> {
    @Option(names = "--input", required = true)
    Path input;

    @Option(names = "--output", required = true)
    Path output;

    @Override
    public Integer call() throws Exception {
        var source = Mappers.JSON.readTree(input);
        var advisors = source.path("advisors");
        if (source.path("formatVersion").asInt() != 1 || !advisors.isArray() || advisors.isEmpty()) {
            throw new IllegalArgumentException("Invalid advisor asset metadata");
        }
        var metadata = Mappers.JSON.createObjectNode();
        metadata.put("formatVersion", 1);
        metadata.put("note", "Fictional advisors with AI-generated portraits. Any resemblance to real persons is unintended.");
        metadata.put("licence", "CC0-1.0");
        metadata.put("licenceUrl", "https://creativecommons.org/publicdomain/zero/1.0/");
        var entries = metadata.putArray("advisors");
        for (JsonNode advisor : advisors) {
            var entry = entries.addObject();
            for (String field : new String[] {"id", "name", "title", "character"}) {
                if (!advisor.hasNonNull(field)) {
                    throw new IllegalArgumentException("Advisor is missing " + field);
                }
                entry.set(field, advisor.get(field));
            }
            var image = advisor.path("image");
            if (!image.path("files").isObject()) {
                throw new IllegalArgumentException("Advisor is missing image.files");
            }
            var publicImage = entry.putObject("image");
            for (String field : new String[] {"files", "focalPoint", "alt"}) {
                if (image.hasNonNull(field)) {
                    publicImage.set(field, image.get(field));
                }
            }
        }
        Files.writeString(output, Mappers.JSON.writerWithDefaultPrettyPrinter().writeValueAsString(metadata) + "\n",
                StandardOpenOption.CREATE_NEW);
        return 0;
    }
}
