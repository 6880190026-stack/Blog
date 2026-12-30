package th.go.treasury.sats.modules;

import static th.go.treasury.sats.core.Json.o;
import static th.go.treasury.sats.modules.V1Util.ok;

import java.io.ByteArrayOutputStream;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.apache.poi.ss.usermodel.FillPatternType;
import org.apache.poi.ss.util.CellRangeAddress;
import org.apache.poi.xssf.usermodel.XSSFCellStyle;
import org.apache.poi.xssf.usermodel.XSSFColor;
import org.apache.poi.xssf.usermodel.XSSFFont;
import org.apache.poi.xssf.usermodel.XSSFRow;
import org.apache.poi.xssf.usermodel.XSSFSheet;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import th.go.treasury.sats.auth.Auth;
import th.go.treasury.sats.core.AuditArchive;
import th.go.treasury.sats.core.Config;
import th.go.treasury.sats.core.Db;
import th.go.treasury.sats.core.Js;
import th.go.treasury.sats.core.Json;
import th.go.treasury.sats.core.Row;
import th.go.treasury.sats.core.Th;
import th.go.treasury.sats.web.ApiError;
import th.go.treasury.sats.web.Req;
import th.go.treasury.sats.web.Res;
import th.go.treasury.sats.web.Router;

/**
 * ควบคุมและตรวจสอบ (ผลประเมินช่องว่าง Audit Log) — แปลงจาก src/compliance.js
 * ผู้ใช้ส่วนกลางที่มีสิทธิ์ audit.read (Central Admin, Auditor)
 *   integrity · archive-now · audit-export · reviews · review-summary · access · access/export · actions (AA-01…AA-09)
 */
public final class Compliance {
  private Compliance() {}
  public static final int LOG_REVIEW_DAYS = 31, ACCESS_REVIEW_DAYS = 92, INACTIVE_DAYS = 90;
  static final List<String> STATUSES = List.of("OPEN", "IN_PROGRESS", "PENDING_VALIDATION", "CLOSED", "DEFERRED");
  static final List<String> TYPES = List.of("CORRECTIVE", "PREVENTIVE", "DETECTIVE", "COMPENSATING");
  static final List<String> SEVERITIES = List.of("CRITICAL", "HIGH", "MEDIUM", "LOW");
  static final Map<String, String> ROLE_TH = Map.of("admin", "ผู้ดูแลระบบ", "asset_manager", "ผู้จัดการสินทรัพย์", "operator", "เจ้าหน้าที่", "auditor", "ผู้ตรวจสอบ", "viewer", "ผู้ดู");
  static final List<String> SECURITY_ACTIONS = List.of("login_failed", "mfa_failed", "login_locked", "mfa_recovery_used", "mfa_enrolled", "user_created", "user_updated", "user_disabled", "password_changed");
  static final String OFF_HOURS = "(extract(hour FROM at AT TIME ZONE 'Asia/Bangkok') NOT BETWEEN 6 AND 21 OR extract(isodow FROM at AT TIME ZONE 'Asia/Bangkok') >= 6)";

  static Object iso(Object d) { return d instanceof Instant ? V1Util.day(d) : d; }
  static String dateOnly(Object v, String name) {
    if (v == null || "".equals(v)) return null;
    String x = Js.string(v);
    boolean okd = x.matches("^\\d{4}-\\d{2}-\\d{2}$");
    if (okd) { try { LocalDate.parse(x); } catch (Exception e) { okd = Integer.parseInt(x.substring(5, 7)) <= 12 && Integer.parseInt(x.substring(8, 10)) <= 31; } }
    if (!okd) throw new ApiError(400, "VALIDATION_ERROR", name + " ต้องเป็นวันที่ YYYY-MM-DD");
    return x;
  }
  static ApiError err(int status, String code, String msg) { return new ApiError(status, code, msg); }

