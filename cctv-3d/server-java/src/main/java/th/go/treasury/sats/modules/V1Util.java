package th.go.treasury.sats.modules;

import static th.go.treasury.sats.core.Json.o;

import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import th.go.treasury.sats.auth.Auth;
import th.go.treasury.sats.core.Db;
import th.go.treasury.sats.core.Js;
import th.go.treasury.sats.core.Json;
import th.go.treasury.sats.core.Row;
import th.go.treasury.sats.web.ApiError;
import th.go.treasury.sats.web.Req;
import th.go.treasury.sats.web.Res;

/**
 * ตัวช่วยร่วมของ API v1 — ฟังก์ชันระดับไฟล์ใน src/assets.js ที่ส่งต่อให้โมดูลอื่น (ok, str, oneOf, audit, scope ...)
 * รูปแบบตอบกลับ: { data, meta:{requestId, timestamp} } / { error:{code, message, details}, meta:{requestId} }
 */
public final class V1Util {
  private V1Util() {}
  public static final Pattern UUID = Pattern.compile("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", Pattern.CASE_INSENSITIVE);
  public static final Pattern CODE = Pattern.compile("^[\\p{L}\\p{N}][\\p{L}\\p{N}._/-]*$");

  public static void ok(Req req, Res res, Object data) { ok(req, res, data, 200, null); }
  public static void ok(Req req, Res res, Object data, int status) { ok(req, res, data, status, null); }
  public static void ok(Req req, Res res, Object data, int status, Map<String, Object> meta) {
    Map<String, Object> m = o("requestId", req.requestId, "timestamp", Instant.now());
    if (meta != null) m.putAll(meta);
    res.status(status).json(o("data", data, "meta", m));
  }

  /** s(v): String(v).trim() โดย null → "" */
  public static String s(Object v) { return Js.s(v); }
  public static String uuidParam(Object v, String what) {
    if (v == null || !UUID.matcher(Js.string(v)).find()) throw ApiError.notFound(what);
    return Js.string(v).toLowerCase();
  }

  // ------------------------------------------------------------------ ตรวจข้อมูลเข้า (errors = [{field, message}])
  public static void err(List<Map<String, Object>> errors, String field, String message) { errors.add(o("field", field, "message", message)); }
  public static String str(List<Map<String, Object>> errors, String field, Object v, boolean required, int max, Pattern pattern, String label) {
    String x = s(v);
    String lb = label == null ? field : label;
    if (x.isEmpty()) { if (required) err(errors, field, lb + " ต้องกรอก"); return null; }
    if (x.length() > max) err(errors, field, lb + " ยาวเกิน " + max + " ตัวอักษร");
    if (pattern != null && !pattern.matcher(x).find()) err(errors, field, lb + " รูปแบบไม่ถูกต้อง");
    return x;
  }
  public static String str(List<Map<String, Object>> errors, String field, Object v, int max) { return str(errors, field, v, false, max, null, null); }
  public static String oneOf(List<Map<String, Object>> errors, String field, Object v, List<String> list, boolean required, String def) {
    String x = s(v).toUpperCase();
    if (x.isEmpty()) { if (required && def == null) err(errors, field, field + " ต้องกรอก"); return def; }
    if (!list.contains(x)) err(errors, field, field + " ต้องเป็น " + String.join("/", list));
    return x;
  }
  public static String dateField(List<Map<String, Object>> errors, String field, Object v) {
    String x = s(v);
    if (x.isEmpty()) return null;
    // เหมือน Date.parse ของ JS: เดือน 01–12 วัน 01–31 (ไม่ตรวจจำนวนวันของเดือน)
    if (!x.matches("^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])$")) err(errors, field, field + " ต้องเป็นวันที่ YYYY-MM-DD");
    return x;
  }
  public static String uuidField(List<Map<String, Object>> errors, String field, Object v, boolean required) {
    String x = s(v);
    if (x.isEmpty()) { if (required) err(errors, field, field + " ต้องเลือก"); return null; }
    if (!UUID.matcher(x).find()) err(errors, field, field + " ไม่ใช่ UUID");
    return x.toLowerCase();
  }
  public static Double money(List<Map<String, Object>> errors, String field, Object v) {
    String x = s(v);
    if (x.isEmpty()) return null;
    double n = Js.num(x);
    if (!Js.isFinite(n) || n < 0 || n >= 1e16) err(errors, field, field + " ต้องเป็นจำนวนเงินไม่ติดลบ");
    return Js.round(n * 100) / 100;
  }
  public static void throwIf(List<Map<String, Object>> errors) {
    if (!errors.isEmpty()) throw ApiError.bad("VALIDATION_ERROR", String.join(" · ", errors.stream().map(e -> Js.string(e.get("message"))).toList()), errors);
  }

