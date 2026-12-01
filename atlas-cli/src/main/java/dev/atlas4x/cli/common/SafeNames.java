package dev.atlas4x.cli.common;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.regex.Pattern;

/**
 * One validation for every name that comes from a file we do not fully control (sources.yaml, worlds/*.yaml, lock
 * files, downloaded headers) before it becomes part of a path or an SQL identifier. Each check throws
 * {@link IllegalArgumentException} with the offending value.
 */
public final class SafeNames {

    /** World, source and asset ids: lower-case kebab, starting with a letter or digit. */
    static final Pattern ID = Pattern.compile("[a-z0-9][a-z0-9-]{0,63}");
    /** File names in the raw cache: one path segment of letters, digits, '.', '_', '-', '+', not starting with '.'. */
    static final Pattern BASENAME = Pattern.compile("[A-Za-z0-9_][A-Za-z0-9._+-]{0,199}");
    /** SQL identifiers built from data: lower-case, unquoted-safe, at most 63 bytes (PostgreSQL NAMEDATALEN). */
    static final Pattern SQL_IDENTIFIER = Pattern.compile("[a-z_][a-z0-9_]{0,62}");

    private SafeNames() {
    }

    /** A world id ({@code worlds/<id>.yaml}); validated before the file is opened. */
    public static String worldId(String id) {
        return match(ID, id, "world id");
    }

    /** A registry source id or asset id (used in cache paths and staging schema names). */
    public static String id(String id, String what) {
        return match(ID, id, what);
    }

    /** A single file name: no separators, no {@code ..}, no leading dot, no control or shell characters. */
    public static String basename(String name) {
        match(BASENAME, name, "file name");
        if (name.contains("..")) {
            throw new IllegalArgumentException("file name must not contain '..': " + name);
        }
        return name;
    }

    /** An SQL identifier derived from data (e.g. a CSV header); never quoted, so it must be plain. */
    public static String sqlIdentifier(String name) {
        return match(SQL_IDENTIFIER, name, "SQL identifier");
    }

    /**
     * {@code root.resolve(parts…)}, normalised and checked to stay inside {@code root}.
     * Existing symbolic links at or below {@code root} are rejected, including dangling links.
     */
    public static Path within(Path root, String... parts) {
        Path base = root.toAbsolutePath().normalize();
        Path p = base;
        for (String part : parts) {
            p = p.resolve(part);
        }
        p = p.normalize();
        if (!p.startsWith(base) || p.equals(base)) {
            throw new IllegalArgumentException("path escapes " + base + ": " + String.join("/", parts));
        }
        for (Path component = base; ; component = component.resolve(p.getName(component.getNameCount()))) {
            try {
                if (Files.readAttributes(component, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS)
                        .isSymbolicLink()) {
                    throw new IllegalArgumentException("symbolic link in path: " + component);
                }
            } catch (NoSuchFileException e) {
                // The remaining components will be created below this directory.
                break;
            } catch (IOException e) {
                throw new IllegalArgumentException("cannot check path component " + component, e);
            }
            if (component.equals(p)) {
                break;
            }
        }
        return p;
    }

    private static String match(Pattern p, String value, String what) {
        if (value == null || !p.matcher(value).matches()) {
            throw new IllegalArgumentException("invalid " + what + ": " + (value == null ? "null" : "'" + value + "'"));
        }
        return value;
    }
}