  // ------------------------------------------------------------ Excel
  static XSSFSheet sheet(XSSFWorkbook wb, String name, Object[][] cols) {
    XSSFSheet ws = wb.createSheet(name);
    ws.createFreezePane(0, 1);
    XSSFCellStyle st = wb.createCellStyle();
    XSSFFont f = wb.createFont(); f.setBold(true); f.setColor(new XSSFColor(new byte[] {(byte) 255, (byte) 255, (byte) 255}, null));
    st.setFont(f);
    st.setFillForegroundColor(new XSSFColor(new byte[] {0x1F, 0x38, 0x64}, null));
    st.setFillPattern(FillPatternType.SOLID_FOREGROUND);
    XSSFRow hr = ws.createRow(0);
    for (int i = 0; i < cols.length; i++) { hr.createCell(i).setCellValue((String) cols[i][0]); hr.getCell(i).setCellStyle(st); ws.setColumnWidth(i, (Integer) cols[i][1] * 256); }
    return ws;
  }
  static void addRow(XSSFSheet ws, Object... v) { XSSFRow r = ws.createRow(ws.getLastRowNum() + 1); for (int i = 0; i < v.length; i++) Assets.setCell(r, i, v[i]); }
  static void xlsxOut(Res res, XSSFWorkbook wb, String name) throws Exception {
    try (wb; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
      wb.write(out);
      res.set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.set("Content-Disposition", "attachment; filename=\"" + name + "\"");
      res.send(out.toByteArray());
    }
  }

  /** รายชื่อผู้ใช้พร้อมข้อมูลทบทวนสิทธิ์ */
  public static List<Map<String, Object>> accessList() {
    List<Row> rows = Db.q("""
        SELECT u.id, u.username, u.display_name, u.role, u.province_ids, u.disabled, u.created_at, u.last_login_at,
            u.mfa_enabled_at, (SELECT string_agg(p.name, ', ' ORDER BY p.name) FROM provinces p WHERE p.id = ANY(u.province_ids)) AS provinces
          FROM users u ORDER BY u.disabled, u.role, u.username""").rows();
    long cutoff = System.currentTimeMillis() - INACTIVE_DAYS * 86400000L;
    List<Map<String, Object>> out = new ArrayList<>();
    for (Row u : rows) {
      List<Object> pids = u.list("province_ids");
      Instant last = u.time("last_login_at"), created = u.time("created_at");
      boolean disabled = u.bool("disabled");
      out.add(o("id", u.get("id"), "username", u.get("username"), "displayName", u.get("display_name"), "role", u.get("role"),
          "roleName", ROLE_TH.getOrDefault(u.s("role"), u.s("role")),
          "scope", pids != null ? (Js.truthy(u.get("provinces")) ? u.get("provinces") : String.join(", ", pids.stream().map(Js::string).toList())) : "ทุกจังหวัด (ส่วนกลาง)",
          "central", pids == null, "disabled", u.get("disabled"), "createdAt", created, "lastLoginAt", last, "mfa", u.get("mfa_enabled_at") != null,
          "mfaRequired", Config.mfaRoles.contains(u.s("role")),
          "inactive", !disabled && (last != null ? last.toEpochMilli() < cutoff : created.toEpochMilli() < cutoff)));
    }
    return out;
  }

