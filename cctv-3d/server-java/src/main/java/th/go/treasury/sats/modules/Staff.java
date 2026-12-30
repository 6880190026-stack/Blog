package th.go.treasury.sats.modules;

import static th.go.treasury.sats.core.Json.o;
import static th.go.treasury.sats.modules.V1Util.ok;

import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Predicate;
import java.util.regex.Pattern;
import org.apache.poi.ss.usermodel.Sheet;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import th.go.treasury.sats.core.Config;
import th.go.treasury.sats.core.Db;
import th.go.treasury.sats.core.Js;
import th.go.treasury.sats.core.Row;
import th.go.treasury.sats.core.Xlsx;
import th.go.treasury.sats.web.ApiError;
import th.go.treasury.sats.web.Handler;
import th.go.treasury.sats.web.Req;
import th.go.treasury.sats.web.Router;
import th.go.treasury.sats.web.Uploads;

/**
 * พอร์ทัลผู้ใช้เครื่อง (me.html) — แปลงจาก src/staff.js
 * เจ้าหน้าที่เข้าด้วยรหัสพนักงาน + OTP ทาง SMS หรือรหัสเข้าใช้ที่ Central Admin ออกให้ (ไม่มีรหัสผ่าน)
 * สาธารณะ (/public/staff): GET status · POST register · POST otp · POST verify · GET me · POST tickets · POST logout
 * ผู้ดูแล (/staff, Central Admin): GET รายชื่อ · POST import · PATCH :id · POST :id/access-code · POST :id/approve · POST :id/reject
 * ลงทะเบียนด้วยตนเอง: ส่งคำขอ → Central Admin ตรวจตัวตนแล้วอนุมัติ (ออกรหัสเข้าใช้) จึงจะเห็นเครื่องและ License ในชื่อตัวเอง
 */
