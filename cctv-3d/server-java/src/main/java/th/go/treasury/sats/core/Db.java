package th.go.treasury.sats.core;

import com.zaxxer.hikari.HikariConfig;
import com.zaxxer.hikari.HikariDataSource;
import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Array;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.SQLException;
import java.sql.Statement;
import java.sql.Timestamp;
import java.sql.Types;
import java.time.Instant;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Stream;
import org.postgresql.util.PGobject;
import org.postgresql.util.PSQLException;

/**
 * ฐานข้อมูล PostgreSQL — แปลงจาก src/db.js
 * ใช้ SQL ชุดเดียวกับฉบับ Node ได้ตรงๆ: รับตัวแปรแบบ $1, $2 … แล้วแปลงเป็น ? ของ JDBC ให้เอง
 * ส่งค่าแบบเดียวกับ node-pg (ส่งเป็นข้อความ ให้ PostgreSQL อนุมานชนิดจากบริบท) และคืนแถวเป็น {@link Row}
 * ชนิดที่คืน (ตรงกับ node-pg): int2/int4/float → Integer/Double · int8/numeric → String · json/jsonb → Map/List
 *   · timestamptz/timestamp/date → Instant · array → List · uuid/text → String · bool → Boolean · bytea → byte[]
 */
public final class Db {
  private Db() {}
  private static HikariDataSource ds;

  /** ผลการคิวรี: rows และจำนวนแถวที่ได้รับผล (rowCount) */
  public record Result(List<Row> rows, int rowCount) {
    public Row first() { return rows.isEmpty() ? null : rows.get(0); }
  }
  /** การเชื่อมต่อที่ใช้คิวรีได้ (ทั้งแบบทั่วไปและภายใน transaction) — เทียบกับ client ของ node-pg */
  public interface Q { Result query(String sql, Object... params); }
  @FunctionalInterface public interface TxFn<T> { T run(Q c) throws Exception; }

  public static synchronized void init() {
    if (ds != null) return;
    HikariConfig hc = new HikariConfig();
    String[] u = jdbcUrl(Config.databaseUrl);
    hc.setJdbcUrl(u[0]);
    if (u[1] != null) hc.setUsername(u[1]);
    if (u[2] != null) hc.setPassword(u[2]);
    hc.setMaximumPoolSize(10);
    hc.setPoolName("sats");
    ds = new HikariDataSource(hc);
  }
  public static void close() { if (ds != null) ds.close(); }

  /** postgres://user:pass@host:port/db?host=/cloudsql/... → jdbc:postgresql://... (รองรับ unix socket ของ Cloud SQL) */
  static String[] jdbcUrl(String url) {
    if (url.startsWith("jdbc:")) return new String[] {url, null, null};
    URI uri = URI.create(url.replaceFirst("^postgresql://", "postgres://"));
    String user = null, pass = null;
    if (uri.getRawUserInfo() != null) {
      String[] p = uri.getRawUserInfo().split(":", 2);
      user = dec(p[0]);
      if (p.length > 1) pass = dec(p[1]);
    }
    String host = uri.getHost() == null || uri.getHost().isEmpty() ? "localhost" : uri.getHost();
    int port = uri.getPort() > 0 ? uri.getPort() : 5432;
    String db = uri.getRawPath() == null ? "" : dec(uri.getRawPath().replaceFirst("^/", ""));
    // stringtype=unspecified: ส่งข้อความแบบไม่ระบุชนิดเหมือน node-pg · prepareThreshold=0: ไม่แคชแผนคิวรี (โครงสร้างตารางเปลี่ยนได้)
    StringBuilder sb = new StringBuilder("jdbc:postgresql://" + host + ":" + port + "/" + db + "?stringtype=unspecified&prepareThreshold=0");
    if (uri.getRawQuery() != null) {
      for (String kv : uri.getRawQuery().split("&")) {
        String[] p = kv.split("=", 2);
        if (p[0].equals("host") && p.length > 1 && dec(p[1]).startsWith("/")) {
          // Cloud SQL: socket ใน /cloudsql/<instance> ต้องใช้ junixsocket — ใช้ Cloud SQL connector แทนได้ (ดูเอกสาร)
          sb.append("&socketFactory=org.newsclub.net.unix.AFUNIXSocketFactory$FactoryArg&socketFactoryArg=").append(dec(p[1])).append("/.s.PGSQL.5432");
        } else if (p[0].equals("sslmode") && p.length > 1) sb.append("&sslmode=").append(p[1]);
      }
    }
    return new String[] {sb.toString(), user, pass};
  }
  private static String dec(String s) { return URLDecoder.decode(s, StandardCharsets.UTF_8); }

  /** q(text, params) ของฉบับ Node */
  public static Result q(String sql, Object... params) {
    try (Connection c = ds.getConnection()) { return run(c, sql, params); }
    catch (SQLException e) { throw new DbException(e); }
  }
  public static final Q POOL = Db::q;

