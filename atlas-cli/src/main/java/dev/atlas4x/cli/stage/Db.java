package dev.atlas4x.cli.stage;

import java.io.IOException;
import java.io.Reader;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import javax.sql.DataSource;
import org.postgresql.PGConnection;

/** Small JDBC helper for staging (plain SQL; scripts may contain several statements). */
public final class Db {

    private final DataSource ds;

    public Db(DataSource ds) {
        this.ds = ds;
    }

    public DataSource dataSource() {
        return ds;
    }

    /** Executes SQL (one or more statements separated by semicolons, no parameters). */
    public void exec(String sql) throws SQLException {
        try (Connection c = ds.getConnection(); Statement st = c.createStatement()) {
            st.execute(sql);
        }
    }

    public int update(String sql, Object... params) throws SQLException {
        try (Connection c = ds.getConnection(); PreparedStatement ps = c.prepareStatement(sql)) {
            bind(ps, params);
            return ps.executeUpdate();
        }
    }

    public List<Map<String, Object>> query(String sql, Object... params) throws SQLException {
        try (Connection c = ds.getConnection(); PreparedStatement ps = c.prepareStatement(sql)) {
            bind(ps, params);
            try (ResultSet rs = ps.executeQuery()) {
                ResultSetMetaData md = rs.getMetaData();
                List<Map<String, Object>> rows = new ArrayList<>();
                while (rs.next()) {
                    Map<String, Object> row = new LinkedHashMap<>();
                    for (int i = 1; i <= md.getColumnCount(); i++) {
                        row.put(md.getColumnLabel(i), plain(rs.getObject(i)));
                    }
                    rows.add(row);
                }
                return rows;
            }
        }
    }

    public Map<String, Object> one(String sql, Object... params) throws SQLException {
        List<Map<String, Object>> rows = query(sql, params);
        if (rows.size() != 1) {
            throw new SQLException("Expected one row, got " + rows.size() + ": " + sql);
        }
        return rows.getFirst();
    }

    public Object scalar(String sql, Object... params) throws SQLException {
        return one(sql, params).values().iterator().next();
    }

    public long count(String sql, Object... params) throws SQLException {
        Object v = scalar(sql, params);
        return v == null ? 0 : ((Number) v).longValue();
    }

    public boolean tableExists(String schema, String table) throws SQLException {
        return count("SELECT count(*) FROM information_schema.tables WHERE table_schema = ? AND table_name = ?",
                schema, table) > 0;
    }

    /** {@code COPY <table> FROM STDIN} with the given COPY options (e.g. "(FORMAT csv, HEADER true)"). */
    public long copyIn(String table, String options, Reader data) throws SQLException, IOException {
        try (Connection c = ds.getConnection()) {
            return c.unwrap(PGConnection.class).getCopyAPI().copyIn("COPY " + table + " FROM STDIN " + options, data);
        }
    }

    /** JDBC values → plain Java values that serialise to JSON (arrays → lists, jsonb/other → text). */
    static Object plain(Object v) throws SQLException {
        if (v == null || v instanceof Number || v instanceof String || v instanceof Boolean) {
            return v;
        }
        if (v instanceof java.sql.Array a) {
            List<Object> out = new ArrayList<>();
            for (Object o : (Object[]) a.getArray()) {
                out.add(plain(o));
            }
            return out;
        }
        if (v instanceof org.postgresql.util.PGobject o) {
            return o.getValue();
        }
        return v.toString();
    }

    private static void bind(PreparedStatement ps, Object... params) throws SQLException {
        for (int i = 0; i < params.length; i++) {
            ps.setObject(i + 1, params[i]);
        }
    }

    /** Quotes an SQL identifier. */
    public static String ident(String s) {
        return "\"" + s.replace("\"", "\"\"") + "\"";
    }

    /** Quotes an SQL string literal. */
    public static String lit(String s) {
        return "'" + s.replace("'", "''") + "'";
    }
}
