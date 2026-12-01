package dev.atlas4x.cli.release;

import java.nio.file.Path;
import java.util.List;

/** A release directory does not follow docs/release-format.md; carries every problem found. */
public class ReleaseFormatException extends Exception {

    private final transient List<String> problems;

    public ReleaseFormatException(Path dir, List<String> problems) {
        super(message(dir, problems));
        this.problems = List.copyOf(problems);
    }

    public List<String> problems() {
        return problems;
    }

    private static String message(Path dir, List<String> problems) {
        StringBuilder sb = new StringBuilder("invalid release ").append(dir).append(" (")
                .append(problems.size()).append(problems.size() == 1 ? " problem" : " problems").append("):");
        for (String p : problems) {
            sb.append(System.lineSeparator()).append("  - ").append(p);
        }
        return sb.toString();
    }
}