  static Map<String, Object> reviewSummary(String kind, String from, String to) {
    if (kind.equals("access")) {
      List<Map<String, Object>> list = accessList();
      List<Map<String, Object>> active = list.stream().filter(u -> !Js.truthy(u.get("disabled"))).toList();
      Map<String, Object> byRole = new LinkedHashMap<>();
      for (Map<String, Object> u : active) byRole.merge((String) u.get("roleName"), 1, (a, b) -> (Integer) a + (Integer) b);
      return o("users", list.size(), "active", active.size(), "disabled", list.size() - active.size(), "byRole", byRole,
          "central", active.stream().filter(u -> Boolean.TRUE.equals(u.get("central"))).count(),
          "noMfa", active.stream().filter(u -> Boolean.TRUE.equals(u.get("mfaRequired")) && !Boolean.TRUE.equals(u.get("mfa"))).map(u -> u.get("username")).toList(),
          "inactive", active.stream().filter(u -> Boolean.TRUE.equals(u.get("inactive"))).map(u -> u.get("username")).toList());
    }
    String range = "at >= ($1::date::timestamp AT TIME ZONE 'Asia/Bangkok') AND at < (($2::date + 1)::timestamp AT TIME ZONE 'Asia/Bangkok')";
    Row r = Db.q("""
        SELECT count(*)::int AS total,
            count(*) FILTER (WHERE action = 'login')::int AS logins,
            count(*) FILTER (WHERE action IN ('login_failed', 'mfa_failed'))::int AS failed,
            count(*) FILTER (WHERE action = 'login_locked')::int AS locked,
            count(*) FILTER (WHERE action IN ('user_created', 'user_updated', 'user_disabled', 'mfa_enrolled', 'mfa_recovery_used'))::int AS account_changes,
            count(*) FILTER (WHERE action IN ('EXPORT', 'register_exported', 'report'))::int AS exports,
            count(*) FILTER (WHERE action IN ('DELETE', 'site_deleted'))::int AS deletes,
            count(*) FILTER (WHERE action = 'login' AND""" + " " + OFF_HOURS + " " + """
        )::int AS off_hours_logins,
            count(DISTINCT username) FILTER (WHERE action = 'login')::int AS users
          FROM audit_log WHERE""" + " " + range, from, to).first();
    List<Row> top = Db.q("SELECT action, count(*)::int AS n FROM audit_log WHERE " + range + " GROUP BY 1 ORDER BY 2 DESC LIMIT 10", from, to).rows();
    Map<String, Object> chain = AuditArchive.verifyChain(5);
    Map<String, Object> out = o("from", from, "to", to);
    out.putAll(r);
    out.putAll(o("topActions", top, "chainOk", chain.get("ok"), "chainTotal", chain.get("total")));
    return out;
  }