  /** tx(fn): BEGIN … COMMIT (ข้อผิดพลาด = ROLLBACK) */
  public static <T> T tx(TxFn<T> fn) {
    try (Connection c = ds.getConnection()) {
      c.setAutoCommit(false);
      try {
        T out = fn.run((sql, params) -> run(c, sql, params));
        c.commit();
        return out;
      } catch (Throwable e) {
        try { c.rollback(); } catch (SQLException ignore) { /* การเชื่อมต่อหลุด */ }
        if (e instanceof RuntimeException re) throw re;
        if (e instanceof Error er) throw er;
        throw new RuntimeException(e);
      } finally { c.setAutoCommit(true); }
    } catch (SQLException e) { throw new DbException(e); }
  }

  // ------------------------------------------------------------------ แปลง $n → ?
  record Parsed(String sql, int[] order) {}
  private static final Map<String, Parsed> CACHE = new java.util.concurrent.ConcurrentHashMap<>();
  static Parsed parse(String sql) {
    return CACHE.computeIfAbsent(sql, s -> {
      StringBuilder out = new StringBuilder();
      List<Integer> order = new ArrayList<>();
      int n = s.length();
      for (int i = 0; i < n; i++) {
        char ch = s.charAt(i);
        if (ch == '\'') { // ข้อความในเครื่องหมาย '...'
          int j = i + 1;
          while (j < n) { if (s.charAt(j) == '\'') { if (j + 1 < n && s.charAt(j + 1) == '\'') { j += 2; continue; } break; } j++; }
          out.append(s, i, Math.min(j + 1, n)); i = j; continue;
        }
        if (ch == '"') { int j = s.indexOf('"', i + 1); if (j < 0) j = n - 1; out.append(s, i, j + 1); i = j; continue; }
        if (ch == '-' && i + 1 < n && s.charAt(i + 1) == '-') { int j = s.indexOf('\n', i); if (j < 0) j = n; out.append(s, i, j); i = j - 1; continue; }
        if (ch == '$' && i + 1 < n && Character.isDigit(s.charAt(i + 1))) {
          int j = i + 1;
          while (j < n && Character.isDigit(s.charAt(j))) j++;
          order.add(Integer.parseInt(s.substring(i + 1, j)));
          out.append('?'); i = j - 1; continue;
        }
        if (ch == '?') { out.append("??"); continue; } // ตัวดำเนินการ ? ของ jsonb
        out.append(ch);
      }
      return new Parsed(out.toString(), order.stream().mapToInt(Integer::intValue).toArray());
    });
  }

  static Result run(Connection c, String sql, Object[] params) {
    if (params == null) params = new Object[0];
    try {
      // คำสั่งหลายประโยค (ไฟล์ migration) ไม่มีตัวแปร: รันตรง
      if (params.length == 0 && !sql.contains("$1")) {
        try (Statement st = c.createStatement()) {
          boolean isRs = st.execute(sql);
          return collect(st, isRs);
        }
      }
      Parsed p = parse(sql);
      try (PreparedStatement ps = c.prepareStatement(p.sql)) {
        for (int i = 0; i < p.order.length; i++) bind(c, ps, i + 1, params[p.order[i] - 1]);
        boolean isRs = ps.execute();
        return collect(ps, isRs);
      }
    } catch (SQLException e) { throw new DbException(e); }
  }

  private static Result collect(Statement st, boolean isRs) throws SQLException {
    List<Row> rows = new ArrayList<>();
    int count = 0;
    while (true) {
      if (isRs) {
        try (ResultSet rs = st.getResultSet()) {
          rows = new ArrayList<>();
          ResultSetMetaData md = rs.getMetaData();
          int cols = md.getColumnCount();
          while (rs.next()) {
            Row r = new Row();
            for (int i = 1; i <= cols; i++) r.put(md.getColumnLabel(i), read(rs, i, md.getColumnTypeName(i)));
            rows.add(r);
          }
          count = rows.size();
        }
      } else {
        int u = st.getUpdateCount();
        if (u == -1) break;
        count = u;
      }
      isRs = st.getMoreResults();
      if (!isRs && st.getUpdateCount() == -1) break;
    }
    return new Result(rows, count);
  }

