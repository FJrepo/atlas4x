package dev.atlas4x.cli.stage;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.Reader;
import java.nio.charset.Charset;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.SQLException;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * Loads a delimited text file with a header row into a table of text columns via {@code COPY … FROM STDIN}.
 * Column names are laundered (lower case ASCII, {@code [a-z0-9_]}); blank or duplicate names get a suffix.
 * Typing and normalisation happen afterwards in SQL.
 */
public final class CsvLoader {

    private CsvLoader() {
    }

    /** Loads {@code file} into {@code schema.table} (dropped first). Returns the number of rows. */
    public static long load(Db db, Path file, Charset charset, char delimiter, String schema, String table)
            throws IOException, SQLException {
        List<String> columns;
        try (BufferedReader r = Files.newBufferedReader(file, charset)) {
            String header = r.readLine();
            if (header == null) {
                throw new IOException("Empty file " + file);
            }
            columns = launder(splitHeader(stripBom(header), delimiter));
        }
        StringBuilder ddl = new StringBuilder("DROP TABLE IF EXISTS " + schema + "." + table + "; CREATE TABLE "
                + schema + "." + table + " (");
        for (int i = 0; i < columns.size(); i++) {
            ddl.append(i == 0 ? "" : ", ").append(Db.ident(columns.get(i))).append(" text");
        }
        db.exec(ddl.append(")").toString());
        try (Reader in = Files.newBufferedReader(file, charset)) {
            Reader data = skipBom(in);
            return db.copyIn(schema + "." + table, "(FORMAT csv, HEADER true, DELIMITER " + Db.lit(String.valueOf(delimiter))
                    + ", ENCODING 'UTF8')", data);
        }
    }

    static List<String> splitHeader(String header, char delimiter) {
        List<String> out = new ArrayList<>();
        StringBuilder cur = new StringBuilder();
        boolean quoted = false;
        for (int i = 0; i < header.length(); i++) {
            char c = header.charAt(i);
            if (c == '"') {
                quoted = !quoted;
            } else if (c == delimiter && !quoted) {
                out.add(cur.toString());
                cur.setLength(0);
            } else {
                cur.append(c);
            }
        }
        out.add(cur.toString());
        return out;
    }

    static List<String> launder(List<String> raw) {
        List<String> out = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        for (int i = 0; i < raw.size(); i++) {
            String s = Normalizer.normalize(raw.get(i).trim(), Normalizer.Form.NFD).replaceAll("\\p{M}", "")
                    .toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9]+", "_").replaceAll("^_+|_+$", "");
            if (s.isEmpty()) {
                s = "col_" + (i + 1);
            }
            if (Character.isDigit(s.charAt(0))) {
                s = "c_" + s;
            }
            String base = s;
            int n = 2;
            while (!seen.add(s)) {
                s = base + "_" + n++;
            }
            out.add(s);
        }
        return out;
    }

    private static String stripBom(String s) {
        return s.startsWith("﻿") ? s.substring(1) : s;
    }

    private static Reader skipBom(Reader in) throws IOException {
        BufferedReader br = in instanceof BufferedReader b ? b : new BufferedReader(in);
        br.mark(1);
        if (br.read() != 0xFEFF) {
            br.reset();
        }
        return br;
    }
}