  static Map<String, Object> actApi(Row a) {
    String due = (String) iso(a.get("due_date"));
    return o("actionId", a.get("action_id"), "code", a.get("code"), "finding", a.get("finding"), "controlRef", a.get("control_ref"), "rootCause", a.get("root_cause"),
        "remediation", a.get("remediation"), "remediationType", a.get("remediation_type"), "severity", a.get("severity"), "ownerRole", a.get("owner_role"),
        "dueDate", due, "status", a.get("status"), "evidence", a.get("evidence"), "retestDate", iso(a.get("retest_date")), "retestResult", a.get("retest_result"),
        "updatedAt", a.get("updated_at"),
        "overdue", due != null && !List.of("CLOSED", "DEFERRED").contains(a.s("status")) && due.compareTo(Th.today()) < 0);
  }
  static final Object[][] FIELDS = {{"finding", "finding", 1000}, {"controlRef", "control_ref", 100}, {"rootCause", "root_cause", 1000},
      {"remediation", "remediation", 2000}, {"ownerRole", "owner_role", 100}, {"evidence", "evidence", 2000}};
  static Map<String, Object> readBody(Map<String, Object> b, Map<String, Object> cur) {
    Map<String, Object> out = new LinkedHashMap<>();
    for (Object[] f : FIELDS) if (b.containsKey(f[0])) out.put((String) f[1], Js.slice(Js.string(b.get(f[0])).trim(), (Integer) f[2]));
    Object[][] picks = {{"remediationType", "remediation_type", TYPES}, {"severity", "severity", SEVERITIES}, {"status", "status", STATUSES},
        {"retestResult", "retest_result", List.of("", "PASS", "FAIL")}};
    for (Object[] p : picks) {
      String k = (String) p[0];
      if (!b.containsKey(k)) continue;
      if (!(b.get(k) instanceof String v) || !((List<?>) p[2]).contains(v)) throw err(400, "VALIDATION_ERROR", k + " ไม่ถูกต้อง");
      out.put((String) p[1], v);
    }
    if (b.containsKey("dueDate")) out.put("due_date", dateOnly(b.get("dueDate"), "dueDate"));
    if (b.containsKey("retestDate")) out.put("retest_date", dateOnly(b.get("retestDate"), "retestDate"));
    Map<String, Object> next = new LinkedHashMap<>(cur);
    next.putAll(out);
    if ("CLOSED".equals(next.get("status"))) {
      if (Js.string(next.get("evidence")).trim().isEmpty()) throw err(400, "VALIDATION_ERROR", "ปิด Finding ได้เมื่อมีหลักฐานการแก้ไข");
      if (!"PASS".equals(next.get("retest_result")) || !Js.truthy(next.get("retest_date"))) throw err(400, "VALIDATION_ERROR", "ปิด Finding ได้เมื่อทดสอบซ้ำผ่าน (ระบุวันที่และผล PASS)");
    }
    return out;
  }
  static String kindOf(String v) { if (!v.equals("log") && !v.equals("access")) throw err(400, "VALIDATION_ERROR", "kind ต้องเป็น log หรือ access"); return v; }
  static String defaultFrom() {
    Row last = Db.q("SELECT period_to FROM reviews WHERE kind='log' ORDER BY reviewed_at DESC LIMIT 1").first();
    String t = Th.today();
    if (last == null) return Instant.now().minusSeconds(30L * 86400).toString().substring(0, 10);
    String next = LocalDate.parse((String) iso(last.get("period_to"))).plusDays(1).toString();
    return next.compareTo(t) > 0 ? t : next;
  }
  static void central(Req req) { if (!V1Util.isCentralAdmin(req.user)) throw err(403, "FORBIDDEN", "ทำได้เฉพาะ Central Admin"); }

