package dev.atlas4x.cli.common;

import com.fasterxml.jackson.annotation.JsonInclude;
import tools.jackson.core.StreamReadFeature;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.MapperFeature;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.SerializationFeature;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.dataformat.yaml.YAMLMapper;

/** Jackson 3 mappers for registry/world YAML and deterministic JSON output (lock, provenance, reports). */
public final class Mappers {

    /** Lenient YAML: sources.yaml carries descriptive fields that the pipeline does not model. */
    public static final ObjectMapper YAML_LENIENT = YAMLMapper.builder()
            .disable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES)
            .enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION)
            .build();

    /** Strict YAML: world definitions are ours, typos must fail. */
    public static final ObjectMapper YAML_STRICT = YAMLMapper.builder()
            .enable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES)
            .enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION)
            .build();

    /** Pretty JSON, fields in declaration order (records) or {@code @JsonPropertyOrder}, nulls omitted. */
    public static final ObjectMapper JSON = JsonMapper.builder()
            .enable(SerializationFeature.INDENT_OUTPUT)
            .disable(MapperFeature.SORT_PROPERTIES_ALPHABETICALLY)
            .disable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES)
            .changeDefaultPropertyInclusion(incl -> JsonInclude.Value.construct(JsonInclude.Include.NON_NULL,
                    JsonInclude.Include.NON_NULL))
            .build();

    private Mappers() {
    }

    /** Pretty JSON with a trailing newline. */
    public static String toJson(Object value) {
        return JSON.writeValueAsString(value) + "\n";
    }
}