public final class Staff {
  private Staff() {}
  static final String COOKIE = "sats_staff";
  static final String REG_MSG = "ส่งคำขอลงทะเบียนแล้ว Central Admin จะตรวจสอบข้อมูลและติดต่อกลับพร้อมรหัสเข้าใช้ทางเบอร์มือถือที่ให้ไว้ (ถ้าเคยลงทะเบียนไว้แล้ว เข้าสู่ระบบได้ตามปกติ)";
  static final int SESSION_HOURS = 8, OTP_MINUTES = 5, ACCESS_HOURS = 24;
  static final String ACCESS_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // ตัดตัวที่สับสนง่าย (0/O, 1/I)
  static final SecureRandom RND = new SecureRandom();
  /** รหัสเข้าใช้ 8 ตัว เช่น K7QM-4XPA */
  static String accessCode() { StringBuilder b = new StringBuilder(); for (int i = 0; i < 8; i++) b.append(ACCESS_ALPHABET.charAt(RND.nextInt(ACCESS_ALPHABET.length()))); return b.toString(); }
  static String normAccess(Object v) { return s(v).toUpperCase().replaceAll("[\\s-]", ""); }
  static String sha(String x) {
    try { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(x.getBytes(StandardCharsets.UTF_8))); } catch (Exception e) { throw new RuntimeException(e); }
  }
  static String s(Object v) { return Js.s(v); }
  static final Pattern CODE_RE = Pattern.compile("^[A-Za-z0-9._\\-/]{2,30}$");
  static boolean code(String v) { return CODE_RE.matcher(v).find(); }
  static boolean uuid(Object v) { return V1Util.UUID.matcher(Js.string(v)).find(); }
  /** เบอร์มือถือไทย → 0XXXXXXXXX (รับ +66 / 66 / มีขีด/ช่องว่าง) */
  public static String normPhone(Object v) {
    String d = s(v).replaceAll("\\D", "");
    if (d.startsWith("66") && d.length() == 11) d = "0" + d.substring(2);
    return d.matches("^0[689]\\d{8}$") ? d : null;
  }
  static String fmtCode(String c) { return c.substring(0, 4) + "-" + c.substring(4); }

  /** เครื่องและ License ของเจ้าหน้าที่คนนี้ */
  static Map<String, List<Map<String, Object>>> holdings(Row staff) {
    List<Row> lic = Db.q("""
        SELECT sl.license_id, sl.vendor, sl.product_name, sl.category, sl.installed_on, sl.expires_on, sl.status, sl.equipment_id,
            e.asset_tag, e.equipment_name, e.operational_status, ty.type_name, l.location_name, p.name AS province_name
          FROM software_licenses sl
          LEFT JOIN equipment e ON e.equipment_id=sl.equipment_id
          LEFT JOIN equipment_types ty ON ty.equipment_type_id=e.equipment_type_id
          LEFT JOIN locations l ON l.location_id=e.location_id LEFT JOIN provinces p ON p.id=l.province_id
          WHERE sl.status <> 'REMOVED' AND (
            (sl.user_name <> '' AND sats_norm_name(sl.user_name) = sats_norm_name($1))
            OR (length(regexp_replace(sl.phone, '\\D', '', 'g')) = 10 AND regexp_replace(sl.phone, '\\D', '', 'g') = $2))
          ORDER BY e.asset_tag NULLS LAST, sl.product_name LIMIT 300""", staff.get("full_name"), staff.get("phone")).rows();
    Map<String, Map<String, Object>> devices = new LinkedHashMap<>();
    for (Row r : lic) {
      if (Js.truthy(r.get("equipment_id")) && !devices.containsKey(r.s("equipment_id")))
        devices.put(r.s("equipment_id"), o("equipmentId", r.get("equipment_id"), "assetTag", r.get("asset_tag"), "equipmentName", r.get("equipment_name"),
            "typeName", r.get("type_name"), "locationName", r.get("location_name"), "provinceName", r.get("province_name"), "operationalStatus", r.get("operational_status")));
    }
    String today = Instant.now().toString().substring(0, 10), in30 = Instant.now().plusSeconds(30L * 86400).toString().substring(0, 10);
    List<Map<String, Object>> licenses = new ArrayList<>();
    for (Row r : lic) {
      Object exp = V1Util.day(r.get("expires_on"));
      String e = exp == null ? null : Js.string(exp);
      licenses.add(o("vendor", r.get("vendor"), "productName", r.get("product_name"), "category", r.get("category"), "assetTag", r.get("asset_tag"),
          "installedOn", V1Util.day(r.get("installed_on")), "expiresOn", exp,
          "expiry", e == null || e.isEmpty() ? "NONE" : e.compareTo(today) < 0 ? "EXPIRED" : e.compareTo(in30) <= 0 ? "SOON" : "OK"));
    }
    return Map.of("devices", new ArrayList<>(devices.values()), "licenses", licenses);
  }

  /** บันทึก Audit ในนามเจ้าหน้าที่ (ไม่ใช่ผู้ใช้ระบบ) */
  static void staffAudit(Db.Q c, Req req, String username, Map<String, Object> e) {
    Row saved = req.user;
    req.user = new Row().with("id", null).with("username", username);
    try { V1Util.audit(c, req, e); } finally { req.user = saved; }
  }
  static String staffName(Req req) { return req.staff != null ? "staff:" + req.staff.s("employee_code") : "staff"; }

  public static Router publicRouter() {
    Router r = new Router();
    Predicate<Object> ipOtp = Tickets.limiter(5, 15 * 60000), staffOtp = Tickets.limiter(3, 15 * 60000), ipVerify = Tickets.limiter(20, 15 * 60000),
        staffTicket = Tickets.limiter(10, 60 * 60000), ipReg = Tickets.limiter(5, 60 * 60000); // ลงทะเบียนได้ 5 ครั้งต่อชั่วโมงต่อ IP
    r.use((req, res) -> { req.requestId = UUID.randomUUID().toString(); res.set("Cache-Control", "no-store"); });

    Handler auth = (req, res) -> {
      String t = req.cookie(COOKIE);
      if (t != null) req.staff = Db.q("""
          SELECT d.* FROM staff_sessions ss JOIN staff_directory d ON d.staff_id=ss.staff_id
            WHERE ss.token_hash=$1 AND ss.expires_at > now() AND d.active""", sha(t)).first();
      if (req.staff == null) throw new ApiError(401, "UNAUTHENTICATED", "กรุณาเข้าสู่ระบบด้วยรหัสพนักงานและ OTP");
    };

    // เปิดเสมอ: ถ้ายังไม่มี SMS ใช้รหัสเข้าใช้ที่ Central Admin ออกให้
    r.get("/status", (req, res) -> ok(req, res, o("enabled", true, "sms", Sms.provider() != null, "accessCode", true, "registration", true,
        "provinces", Db.q("SELECT id, name FROM provinces ORDER BY sort_order, name").rows())));

    /* ลงทะเบียนด้วยตนเอง: บันทึกเป็นคำขอรออนุมัติ · ตอบข้อความเดียวกันทุกกรณี (ไม่บอกว่ารหัสนี้มีในระบบหรือไม่) */
    r.post("/register", (req, res) -> {
      Map<String, Object> b = req.bodyMap();
      if (!s(b.get("website")).isEmpty()) { ok(req, res, o("submitted", true, "message", REG_MSG), 201); return; } // กับดักบอท
      String code = s(b.get("employeeCode")), name = s(b.get("fullName")).replaceAll("\\s+", " "), phone = normPhone(b.get("phone")),
          unit = s(b.get("unit")), position = s(b.get("position"));
      List<String> errors = new ArrayList<>();
      if (!code(code)) errors.add("รหัสพนักงาน 2–30 ตัว (ตัวอักษร ตัวเลข . _ - /)");
      if (name.length() < 4 || name.length() > 200 || !name.matches("(?s).*\\s.*")) errors.add("กรอกชื่อและนามสกุล");
      if (phone == null) errors.add("เบอร์มือถือ 10 หลัก เช่น 0812345678");
      if (unit.length() < 2 || unit.length() > 200) errors.add("กรอกหน่วยงาน/สังกัด");
      if (position.length() > 150) errors.add("ตำแหน่งยาวเกิน 150 ตัวอักษร");
      double pn = Js.num(b.get("provinceId"));
      Row prov = Js.isInteger(pn) ? Db.q("SELECT id FROM provinces WHERE id=$1", (int) pn).first() : null;
      if (prov == null) errors.add("เลือกจังหวัด");
      if (!Boolean.TRUE.equals(b.get("consent"))) errors.add("ยืนยันว่าข้อมูลเป็นความจริงและยินยอมให้ใช้ติดต่อเรื่องแจ้งซ่อม");
      if (!errors.isEmpty()) throw new ApiError(422, "VALIDATION_ERROR", String.join(" · ", errors), errors.stream().map(m -> o("message", m)).toList());
      if (!ipReg.test(req.ip())) throw new ApiError(429, "RATE_LIMIT", "ส่งคำขอถี่เกินไป กรุณาลองใหม่ภายหลัง");
      Db.tx(c -> {
        Row cur = c.query("SELECT staff_id, reg_status FROM staff_directory WHERE lower(employee_code)=lower($1) FOR UPDATE", code).first();
        Object id = cur == null ? null : cur.get("staff_id");
        if (cur == null) {
          id = c.query("""
              INSERT INTO staff_directory (employee_code, full_name, phone, unit, province_id, active, reg_status, reg_source, reg_position, registered_at)
                VALUES ($1,$2,$3,$4,$5,false,'PENDING','SELF',$6,now()) RETURNING staff_id""",
              code, Js.slice(name, 200), phone, Js.slice(unit, 200), prov.get("id"), position).first().get("staff_id");
        } else if ("REJECTED".equals(cur.get("reg_status"))) {
          // เคยไม่อนุมัติ: ส่งคำขอใหม่ได้
          c.query("""
              UPDATE staff_directory SET full_name=$2, phone=$3, unit=$4, province_id=$5, reg_position=$6, reg_status='PENDING', reg_note='', active=false,
                registered_at=now(), updated_at=now() WHERE staff_id=$1""", id, Js.slice(name, 200), phone, Js.slice(unit, 200), prov.get("id"), position);
        } else return null; // มีอยู่แล้ว (อนุมัติแล้ว/รออนุมัติ): ไม่เปลี่ยนข้อมูล
        staffAudit(c, req, "staff:" + code, o("action", "REGISTER", "entity", "StaffPortal", "recordId", id, "target", code, "detail", o("provinceId", prov.get("id"))));
        return null;
      });
      ok(req, res, o("submitted", true, "message", REG_MSG), 201);
    });

    r.post("/otp", (req, res) -> {
      if (Sms.provider() == null) throw new ApiError(503, "SMS_NOT_CONFIGURED", "ยังไม่เปิดใช้การเข้าระบบด้วย OTP ติดต่อผู้ดูแลระบบ");
      String code = s(req.b("employeeCode"));
      if (!code(code)) throw new ApiError(422, "VALIDATION_ERROR", "กรอกรหัสพนักงานให้ถูกต้อง");
      if (!ipOtp.test(req.ip())) throw new ApiError(429, "RATE_LIMIT", "ขอ OTP ถี่เกินไป กรุณารอ 15 นาที");
      Map<String, Object> generic = o("sent", true, "message", "ถ้ารหัสพนักงานถูกต้อง ระบบส่ง OTP ไปยังเบอร์มือถือที่ลงทะเบียนไว้แล้ว รหัสใช้ได้ " + OTP_MINUTES + " นาที");
      Row st = Db.q("SELECT * FROM staff_directory WHERE lower(employee_code)=lower($1) AND active", code).first();
      if (st == null || !staffOtp.test(st.get("staff_id"))) { ok(req, res, generic); return; } // ไม่บอกว่ารหัสนี้มีอยู่หรือไม่
      String otp = String.format("%06d", RND.nextInt(1000000));
      Db.q("UPDATE staff_otps SET used=true WHERE staff_id=$1 AND NOT used AND kind='SMS'", st.get("staff_id"));
      Db.q("INSERT INTO staff_otps (staff_id, code_hash, expires_at) VALUES ($1,$2, now() + interval '" + OTP_MINUTES + " minutes')", st.get("staff_id"), sha(st.s("staff_id") + ":" + otp));
      try { Sms.send(st.s("phone"), "SATS กรมธนารักษ์ รหัส OTP " + otp + " (ใช้ได้ " + OTP_MINUTES + " นาที) ห้ามบอกรหัสนี้กับผู้อื่น"); }
      catch (Exception e) {
        System.err.println("ส่ง OTP ไม่สำเร็จ: " + e.getMessage());
        throw new ApiError(502, "SMS_FAILED", "ส่ง SMS ไม่สำเร็จ กรุณาลองใหม่ภายหลัง");
      }
      ok(req, res, generic);
    });

    r.post("/verify", (req, res) -> {
      Row pend = Db.q("SELECT reg_status FROM staff_directory WHERE lower(employee_code)=lower($1)", s(req.b("employeeCode"))).first();
      if (pend != null && "PENDING".equals(pend.get("reg_status")))
        throw new ApiError(403, "REGISTRATION_PENDING", "คำขอลงทะเบียนของคุณรอ Central Admin อนุมัติ เมื่ออนุมัติแล้วจะได้รับรหัสเข้าใช้");
      if (!ipVerify.test(req.ip())) throw new ApiError(429, "RATE_LIMIT", "ลองรหัสถี่เกินไป กรุณารอ 15 นาที");
      String code = s(req.b("employeeCode")), raw = s(req.b("otp"));
      // OTP ทาง SMS = ตัวเลข 6 หลัก · รหัสจาก Central Admin = ตัวอักษร/ตัวเลข 8 ตัว
      String kind = raw.matches("^\\d{6}$") ? "SMS" : normAccess(raw).matches("^[A-Z0-9]{8}$") ? "ADMIN" : null;
      String otp = "ADMIN".equals(kind) ? normAccess(raw) : raw;
      ApiError bad = new ApiError(401, "OTP_INVALID", "ADMIN".equals(kind) ? "รหัสเข้าใช้ไม่ถูกต้องหรือหมดอายุ ขอรหัสใหม่จาก Central Admin" : "รหัส OTP ไม่ถูกต้องหรือหมดอายุ ขอรหัสใหม่ได้");
      if (!code(code) || kind == null) throw bad;
      Row st = Db.q("SELECT * FROM staff_directory WHERE lower(employee_code)=lower($1) AND active", code).first();
      if (st == null) throw bad;
      Row row = Db.q("SELECT * FROM staff_otps WHERE staff_id=$1 AND kind=$2 AND NOT used AND expires_at > now() ORDER BY created_at DESC LIMIT 1", st.get("staff_id"), kind).first();
      if (row == null || Js.num(row.get("attempts")) >= 5) throw bad;
      byte[] a = row.s("code_hash").getBytes(StandardCharsets.UTF_8), bb = sha(st.s("staff_id") + ":" + otp).getBytes(StandardCharsets.UTF_8);
      if (!MessageDigest.isEqual(a, bb)) {
        Db.q("UPDATE staff_otps SET attempts=attempts+1 WHERE otp_id=$1", row.get("otp_id"));
        throw bad;
      }
      String t = Tickets.token(32);
      Db.tx(c -> {
        c.query("UPDATE staff_otps SET used=true WHERE otp_id=$1", row.get("otp_id"));
        c.query("INSERT INTO staff_sessions (token_hash, staff_id, expires_at) VALUES ($1,$2, now() + interval '" + SESSION_HOURS + " hours')", sha(t), st.get("staff_id"));
        c.query("UPDATE staff_directory SET last_login_at=now() WHERE staff_id=$1", st.get("staff_id"));
        c.query("DELETE FROM staff_sessions WHERE expires_at < now()");
        req.staff = st;
        staffAudit(c, req, staffName(req), o("action", "LOGIN", "entity", "StaffPortal", "recordId", st.get("staff_id"), "target", st.get("employee_code"),
            "detail", o("method", "ADMIN".equals(kind) ? "ACCESS_CODE" : "SMS_OTP")));
        return null;
      });
      res.cookie(COOKIE, t, true, "strict", Config.cookieSecure, null, (long) SESSION_HOURS * 3600000);
      ok(req, res, o("fullName", st.get("full_name")));
    });

    r.post("/logout", (req, res) -> {
      String t = req.cookie(COOKIE);
      if (t != null) Db.q("DELETE FROM staff_sessions WHERE token_hash=$1", sha(t));
      res.clearCookie(COOKIE);
      ok(req, res, o("loggedOut", true));
    });

    r.get("/me", auth, (req, res) -> {
      Row st = req.staff;
      var h = holdings(st);
      List<Row> tickets = Db.q("""
          SELECT t.*, e.asset_tag
            FROM service_tickets t LEFT JOIN equipment e ON e.equipment_id=t.equipment_id WHERE t.staff_id=$1 ORDER BY t.created_at DESC LIMIT 30""", st.get("staff_id")).rows();
      Map<String, Object> open = new LinkedHashMap<>();
      if (!h.get("devices").isEmpty()) {
        for (Row x : Db.q("""
            SELECT equipment_id, count(*)::int n FROM service_tickets WHERE equipment_id = ANY($1::uuid[])
              AND status IN ('NEW','ASSIGNED','IN_PROGRESS','WAITING') GROUP BY 1""", h.get("devices").stream().map(d -> d.get("equipmentId")).toList()).rows())
          open.put(x.s("equipment_id"), x.get("n"));
      }
      String phone = st.s("phone");
      ok(req, res, o("profile", o("employeeCode", st.get("employee_code"), "fullName", st.get("full_name"), "unit", st.get("unit"),
              "phoneHint", "•••••••" + phone.substring(Math.max(0, phone.length() - 3))),
          "devices", h.get("devices").stream().map(d -> { Map<String, Object> x = new LinkedHashMap<>(d); x.put("openTickets", open.getOrDefault(Js.string(d.get("equipmentId")), 0)); return x; }).toList(),
          "licenses", h.get("licenses"),
          "tickets", tickets.stream().map(t -> o("ticketNo", t.get("ticket_no"), "statusToken", t.get("public_token"), "status", t.get("status"),
              "statusName", Tickets.TICKET_STATUS.get(t.s("status")), "categoryName", Ai.TICKET_CATEGORIES.get(t.s("category")), "symptom", t.get("symptom"),
              "resolution", "RESOLVED".equals(t.get("status")) || "CLOSED".equals(t.get("status")) ? t.get("resolution") : "",
              "assetTag", Js.or(t.get("asset_tag"), t.get("asset_tag_text")), "createdAt", t.get("created_at"), "resolvedAt", t.get("resolved_at"),
              "flow", Tickets.simpleFlow(t))).toList(),
          "categories", Ai.TICKET_CATEGORIES));
    });

    r.post("/tickets", auth, (req, res) -> {
      Row st = req.staff;
      Map<String, Object> b = req.bodyMap();
      if (!staffTicket.test(st.get("staff_id"))) throw new ApiError(429, "RATE_LIMIT", "แจ้งถี่เกินไป กรุณารอสักครู่ หรือโทรแจ้งผู้ดูแลระบบ");
      String symptom = s(b.get("symptom"));
      if (symptom.length() < 3 || symptom.length() > 2000) throw new ApiError(422, "VALIDATION_ERROR", "อธิบายอาการ 3–2000 ตัวอักษร");
      String cp = Js.slice(s(b.get("contactPhone")), 40);
      String phone = cp.isEmpty() ? st.s("phone") : cp;
      if (!phone.matches("^[0-9+\\-\\s#()ต่อ.]{0,40}$")) throw new ApiError(422, "VALIDATION_ERROR", "เบอร์ติดต่อไม่ถูกรูปแบบ");
      Row e0 = null;
      if (Js.truthy(b.get("equipmentId"))) {
        if (!uuid(s(b.get("equipmentId")))) throw new ApiError(422, "VALIDATION_ERROR", "เลือกเครื่องไม่ถูกต้อง");
        String want = s(b.get("equipmentId")).toLowerCase();
        Map<String, Object> mine = holdings(st).get("devices").stream().filter(d -> want.equals(Js.string(d.get("equipmentId")))).findFirst().orElse(null);
        if (mine == null) throw new ApiError(422, "VALIDATION_ERROR", "แจ้งได้เฉพาะเครื่องที่ลงทะเบียนเป็นของคุณ ถ้าเป็นเครื่องอื่นให้สแกน QR ที่เครื่อง");
        e0 = Db.q("""
            SELECT e.equipment_id, e.asset_tag, e.equipment_name, ty.type_name, l.location_name, l.province_id, p.name AS province_name
              FROM equipment e JOIN equipment_types ty ON ty.equipment_type_id=e.equipment_type_id LEFT JOIN locations l ON l.location_id=e.location_id
              LEFT JOIN provinces p ON p.id=l.province_id WHERE e.equipment_id=$1""", mine.get("equipmentId")).first();
      }
      final Row e = e0;
      String category = Ai.TICKET_CATEGORIES.containsKey(Js.string(b.get("category"))) ? Js.string(b.get("category")) : null;
      Map<String, Object> ai = Tickets.tryTriage(symptom, e == null ? null : e.s("type_name"), e == null ? null : e.s("asset_tag"), 20000);
      Row row = Db.tx(c -> {
        String no = Tickets.nextNo(c);
        Object prov = e != null && e.get("province_id") != null ? e.get("province_id") : st.get("province_id");
        Row t = c.query("""
            INSERT INTO service_tickets (ticket_no, public_token, equipment_id, asset_tag_text, province_id, channel, reporter_name, reporter_phone,
                reporter_unit, category, priority, symptom, ai_suggestion, staff_id) VALUES ($1,$2,$3,$4,$5,'WEB',$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *""",
            no, Tickets.token(18), e == null ? null : e.get("equipment_id"), e != null ? e.get("asset_tag") : Js.slice(s(b.get("assetTagText")), 60), prov,
            st.get("full_name"), phone, st.get("unit"), category != null ? category : ai != null ? ai.get("category") : "OTHER", ai != null ? ai.get("priority") : "MEDIUM",
            symptom, Tickets.aiSug(ai), st.get("staff_id")).first();
        c.query("INSERT INTO service_ticket_notes (ticket_id, kind, note) VALUES ($1,'STATUS',$2)", t.get("ticket_id"), "แจ้งผ่าน" + Tickets.CHANNEL_TH.get("WEB") + "โดยผู้ใช้เครื่อง");
        staffAudit(c, req, staffName(req), o("action", "CREATE", "entity", "ServiceTicket", "recordId", t.get("ticket_id"), "target", no + (e != null ? " · " + e.s("asset_tag") : ""),
            "detail", o("channel", "WEB", "staff", st.get("employee_code"))));
        if (ai != null) staffAudit(c, req, staffName(req), o("action", "AI_SUGGEST", "entity", "AI", "target", "วิเคราะห์ใบแจ้งปัญหาเครื่อง · " + no,
            "detail", o("feature", "ticket_triage", "model", ai.get("model"), "ms", ai.get("ms"))));
        return t;
      });
      Tickets.notifyNewTicket(req, row, e);
      ok(req, res, o("ticketNo", row.get("ticket_no"), "statusToken", row.get("public_token"), "statusName", Tickets.TICKET_STATUS.get(row.s("status")),
          "categoryName", Ai.TICKET_CATEGORIES.get(row.s("category")), "priorityName", Ai.TICKET_PRIORITY.get(row.s("priority")),
          "tips", ai != null ? ai.get("tips") : List.of()), 201);
    });
    return r;
  }

  // ------------------------------------------------------------------ ผู้ดูแล: รายชื่อเจ้าหน้าที่สำหรับพอร์ทัล
  static final Object[][] HEAD = {
      {"employee_code", Pattern.compile("รหัส\\s*(พนักงาน|เจ้าหน้าที่|ประจำตัว)|employee|emp.?code|staff.?id", Pattern.CASE_INSENSITIVE)},
      {"full_name", Pattern.compile("ชื่อ|name", Pattern.CASE_INSENSITIVE)},
      {"phone", Pattern.compile("มือถือ|โทรศัพท์|เบอร์|phone|mobile", Pattern.CASE_INSENSITIVE)},
      {"unit", Pattern.compile("หน่วยงาน|ฝ่าย|สังกัด|unit|department", Pattern.CASE_INSENSITIVE)},
      {"province", Pattern.compile("จังหวัด|province", Pattern.CASE_INSENSITIVE)},
  };

  public static Router adminRouter() {
    Router r = new Router();
    Handler upload = Uploads.single("file", Config.maxExcelBytes);
    r.use((req, res) -> { if (!V1Util.isCentralAdmin(req.user)) throw new ApiError(403, "FORBIDDEN", "รายชื่อเจ้าหน้าที่สำหรับพอร์ทัลจัดการได้เฉพาะ Central Admin"); });

    r.get("/", (req, res) -> {
      String term = Js.slice(s(req.q("q")), 80);
      List<Object> params = new ArrayList<>();
      List<String> conds = new ArrayList<>();
      if (!term.isEmpty()) {
        params.add("%" + term + "%");
        String p = "$" + params.size();
        conds.add("(d.employee_code ILIKE " + p + " OR d.full_name ILIKE " + p + " OR d.unit ILIKE " + p + ")");
      }
      String rs = s(req.q("reg")).toUpperCase();
      if (List.of("PENDING", "APPROVED", "REJECTED").contains(rs)) { params.add(rs); conds.add("d.reg_status=$" + params.size()); }
      String where = conds.isEmpty() ? "true" : String.join(" AND ", conds);
      List<Row> rows = Db.q("""
          SELECT d.*, p.name AS province_name,
              (SELECT count(DISTINCT sl.equipment_id) FROM software_licenses sl WHERE sl.status <> 'REMOVED' AND sl.equipment_id IS NOT NULL AND (
                (sl.user_name <> '' AND sats_norm_name(sl.user_name)=sats_norm_name(d.full_name))
                OR regexp_replace(sl.phone, '\\D', '', 'g') = d.phone))::int AS devices,
              (SELECT max(o.expires_at) FROM staff_otps o WHERE o.staff_id=d.staff_id AND o.kind='ADMIN' AND NOT o.used AND o.expires_at > now()) AS code_until
            FROM staff_directory d LEFT JOIN provinces p ON p.id=d.province_id WHERE""" + " " + where + " " + """
            ORDER BY (d.reg_status='PENDING') DESC, CASE WHEN d.reg_status='PENDING' THEN d.registered_at END, d.full_name LIMIT 500""", params.toArray()).rows();
      Object pending = Db.q("SELECT count(*)::int n FROM staff_directory WHERE reg_status='PENDING'").first().get("n");
      ok(req, res, rows.stream().map(d -> o("staffId", d.get("staff_id"), "employeeCode", d.get("employee_code"), "fullName", d.get("full_name"), "phone", d.get("phone"),
          "unit", d.get("unit"), "provinceName", d.get("province_name"), "active", d.get("active"), "lastLoginAt", d.get("last_login_at"), "devices", d.get("devices"),
          "accessCodeUntil", d.get("code_until"), "regStatus", d.get("reg_status"), "regSource", d.get("reg_source"), "position", d.get("reg_position"),
          "regNote", d.get("reg_note"), "registeredAt", d.get("registered_at"), "reviewedBy", d.get("reviewed_by"), "reviewedAt", d.get("reviewed_at"))).toList(),
          200, o("smsEnabled", Sms.provider() != null, "count", rows.size(), "pending", pending));
    });

    /* อนุมัติคำขอลงทะเบียน: เปิดใช้บัญชี และออกรหัสเข้าใช้ให้ทันที (แจ้งเจ้าหน้าที่ทางโทรศัพท์) */
    r.post("/:id/approve", (req, res) -> {
      String id = req.param("id");
      if (!uuid(id)) throw new ApiError(404, "NOT_FOUND", "ไม่พบคำขอ");
      Map<String, Object> out = Db.tx(c -> {
        Row st = c.query("SELECT * FROM staff_directory WHERE staff_id=$1 FOR UPDATE", id).first();
        if (st == null) throw new ApiError(404, "NOT_FOUND", "ไม่พบคำขอ");
        if (!"PENDING".equals(st.get("reg_status"))) throw new ApiError(409, "NOT_PENDING", "คำขอนี้ไม่ได้รออนุมัติ");
        c.query("UPDATE staff_directory SET reg_status='APPROVED', active=true, reviewed_by=$2, reviewed_at=now(), updated_at=now() WHERE staff_id=$1", st.get("staff_id"), req.user.get("username"));
        V1Util.audit(c, req, o("action", "APPROVE", "entity", "StaffRegistration", "recordId", st.get("staff_id"), "target", st.get("employee_code")));
        String code = null;
        Object until = null;
        if (!Boolean.FALSE.equals(req.b("issueCode"))) {
          code = accessCode();
          until = c.query("INSERT INTO staff_otps (staff_id, code_hash, expires_at, kind, issued_by) VALUES ($1,$2, now() + interval '" + ACCESS_HOURS + " hours','ADMIN',$3) RETURNING expires_at",
              st.get("staff_id"), sha(st.s("staff_id") + ":" + code), req.user.get("username")).first().get("expires_at");
          V1Util.audit(c, req, o("action", "ISSUE_ACCESS_CODE", "entity", "StaffPortal", "recordId", st.get("staff_id"), "target", st.get("employee_code"), "detail", o("hours", ACCESS_HOURS)));
        }
        return o("employeeCode", st.get("employee_code"), "fullName", st.get("full_name"), "phone", st.get("phone"), "accessCode", code == null ? null : fmtCode(code), "expiresAt", until);
      });
      ok(req, res, out);
    });

    r.post("/:id/reject", (req, res) -> {
      String id = req.param("id");
      if (!uuid(id)) throw new ApiError(404, "NOT_FOUND", "ไม่พบคำขอ");
      String note = Js.slice(s(req.b("note")), 500);
      if (note.length() < 3) throw new ApiError(422, "VALIDATION_ERROR", "ระบุเหตุผลที่ไม่อนุมัติ");
      Row st = Db.q("UPDATE staff_directory SET reg_status='REJECTED', active=false, reg_note=$2, reviewed_by=$3, reviewed_at=now(), updated_at=now() WHERE staff_id=$1 AND reg_status='PENDING' RETURNING employee_code",
          id, note, req.user.get("username")).first();
      if (st == null) throw new ApiError(409, "NOT_PENDING", "คำขอนี้ไม่ได้รออนุมัติ");
      Db.q("DELETE FROM staff_sessions WHERE staff_id=$1", id);
      V1Util.audit(req, o("action", "REJECT", "entity", "StaffRegistration", "recordId", id, "target", st.get("employee_code"), "detail", o("note", note)));
      ok(req, res, o("rejected", true));
    });

    /* นำเข้า Excel: รหัสพนักงาน · ชื่อ-สกุล · เบอร์มือถือ · หน่วยงาน · จังหวัด (ปรับปรุงตามรหัสพนักงาน) */
    r.post("/import", upload, (req, res) -> {
      if (req.file == null) throw new ApiError(422, "VALIDATION_ERROR", "เลือกไฟล์ .xlsx");
      List<Map<String, Object>> rows = new ArrayList<>();
      List<String> errors = new ArrayList<>();
      try (XSSFWorkbook wb = loadWb(req.file.buffer())) {
        Sheet ws = wb.getSheetAt(0);
        int headerRow = -1;
        Map<String, Integer> cols = new LinkedHashMap<>();
        for (int i = 0; i <= Math.min(9, ws.getLastRowNum()) && headerRow < 0; i++) {
          var row = ws.getRow(i);
          if (row == null) continue;
          Map<String, Integer> found = new LinkedHashMap<>();
          for (var c : row) {
            String t = s(Xlsx.cellText(c));
            for (Object[] h : HEAD) {
              String k = (String) h[0];
              if (!found.containsKey(k) && ((Pattern) h[1]).matcher(t).find() && !(k.equals("full_name") && t.matches("(?s).*(รหัส|หน่วยงาน).*"))) found.put(k, c.getColumnIndex());
            }
          }
          if (found.containsKey("employee_code") && found.containsKey("full_name") && found.containsKey("phone")) { headerRow = i; cols = found; }
        }
        if (headerRow < 0) throw new ApiError(422, "VALIDATION_ERROR", "ไม่พบหัวคอลัมน์ รหัสพนักงาน / ชื่อ-สกุล / เบอร์มือถือ");
        List<Row> provinces = Db.q("SELECT id, name FROM provinces").rows();
        for (int i = headerRow + 1; i <= ws.getLastRowNum(); i++) {
          var row = ws.getRow(i);
          if (row == null) continue;
          final Map<String, Integer> cc = cols;
          java.util.function.Function<String, String> get = k -> cc.containsKey(k) ? s(Xlsx.cellText(row.getCell(cc.get(k)))) : "";
          String code = get.apply("employee_code"), name = get.apply("full_name");
          if (code.isEmpty() && name.isEmpty()) continue;
          String phone = normPhone(get.apply("phone"));
          int n = i + 1;
          if (!code(code)) { errors.add("แถว " + n + ": รหัสพนักงานไม่ถูกต้อง"); continue; }
          if (name.length() < 2) { errors.add("แถว " + n + ": ไม่มีชื่อ"); continue; }
          if (phone == null) { errors.add("แถว " + n + ": เบอร์มือถือไม่ถูกต้อง (ต้องเป็นมือถือ 10 หลัก)"); continue; }
          String pv = get.apply("province");
          Row prov = pv.isEmpty() ? null : provinces.stream().filter(p -> p.s("name").equals(pv) || pv.contains(p.s("name"))).findFirst().orElse(null);
          rows.add(o("code", code, "name", Js.slice(name, 200), "phone", phone, "unit", Js.slice(get.apply("unit"), 200), "provinceId", prov == null ? null : prov.get("id")));
          if (rows.size() > 20000) throw new ApiError(422, "VALIDATION_ERROR", "ไฟล์ใหญ่เกิน 20,000 แถว");
        }
      }
      if (!errors.isEmpty()) throw new ApiError(422, "VALIDATION_ERROR", "พบข้อผิดพลาด " + errors.size() + " แถว ยังไม่บันทึก: " + String.join(" · ", errors.subList(0, Math.min(10, errors.size()))),
          errors.subList(0, Math.min(200, errors.size())));
      int[] cnt = {0, 0};
      Db.tx(c -> {
        for (Map<String, Object> x : rows) {
          Row r0 = c.query("""
              INSERT INTO staff_directory (employee_code, full_name, phone, unit, province_id) VALUES ($1,$2,$3,$4,$5)
                ON CONFLICT (lower(employee_code)) DO UPDATE SET full_name=EXCLUDED.full_name, phone=EXCLUDED.phone, unit=EXCLUDED.unit,
                  province_id=coalesce(EXCLUDED.province_id, staff_directory.province_id), updated_at=now()
                RETURNING (xmax = 0) AS ins""", x.get("code"), x.get("name"), x.get("phone"), x.get("unit"), x.get("provinceId")).first();
          if (r0.bool("ins")) cnt[0]++; else cnt[1]++;
        }
        String fn = req.file.originalname();
        V1Util.audit(c, req, o("action", "IMPORT", "entity", "StaffDirectory", "target", Js.truthy(fn) ? Js.slice(fn, 120) : "staff.xlsx", "detail", o("inserted", cnt[0], "updated", cnt[1])));
        return null;
      });
      ok(req, res, o("inserted", cnt[0], "updated", cnt[1], "total", rows.size()));
    });

    /* ออกรหัสเข้าใช้ (แทน SMS) · แสดงครั้งเดียว · ใช้ได้ครั้งเดียวภายใน 24 ชม. · รหัสเดิมที่ยังไม่ใช้ถูกยกเลิก */
    r.post("/:id/access-code", (req, res) -> {
      String id = req.param("id");
      if (!uuid(id)) throw new ApiError(404, "NOT_FOUND", "ไม่พบเจ้าหน้าที่");
      Row st = Db.q("SELECT * FROM staff_directory WHERE staff_id=$1", id).first();
      if (st == null) throw new ApiError(404, "NOT_FOUND", "ไม่พบเจ้าหน้าที่");
      if (!st.bool("active")) throw new ApiError(409, "INACTIVE", "บัญชีนี้ปิดอยู่ เปิดใช้งานก่อนออกรหัส");
      String code = accessCode();
      Row row = Db.tx(c -> {
        c.query("UPDATE staff_otps SET used=true WHERE staff_id=$1 AND NOT used AND kind='ADMIN'", st.get("staff_id"));
        Row x = c.query("INSERT INTO staff_otps (staff_id, code_hash, expires_at, kind, issued_by) VALUES ($1,$2, now() + interval '" + ACCESS_HOURS + " hours','ADMIN',$3) RETURNING expires_at",
            st.get("staff_id"), sha(st.s("staff_id") + ":" + code), req.user == null ? null : req.user.get("username")).first();
        // ไม่บันทึกตัวรหัสใน Audit
        V1Util.audit(c, req, o("action", "ISSUE_ACCESS_CODE", "entity", "StaffPortal", "recordId", st.get("staff_id"), "target", st.get("employee_code"), "detail", o("hours", ACCESS_HOURS)));
        return x;
      });
      ok(req, res, o("accessCode", fmtCode(code), "expiresAt", row.get("expires_at"), "employeeCode", st.get("employee_code"), "fullName", st.get("full_name")), 201);
    });

    r.patch("/:id", (req, res) -> {
      String id = req.param("id");
      if (!uuid(id)) throw new ApiError(404, "NOT_FOUND", "ไม่พบเจ้าหน้าที่");
      Map<String, Object> b = req.bodyMap();
      List<String> sets = new ArrayList<>();
      List<Object> vals = new ArrayList<>(List.of(id));
      if (b.get("active") instanceof Boolean active) {
        Row cur = Db.q("SELECT reg_status FROM staff_directory WHERE staff_id=$1", id).first();
        Object rs = cur == null ? null : cur.get("reg_status");
        if (active && Js.truthy(rs) && !"APPROVED".equals(rs)) throw new ApiError(409, "NOT_APPROVED", "คำขอลงทะเบียนนี้ยังไม่ได้อนุมัติ ใช้ปุ่มอนุมัติ");
        vals.add(active); sets.add("active=$" + vals.size());
      }
      if (b.containsKey("phone")) {
        String p = normPhone(b.get("phone"));
        if (p == null) throw new ApiError(422, "VALIDATION_ERROR", "เบอร์มือถือไม่ถูกต้อง");
        vals.add(p); sets.add("phone=$" + vals.size());
      }
      if (sets.isEmpty()) throw new ApiError(400, "NO_CHANGE", "ไม่มีอะไรเปลี่ยน");
      Row before = Db.q("SELECT active, phone, employee_code FROM staff_directory WHERE staff_id=$1", id).first();
      if (before == null) throw new ApiError(404, "NOT_FOUND", "ไม่พบเจ้าหน้าที่");
      Db.q("UPDATE staff_directory SET " + String.join(",", sets) + ", updated_at=now() WHERE staff_id=$1", vals.toArray());
      if (Boolean.FALSE.equals(b.get("active")) || b.containsKey("phone")) Db.q("DELETE FROM staff_sessions WHERE staff_id=$1", id);
      V1Util.audit(req, o("action", "UPDATE", "entity", "StaffDirectory", "recordId", id, "target", before.get("employee_code"),
          "before", o("active", before.get("active"), "phone", before.get("phone")),
          "after", o("active", b.get("active") != null ? b.get("active") : before.get("active"), "phone", b.containsKey("phone") ? normPhone(b.get("phone")) : before.get("phone"))));
      ok(req, res, o("updated", true));
    });
    return r;
  }
  static XSSFWorkbook loadWb(byte[] buf) {
    try { return new XSSFWorkbook(new ByteArrayInputStream(buf)); } catch (Exception e) { throw new ApiError(422, "VALIDATION_ERROR", "อ่านไฟล์ไม่ได้ ต้องเป็น .xlsx"); }
  }
}
