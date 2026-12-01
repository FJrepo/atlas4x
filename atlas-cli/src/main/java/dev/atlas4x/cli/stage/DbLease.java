package dev.atlas4x.cli.stage;

import java.sql.Connection;
import java.sql.SQLException;

/** A database-scoped advisory lock held on a dedicated connection until the operation finishes. */
public final class DbLease implements AutoCloseable {
    private final Connection connection;
    private final String key;
    private final boolean shared;

    private DbLease(Db db, String key, boolean shared) throws SQLException {
        this.connection = db.dataSource().getConnection();
        this.key = "atlas4x:" + key;
        this.shared = shared;
        try {
            execute("lock");
        } catch (SQLException | RuntimeException e) {
            connection.close();
            throw e;
        }
    }

    public static DbLease exclusive(Db db, String key) throws SQLException {
        return new DbLease(db, key, false);
    }

    public static DbLease shared(Db db, String key) throws SQLException {
        return new DbLease(db, key, true);
    }

    private void execute(String action) throws SQLException {
        try (var ps = connection.prepareStatement("SELECT pg_advisory_" + action + (shared ? "_shared" : "")
                + "(hashtextextended(?, 0))")) {
            ps.setString(1, key);
            ps.execute();
        }
    }

    @Override
    public void close() throws SQLException {
        try (connection) {
            execute("unlock");
        }
    }
}