  public static Router router() {
    Router r = new Router();
    // ผู้ใช้ส่วนกลางที่อ่าน Audit ได้ (Central Admin, Auditor ส่วนกลาง)
    r.use((req, res) -> {
      if (!(req.user != null && Auth.hasPerm(req.user, "audit.read") && req.user.get("province_ids") == null))
        throw err(403, "FORBIDDEN", "หน้าควบคุมและตรวจสอบใช้ได้เฉพาะ Central Admin และ Auditor ส่วนกลาง");
    });

    // ------------------------------------------------------------ ความถูกต้องของ log + สำเนา
    r.get("/integrity", (req, res) -> {
      Map<String, Object> chain = AuditArchive.verifyChain(20), archive = AuditArchive.archiveStatus();
      Map<String, Object> lastReview = new LinkedHashMap<>();
      for (Row x : Db.q("SELECT DISTINCT ON (kind) kind, reviewed_at, reviewed_username, period_from, period_to FROM reviews ORDER BY kind, reviewed_at DESC").rows())
        lastReview.put(x.s("kind"), o("at", x.get("reviewed_at"), "by", x.get("reviewed_username"), "from", iso(x.get("period_from")), "to", iso(x.get("period_to"))));
      ok(req, res, o("chain", chain, "archive", archive, "lastReview", lastReview, "mfaRoles", Config.mfaRoles,
          "policy", o("logReviewDays", LOG_REVIEW_DAYS, "accessReviewDays", ACCESS_REVIEW_DAYS, "inactiveDays", INACTIVE_DAYS)));
    });
    r.post("/archive-now", (req, res) -> {
      central(req);
      int sent = AuditArchive.archiveAuditLog(Instant.now());
      V1Util.audit(req, o("action", "UPDATE", "entity", "AuditArchive", "target", "ส่งสำเนา " + sent + " แถว"));
      ok(req, res, o("sent", sent, "archive", AuditArchive.archiveStatus()));
    });

    // ------------------------------------------------------------ ส่งออก Audit Log
    r.get("/audit-export", (req, res) -> {
      String from = dateOnly(req.q("from"), "from"), to = dateOnly(req.q("to"), "to");
      List<Object> params = new ArrayList<>();
      List<String> where = new ArrayList<>(List.of("true"));
      java.util.function.Function<Object, String> p = v -> { params.add(v); return "$" + params.size(); };
      if (from != null) where.add("at >= (" + p.apply(from) + "::date::timestamp AT TIME ZONE 'Asia/Bangkok')");
      if (to != null) where.add("at < ((" + p.apply(to) + "::date + 1)::timestamp AT TIME ZONE 'Asia/Bangkok')");
      if (Js.truthy(req.q("action"))) where.add("action = " + p.apply(req.q("action")));
      if (Js.truthy(req.q("actor"))) where.add("username = " + p.apply(req.q("actor")));
      if ("1".equals(req.q("security"))) where.add("action = ANY(" + p.apply(SECURITY_ACTIONS) + ")");
      List<Row> rows = Db.q("SELECT * FROM audit_log WHERE " + String.join(" AND ", where) + " ORDER BY chain_seq DESC LIMIT 50000", params.toArray()).rows();
      V1Util.audit(req, o("action", "EXPORT", "entity", "AuditLog", "target", rows.size() + " รายการ", "detail", o("query", req.query)));
      XSSFWorkbook wb = new XSSFWorkbook();
      XSSFSheet ws = sheet(wb, "Audit Log", new Object[][] {{"ลำดับ (chain)", 12}, {"เวลา", 20}, {"ผู้กระทำ", 18}, {"IP", 15}, {"การกระทำ", 18}, {"Entity", 16},
          {"รายการ", 34}, {"ก่อน", 40}, {"หลัง", 40}, {"รายละเอียด", 40}, {"Request ID", 20}, {"Hash", 66}});
      java.util.function.Function<Object, String> js = x -> x instanceof Map<?, ?> m && !m.isEmpty() ? Js.slice(Json.stringify(x), 32000) : "";
      for (Row a : rows) addRow(ws, Js.num(a.get("chain_seq")), Th.fmtFull(a.get("at")), a.get("username"), a.get("ip"), a.get("action"), Js.or(a.get("entity_name"), ""),
          a.get("target"), js.apply(a.get("before_data")), js.apply(a.get("after_data")), js.apply(a.get("detail")), Js.or(a.get("request_id"), ""), a.get("hash"));
      ws.setAutoFilter(new CellRangeAddress(0, 0, 0, 11));
      xlsxOut(res, wb, "audit-log-" + Instant.now().toString().substring(0, 10) + ".xlsx");
    });

    // ------------------------------------------------------------ ทบทวน log / ทบทวนสิทธิ์
    r.get("/reviews", (req, res) -> {
      String kind = kindOf(Js.truthy(req.q("kind")) ? req.q("kind") : "log");
      List<Row> rows = Db.q("SELECT * FROM reviews WHERE kind=$1 ORDER BY reviewed_at DESC LIMIT 100", kind).rows();
      ok(req, res, rows.stream().map(x -> o("id", x.s("id"), "kind", x.get("kind"), "from", iso(x.get("period_from")), "to", iso(x.get("period_to")),
          "summary", x.get("summary"), "findings", x.get("findings"), "note", x.get("note"), "reviewedBy", x.get("reviewed_username"), "reviewedAt", x.get("reviewed_at"))).toList());
    });
    r.get("/review-summary", (req, res) -> {
      String kind = kindOf(Js.truthy(req.q("kind")) ? req.q("kind") : "log");
      String from = null, to = null;
      if (kind.equals("log")) {
        from = dateOnly(req.q("from"), "from"); if (from == null) from = defaultFrom();
        to = dateOnly(req.q("to"), "to"); if (to == null) to = Th.today();
      }
      ok(req, res, reviewSummary(kind, from, to));
    });
    r.post("/reviews", (req, res) -> {
      Map<String, Object> b = req.bodyMap();
      String kind = kindOf(Js.string(b.get("kind")));
      if (kind.equals("access")) central(req);
      String from = kind.equals("log") ? dateOnly(b.get("from"), "from") : null;
      String to = kind.equals("log") ? dateOnly(b.get("to"), "to") : null;
      if (kind.equals("log") && (from == null || to == null || from.compareTo(to) > 0)) throw err(400, "VALIDATION_ERROR", "ระบุช่วงวันที่ที่ทบทวนให้ถูกต้อง");
      String findings = Js.slice(Js.string(b.get("findings")).trim(), 4000), note = Js.slice(Js.string(b.get("note")).trim(), 2000);
      if (!Boolean.TRUE.equals(b.get("confirm"))) throw err(400, "VALIDATION_ERROR", "ต้องยืนยันว่าได้ทบทวนแล้ว");
      Map<String, Object> summary = reviewSummary(kind, from, to);
      Row row = Db.tx(c -> {
        Row x = c.query("""
            INSERT INTO reviews (kind, period_from, period_to, summary, findings, note, reviewed_by, reviewed_username)
              VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *""", kind, from, to, summary, findings, note, req.user.get("id"), req.user.get("username")).first();
        V1Util.audit(c, req, o("action", kind.equals("log") ? "REVIEW_LOG" : "REVIEW_ACCESS", "entity", "Review", "recordId", x.get("id"),
            "target", kind.equals("log") ? "ทบทวน log " + from + " ถึง " + to : "ทบทวนสิทธิ์ผู้ใช้ " + summary.get("active") + " บัญชี", "after", o("findings", findings, "note", note)));
        return x;
      });
      HealthApi.clearHealthCache();
      ok(req, res, o("id", row.s("id"), "reviewedAt", row.get("reviewed_at"), "summary", summary), 201);
    });

    r.get("/access", (req, res) -> ok(req, res, accessList()));
    r.get("/access/export", (req, res) -> {
      List<Map<String, Object>> list = accessList();
      V1Util.audit(req, o("action", "EXPORT", "entity", "Users", "target", list.size() + " บัญชี"));
      XSSFWorkbook wb = new XSSFWorkbook();
      XSSFSheet ws = sheet(wb, "ผู้ใช้และสิทธิ์", new Object[][] {{"ชื่อผู้ใช้", 18}, {"ชื่อที่แสดง", 24}, {"บทบาท", 18}, {"ขอบเขต", 30}, {"สถานะ", 10}, {"MFA", 12},
          {"ล็อกอินล่าสุด", 20}, {"ไม่ใช้งานเกิน 90 วัน", 16}, {"สร้างเมื่อ", 20}, {"ผลทบทวน (คงไว้ / ปรับ / ปิด)", 26}, {"หมายเหตุ", 30}});
      for (Map<String, Object> u : list) {
        String ll = Th.fmtFull(u.get("lastLoginAt"));
        addRow(ws, u.get("username"), u.get("displayName"), u.get("roleName"), u.get("scope"), Js.truthy(u.get("disabled")) ? "ปิดแล้ว" : "ใช้งาน",
            Boolean.TRUE.equals(u.get("mfa")) ? "เปิดแล้ว" : Boolean.TRUE.equals(u.get("mfaRequired")) ? "ยังไม่ตั้ง" : "-", ll.isEmpty() ? "ยังไม่เคย" : ll,
            Boolean.TRUE.equals(u.get("inactive")) ? "ใช่" : "", Th.fmtFull(u.get("createdAt")), "", "");
      }
      ws.setAutoFilter(new CellRangeAddress(0, 0, 0, 10));
      xlsxOut(res, wb, "access-review-" + Instant.now().toString().substring(0, 10) + ".xlsx");
    });

    // ------------------------------------------------------------ ทะเบียนติดตาม Finding
    r.get("/actions", (req, res) -> ok(req, res, Db.q("SELECT * FROM audit_actions ORDER BY CASE status WHEN 'CLOSED' THEN 2 WHEN 'DEFERRED' THEN 1 ELSE 0 END, code")
        .rows().stream().map(Compliance::actApi).toList()));
    r.post("/actions", (req, res) -> {
      Map<String, Object> vals = readBody(req.bodyMap(), Map.of());
      if (!Js.truthy(vals.get("finding"))) throw err(400, "VALIDATION_ERROR", "ต้องระบุ Finding");
      Row row = Db.tx(c -> {
        int n = c.query("SELECT coalesce(max(substring(code from '^AA-(\\d+)$')::int), 0) + 1 AS n FROM audit_actions").first().integer("n");
        String code = "AA-" + String.format("%02d", n);
        List<String> cols = new ArrayList<>(List.of("code"));
        cols.addAll(vals.keySet());
        cols.add("updated_by");
        List<Object> v = new ArrayList<>(List.of(code));
        v.addAll(vals.values());
        v.add(req.user.get("id"));
        List<String> ph = new ArrayList<>();
        for (int i = 0; i < cols.size(); i++) ph.add("$" + (i + 1));
        Row x = c.query("INSERT INTO audit_actions (" + String.join(",", cols) + ") VALUES (" + String.join(",", ph) + ") RETURNING *", v.toArray()).first();
        V1Util.audit(c, req, o("action", "CREATE", "entity", "AuditAction", "recordId", x.get("action_id"), "target", code, "after", actApi(x)));
        return x;
      });
      HealthApi.clearHealthCache();
      ok(req, res, actApi(row), 201);
    });
    r.patch("/actions/:id", (req, res) -> {
      String ps = req.param("id");
      if (!ps.matches("^-?\\d+$")) throw err(400, "VALIDATION_ERROR", "id ไม่ถูกต้อง");
      int id = Integer.parseInt(ps);
      Row row = Db.tx(c -> {
        Row cur = c.query("SELECT * FROM audit_actions WHERE action_id=$1 FOR UPDATE", id).first();
        if (cur == null) throw err(404, "NOT_FOUND", "ไม่พบ Finding");
        Map<String, Object> vals = readBody(req.bodyMap(), cur);
        if (vals.isEmpty()) throw err(400, "VALIDATION_ERROR", "ไม่มีอะไรให้แก้");
        List<String> cols = new ArrayList<>(vals.keySet());
        List<String> sets = new ArrayList<>();
        for (int i = 0; i < cols.size(); i++) sets.add(cols.get(i) + "=$" + (i + 1));
        List<Object> v = new ArrayList<>(vals.values());
        v.add(req.user.get("id")); v.add(id);
        Row x = c.query("UPDATE audit_actions SET " + String.join(",", sets) + ", updated_at=now(), updated_by=$" + (cols.size() + 1)
            + " WHERE action_id=$" + (cols.size() + 2) + " RETURNING *", v.toArray()).first();
        Map<String, Object> before = new LinkedHashMap<>(), after = new LinkedHashMap<>();
        for (String k : cols) {
          Object b0 = iso(cur.get(k)), a0 = iso(x.get(k));
          if (!Js.string(b0).equals(Js.string(a0))) { before.put(k, b0); after.put(k, a0); }
        }
        V1Util.audit(c, req, o("action", !Js.same(cur.get("status"), x.get("status")) ? "STATUS_CHANGE" : "UPDATE", "entity", "AuditAction", "recordId", id,
            "target", x.get("code"), "before", before, "after", after));
        return x;
      });
      HealthApi.clearHealthCache();
      ok(req, res, actApi(row));
    });
    return r;
  }
}