  /** ส่งค่าแบบ node-pg: ทุกชนิดเป็นข้อความไม่ระบุชนิด (ยกเว้น byte[] → bytea) */
  static void bind(Connection c, PreparedStatement ps, int i, Object v) throws SQLException {
    if (v == null) { ps.setNull(i, Types.OTHER); return; }
    if (v instanceof byte[] b) { ps.setBytes(i, b); return; }
    ps.setString(i, prepare(v));
  }
  /** prepareValue ของ node-pg */
  public static String prepare(Object v) {
    if (v instanceof String s) return s;
    if (v instanceof Boolean b) return b ? "true" : "false";
    if (v instanceof Double || v instanceof Float) return Js.numStr(((Number) v).doubleValue());
    if (v instanceof Number) return v.toString();
    if (v instanceof Instant t) return Json.ISO.format(t);
    if (v instanceof LocalDate d) return d.toString();
    if (v instanceof java.util.Date d) return Json.ISO.format(d.toInstant());
    if (v instanceof Collection<?> col) return arrayLiteral(col);
    if (v instanceof Object[] arr) return arrayLiteral(Arrays.asList(arr));
    if (v instanceof int[] arr) return arrayLiteral(Arrays.stream(arr).boxed().toList());
    return Json.stringify(v); // Map / ออบเจกต์อื่น → JSON
  }
  static String arrayLiteral(Collection<?> col) {
    StringBuilder sb = new StringBuilder("{");
    boolean first = true;
    for (Object x : col) {
      if (!first) sb.append(',');
      first = false;
      if (x == null) sb.append("NULL");
      else if (x instanceof Collection<?> inner) sb.append(arrayLiteral(inner));
      else {
        String s = prepare(x);
        sb.append('"').append(s.replace("\\", "\\\\").replace("\"", "\\\"")).append('"');
      }
    }
    return sb.append('}').toString();
  }

  static Object read(ResultSet rs, int i, String type) throws SQLException {
    switch (type) {
      case "int2", "int4", "oid", "serial", "smallserial", "serial4", "serial2" -> { int v = rs.getInt(i); return rs.wasNull() ? null : v; }
      case "float4", "float8" -> { double v = rs.getDouble(i); return rs.wasNull() ? null : v; }
      case "bool" -> { boolean v = rs.getBoolean(i); return rs.wasNull() ? null : v; }
      case "json", "jsonb" -> { String s = rs.getString(i); return s == null ? null : Json.parse(s); }
      case "timestamptz", "timestamp" -> {
        OffsetDateTime t = rs.getObject(i, OffsetDateTime.class);
        return t == null ? null : t.toInstant();
      }
      case "date" -> {
        LocalDate d = rs.getObject(i, LocalDate.class);
        return d == null ? null : d.atStartOfDay().toInstant(ZoneOffset.UTC); // node-pg: เที่ยงคืนตามเขตเวลาของโปรเซส (UTC บน Cloud Run)
      }
      case "bytea" -> { return rs.getBytes(i); }
      default -> {
        if (type.startsWith("_")) { // array
          Array a = rs.getArray(i);
          if (a == null) return null;
          Object arr = a.getArray();
          List<Object> out = new ArrayList<>();
          for (Object x : (Object[]) arr) out.add(x instanceof Timestamp ts ? ts.toInstant() : x instanceof java.math.BigDecimal bd ? bd.toPlainString() : x instanceof Long l ? l.toString() : x);
          return out;
        }
        Object v = rs.getObject(i);
        if (v == null) return null;
        if (v instanceof PGobject po) return po.getValue();
        if (v instanceof java.math.BigDecimal bd) return bd.toPlainString();
        if (v instanceof Long l) return l.toString(); // int8 → ข้อความ (เหมือน node-pg)
        if (v instanceof java.util.UUID u) return u.toString();
        if (v instanceof Integer || v instanceof Double || v instanceof Boolean) return v;
        if (v instanceof Short sh) return sh.intValue();
        if (v instanceof Float fl) return fl.doubleValue();
        return v instanceof String ? v : rs.getString(i);
      }
    }
  }

  /** ข้อผิดพลาดจากฐานข้อมูล: code = SQLSTATE (เช่น 23505 ซ้ำ) และ constraint (เหมือน err.code / err.constraint ของ node-pg) */
  public static class DbException extends RuntimeException {
    public final String code;
    public final String constraint;
    public DbException(SQLException e) {
      super(e.getMessage(), e);
      code = e.getSQLState();
      String cons = null;
      if (e instanceof PSQLException pe && pe.getServerErrorMessage() != null) cons = pe.getServerErrorMessage().getConstraint();
      constraint = cons;
    }
  }

  /** รันไฟล์ migrations/NNN_*.sql ที่ยังไม่เคยรัน ตามลำดับชื่อ (ล็อกไว้กันหลาย instance รันพร้อมกัน) */
  public static void migrate() throws Exception {
    Path dir = Path.of(Config.migrationsDir);
    List<Path> files;
    try (Stream<Path> s = Files.list(dir)) {
      files = s.filter(f -> f.getFileName().toString().matches("^\\d+_.+\\.sql$")).sorted().toList();
    }
    tx(c -> {
      c.query("SELECT pg_advisory_xact_lock(424242)");
      c.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
      Set<String> done = new HashSet<>();
      for (Row r : c.query("SELECT name FROM schema_migrations").rows()) done.add(r.s("name"));
      for (Path f : files) {
        String name = f.getFileName().toString();
        if (done.contains(name)) continue;
        c.query(Files.readString(f));
        c.query("INSERT INTO schema_migrations (name) VALUES ($1)", name);
        System.out.println("migration applied: " + name);
      }
      return null;
    });
  }
}