  public static final Pattern IPV4 = AssetStatus.IPV4;
  static final Pattern MAC = Pattern.compile("^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$", Pattern.CASE_INSENSITIVE);
  static final Pattern HOST = Pattern.compile("^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$", Pattern.CASE_INSENSITIVE);
  public static final List<String> IDENTIFIER_TYPES = List.of("IP", "MAC", "HOSTNAME", "OTHER");
  /** ตัวระบุอุปกรณ์ที่ตรวจแล้ว */
  public record Ident(String type, String value) {}
  public static Ident normIdentifier(List<Map<String, Object>> errors, Object type, Object value, String field) {
    String t = s(type).toUpperCase();
    String v = s(value);
    if (!IDENTIFIER_TYPES.contains(t)) { err(errors, "identifierType", "identifierType ต้องเป็น " + String.join("/", IDENTIFIER_TYPES)); return null; }
    if (v.isEmpty()) { err(errors, field, "ค่า " + t + " ต้องกรอก"); return null; }
    if (t.equals("IP") && !IPV4.matcher(v).find()) err(errors, field, "IP " + v + " ไม่ถูกรูปแบบ IPv4");
    if (t.equals("MAC")) { if (!MAC.matcher(v).find()) err(errors, field, "MAC " + v + " ไม่ถูกรูปแบบ"); v = v.toUpperCase().replace("-", ":"); }
    if (t.equals("HOSTNAME") && !HOST.matcher(v).find()) err(errors, field, "Hostname " + v + " ไม่ถูกรูปแบบ");
    if (v.length() > 255) err(errors, field, "ค่าตัวระบุยาวเกินไป");
    return new Ident(t, v);
  }

  // ------------------------------------------------------------------ สิทธิ์รายจังหวัด
  /** เงื่อนไข SQL: ผู้ใช้ที่จำกัดจังหวัดเห็นเฉพาะรายการที่สถานที่อยู่ในจังหวัดของตน */
  public static String scopeSql(Row user, List<Object> params, String col) {
    if (user.get("province_ids") == null) return "true";
    params.add(user.get("province_ids"));
    return col + " = ANY($" + params.size() + "::int[])";
  }
  public static String scopeSql(Row user, List<Object> params) { return scopeSql(user, params, "l.province_id"); }
  public static boolean inScope(Row user, Object provinceId) {
    if (user.get("province_ids") == null) return true;
    if (provinceId == null) return false;
    for (Object x : user.list("province_ids")) if (Js.same(x, provinceId)) return true;
    return false;
  }
  /** Central Admin = admin ที่ไม่จำกัดจังหวัด (changes.js) */
  public static boolean isCentralAdmin(Row user) { return user != null && "admin".equals(user.get("role")) && user.get("province_ids") == null; }

  // ------------------------------------------------------------------ Audit
  /** audit(c, req, {action, entity, recordId, target, before, after, detail}) */
  public static void audit(Db.Q c, Req req, Map<String, Object> e) {
    Object recordId = e.get("recordId");
    c.query("""
        INSERT INTO audit_log (user_id, username, action, target, detail, ip, entity_name, record_id, before_data, after_data, request_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)""",
        req.user == null ? null : req.user.get("id"), req.user == null ? "system" : req.user.s("username"), e.get("action"),
        Js.slice(Js.string(e.getOrDefault("target", "")), 200), e.get("detail") == null ? new LinkedHashMap<>() : e.get("detail"),
        req.ip() == null ? "" : req.ip(), e.get("entity"), Js.truthy(recordId) ? Js.string(recordId) : null,
        e.get("before"), e.get("after"), req.requestId);
  }
  public static void audit(Req req, Map<String, Object> e) { audit(Db.POOL, req, e); }

  /** เก็บเฉพาะฟิลด์ที่เปลี่ยนจริงใน before/after */
  public record Diff(Map<String, Object> b, Map<String, Object> a, boolean changed) {}
  public static Diff diff(Map<String, Object> before, Map<String, Object> after) {
    Map<String, Object> b = new LinkedHashMap<>(), a = new LinkedHashMap<>();
    for (String k : after.keySet()) {
      Object x = before.get(k) instanceof Instant t ? Json.ISO.format(t) : before.get(k);
      Object y = after.get(k) instanceof Instant t ? Json.ISO.format(t) : after.get(k);
      if (!Js.string(x).equals(Js.string(y))) { b.put(k, x); a.put(k, y); }
    }
    return new Diff(b, a, !a.isEmpty());
  }
  /** วันที่เป็น YYYY-MM-DD (day() ในโค้ดเดิม) */
  public static Object day(Object d) { return d instanceof Instant t ? Json.ISO.format(t).substring(0, 10) : d; }
  public static String likeEscape(String t) { return "%" + t.replaceAll("([\\\\%_])", "\\\\$1") + "%"; }
  public static int intQ(Req req, String k, int def) {
    String v = req.q(k);
    if (v == null) return def;
    java.util.regex.Matcher m = Pattern.compile("^\\s*([+-]?\\d+)").matcher(v);
    if (!m.find()) return def;
    try { int n = Integer.parseInt(m.group(1)); return n == 0 ? def : n; } catch (NumberFormatException e) { return def; }
  }
  public static Map<String, Object> pagination(int page, int pageSize, int total) {
    return o("pagination", o("page", page, "pageSize", pageSize, "total", total, "totalPages", (int) Math.ceil(total / (double) pageSize)));
  }
  /** Date.parse(v) ของ JS แบบพอใช้ (ISO 8601 / YYYY-MM-DD) คืน null ถ้าอ่านไม่ได้ */
  public static Instant parseDate(Object v) {
    String x = s(v);
    if (x.isEmpty()) return null;
    try {
      if (x.matches("^\\d{4}-\\d{2}-\\d{2}$")) return Instant.parse(x + "T00:00:00Z");
      if (x.matches("^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(:\\d{2}(\\.\\d+)?)?$")) return java.time.LocalDateTime.parse(x).atZone(java.time.ZoneId.systemDefault()).toInstant();
      return java.time.OffsetDateTime.parse(x).toInstant();
    } catch (Exception e) {
      try { return Instant.parse(x); } catch (Exception e2) { return null; }
    }
  }
  public static List<Object> copy(List<?> l) { return l == null ? new ArrayList<>() : new ArrayList<>(l); }
  static { Auth.class.getName(); }
}
