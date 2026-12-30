package th.go.treasury.sats.site;

import static th.go.treasury.sats.core.Json.o;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import th.go.treasury.sats.auth.Auth;
import th.go.treasury.sats.core.AuditArchive;
import th.go.treasury.sats.core.Config;
import th.go.treasury.sats.core.Db;
import th.go.treasury.sats.core.Js;
import th.go.treasury.sats.core.Json;
import th.go.treasury.sats.core.Qr;
import th.go.treasury.sats.core.Row;
import th.go.treasury.sats.core.Storage;
import th.go.treasury.sats.web.Handler;
import th.go.treasury.sats.web.HttpError;
import th.go.treasury.sats.web.Req;
import th.go.treasury.sats.web.Res;
import th.go.treasury.sats.web.Router;
import th.go.treasury.sats.web.Uploads;

/**
 * API เดิมของระบบผัง CCTV (/api/...) — แปลงจากส่วน createApp() ใน src/app.js
 * ล็อกอิน + MFA, ผู้ใช้, จังหวัด/ไซต์, ทะเบียนกล้อง (Excel), ผังรายชั้น, ผนังห้อง/ช่องโซน, RE-PING และคำสั่งกล้อง
 */
public final class SiteApi {
  private SiteApi() {}
  static final String SITE_CODE = "^[A-Za-z0-9][A-Za-z0-9_-]{1,39}$";
  static final String LOCKED = "ล็อกอินผิดหลายครั้ง กรุณารอ 15 นาที";

  static String sniffImage(byte[] buf, String name) {
    if (buf.length > 3 && (buf[0] & 0xff) == 0x89 && new String(buf, 1, 3, StandardCharsets.ISO_8859_1).equals("PNG")) return "image/png";
    if (buf.length > 1 && (buf[0] & 0xff) == 0xff && (buf[1] & 0xff) == 0xd8) return "image/jpeg";
    if (buf.length > 12 && new String(buf, 0, 4, StandardCharsets.ISO_8859_1).equals("RIFF") && new String(buf, 8, 4, StandardCharsets.ISO_8859_1).equals("WEBP")) return "image/webp";
    String text = new String(buf, 0, Math.min(buf.length, 4096), StandardCharsets.UTF_8);
    if (name.toLowerCase().endsWith(".svg") && java.util.regex.Pattern.compile("<svg[\\s>]", java.util.regex.Pattern.CASE_INSENSITIVE).matcher(text).find()) return "image/svg+xml";
    return null;
  }
  static boolean isXlsx(byte[] b) { return b.length > 1 && b[0] == 0x50 && b[1] == 0x4b; }
  static String validateGatewayUrl(String u) {
    if (u == null || u.isEmpty()) return "";
    java.net.URI url;
    try { url = new java.net.URI(u); if (url.getScheme() == null || url.getHost() == null) throw new Exception(); } catch (Exception e) { throw new HttpError(400, "gateway_url ไม่ถูกรูปแบบ"); }
    if (!List.of("http", "https").contains(url.getScheme().toLowerCase())) throw new HttpError(400, "gateway_url ต้องเป็น http หรือ https");
    String s = url.toString();
    if (url.getRawPath() == null || url.getRawPath().isEmpty()) s = s.replaceFirst("(//[^/?#]+)", "$1/");
    return s.replaceAll("/+$", "");
  }

  /** นับครั้งที่ผิดและบันทึก ครบเกณฑ์ = บันทึกการล็อกบัญชีด้วย */
  static void failLogin(Req req, String key, String username, String action, Object userId) {
    int n = Auth.loginFailed(key);
    Db.q("INSERT INTO audit_log (user_id, username, action, ip) VALUES ($1,$2,$3,$4)", userId, Js.slice(username, 100), action, req.ip());
    if (n == Auth.LOGIN_MAX_FAILS)
      Db.q("INSERT INTO audit_log (user_id, username, action, target, ip) VALUES ($1,$2,'login_locked',$3,$4)", userId, Js.slice(username, 100), "ผิด " + n + " ครั้งใน 15 นาที ล็อก 15 นาที", req.ip());
  }
  static Map<String, Object> finishLogin(Req req, Res res, Row u, Map<String, Object> detail) {
    Auth.loginOk(req.ip() + "|" + u.s("username").toLowerCase());
    Auth.createSession(res, u.get("id"));
    Db.q("UPDATE users SET last_login_at=now() WHERE id=$1", u.get("id"));
    req.user = u;
    Sites.audit(req, "login", null, "", detail);
    AuditArchive.archiveSoon();
    return o("id", u.get("id"), "username", u.get("username"), "display_name", u.get("display_name"), "role", u.get("role"));
  }
  static String issuer() { return Config.mfaIssuer == null || Config.mfaIssuer.isEmpty() ? "CCTV3D กรมธนารักษ์" : Config.mfaIssuer; }
  static String enc(String s) { return java.net.URLEncoder.encode(s, StandardCharsets.UTF_8).replace("+", "%20"); }

  public static void mount(Router app) {
    Handler planUpload = Uploads.single("file", Config.maxPlanBytes);
    Handler excelUpload = Uploads.single("file", Config.maxExcelBytes);

    // ---------------------------------------------------------------- สถานะระบบ
    app.get("/api/health", (req, res) -> {
      boolean db = false, st = false;
      try { Db.q("SELECT 1"); db = true; } catch (Exception e) { /* รายงานด้านล่าง */ }
      try { Storage.store.health(); st = true; } catch (Exception e) { /* รายงานด้านล่าง */ }
      res.status(db && st ? 200 : 503).json(o("db", db, "storage", st));
    });

    // ---------------------------------------------------------------- ล็อกอิน
    app.post("/api/auth/login", (req, res) -> {
      String username = Js.string(req.b("username")).trim();
      String password = Js.string(req.b("password"));
      String key = req.ip() + "|" + username.toLowerCase();
      if (Auth.loginBlocked(key)) { res.status(429).json(o("error", LOCKED)); return; }
      Row u = Db.q("SELECT * FROM users WHERE lower(username)=lower($1) AND NOT disabled", username).first();
      if (u == null || !Auth.verifyPassword(password, u.s("password_hash"))) {
        failLogin(req, key, username, "login_failed", u == null ? null : u.get("id"));
        res.status(401).json(o("error", "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง"));
        return;
      }
      if (!Auth.mfaRequired(u)) { res.json(finishLogin(req, res, u, null)); return; }
      // ขั้นที่ 2: ใส่รหัส 6 หลักจากแอป Authenticator (ตั้งครั้งแรก = สร้าง secret ให้สแกน)
      String ticket = Auth.randomToken(32);
      boolean enroll = u.get("mfa_enabled_at") == null;
      String secret = enroll ? Auth.newTotpSecret() : null;
      Db.q("INSERT INTO mfa_tickets (token_hash, user_id, secret, expires_at) VALUES ($1,$2,$3, now() + interval '5 minutes')", Auth.sha(ticket), u.get("id"), secret);
      if (!enroll) { res.json(o("mfa", "verify", "ticket", ticket)); return; }
      String uri = "otpauth://totp/" + enc(issuer() + ":" + u.s("username")) + "?secret=" + secret + "&issuer=" + enc(issuer()) + "&algorithm=SHA1&digits=6&period=30";
      String qr = Qr.svg(uri);
      res.json(o("mfa", "enroll", "ticket", ticket, "secret", secret, "uri", uri, "qr", "data:image/svg+xml;base64," + Base64.getEncoder().encodeToString(qr.getBytes(StandardCharsets.UTF_8))));
    });

    app.post("/api/auth/mfa", (req, res) -> {
      String ticket = Js.string(req.b("ticket"));
      String code = Js.string(req.b("code")).trim();
      Row t = Db.q("""
          SELECT t.*, u.username FROM mfa_tickets t JOIN users u ON u.id=t.user_id
          WHERE t.token_hash=$1 AND t.expires_at > now() AND NOT u.disabled""", Auth.sha(ticket)).first();
      if (t == null) { res.status(401).json(o("error", "หมดเวลายืนยันตัวตน กรุณาเข้าสู่ระบบใหม่", "restart", true)); return; }
      String key = req.ip() + "|" + t.s("username").toLowerCase();
      if (Auth.loginBlocked(key) || t.integer("attempts") >= 5) {
        Db.q("DELETE FROM mfa_tickets WHERE token_hash=$1", t.get("token_hash"));
        res.status(429).json(o("error", LOCKED, "restart", true));
        return;
      }
      Row u = Db.q("SELECT * FROM users WHERE id=$1", t.get("user_id")).first();
      String how = null;
      Long step = null;
      List<String> recovery = null;
      List<Object> rec = u.list("mfa_recovery");
      if (t.get("secret") != null) {
        step = Auth.verifyTotp(t.s("secret"), code, null);
        if (step != null) how = "enrolled";
      } else if (code.replaceAll("\\s", "").matches("^\\d{6}$")) {
        step = Auth.verifyTotp(u.s("mfa_secret"), code, u.get("mfa_last_step"));
        if (step != null) how = "totp";
      } else if (rec != null && rec.contains(Auth.recoveryHash(code))) {
        how = "recovery";
      }
      if (how == null) {
        Db.q("UPDATE mfa_tickets SET attempts=attempts+1 WHERE token_hash=$1", t.get("token_hash"));
        failLogin(req, key, u.s("username"), "mfa_failed", u.get("id"));
        res.status(401).json(o("error", "รหัสยืนยันไม่ถูกต้อง"));
        return;
      }
      Db.q("DELETE FROM mfa_tickets WHERE token_hash=$1", t.get("token_hash"));
      req.user = u;
      if (how.equals("enrolled")) {
        List<String>[] rc = Auth.newRecoveryCodes();
        recovery = rc[0];
        Db.q("UPDATE users SET mfa_secret=$1, mfa_enabled_at=now(), mfa_last_step=$2, mfa_recovery=$3 WHERE id=$4", t.get("secret"), step, rc[1], u.get("id"));
        Sites.audit(req, "mfa_enrolled");
      } else if (how.equals("totp")) {
        Db.q("UPDATE users SET mfa_last_step=$1 WHERE id=$2", step, u.get("id"));
      } else {
        Db.q("UPDATE users SET mfa_recovery=array_remove(mfa_recovery, $1) WHERE id=$2", Auth.recoveryHash(code), u.get("id"));
        Sites.audit(req, "mfa_recovery_used", null, "", o("remaining", (rec == null ? 0 : rec.size()) - 1));
      }
      Map<String, Object> out = finishLogin(req, res, u, o("mfa", how));
      if (recovery != null) out.put("recovery", recovery);
      res.json(out);
    });

    app.post("/api/auth/logout", (req, res) -> {
      if (req.user != null) Sites.audit(req, "logout");
      Auth.destroySession(req, res);
      res.json(o("ok", true));
    });
    app.get("/api/auth/me", Auth.requireRole("viewer"), (req, res) -> {
      Map<String, Object> out = new LinkedHashMap<>(req.user);
      List<String> perms = new ArrayList<>();
      for (String p : List.of("equipment.write", "equipment.lifecycle", "equipment.assign", "equipment.operational", "refdata.write", "audit.read", "inventory.request", "inventory.manage"))
        if (Auth.hasPerm(req.user, p)) perms.add(p);
      out.put("perms", perms);
      res.json(out);
    });
    app.post("/api/auth/password", Auth.requireRole("viewer"), (req, res) -> {
      Row u = Db.q("SELECT password_hash FROM users WHERE id=$1", req.user.get("id")).first();
      if (!Auth.verifyPassword(Js.string(req.b("current")), u.s("password_hash"))) throw new HttpError(400, "รหัสผ่านเดิมไม่ถูกต้อง");
      String bad = Auth.checkPasswordPolicy(req.b("next"));
      if (bad != null) throw new HttpError(400, bad);
      Db.q("UPDATE users SET password_hash=$1 WHERE id=$2", Auth.hashPassword((String) req.b("next")), req.user.get("id"));
      Sites.audit(req, "password_changed");
      res.json(o("ok", true));
    });

    // ---------------------------------------------------------------- จังหวัด / ไซต์
    app.get("/api/provinces", Auth.requireRole("viewer"), (req, res) -> {
      List<Row> r = Db.q("""
          SELECT p.id, p.name, count(s.id)::int AS site_count FROM provinces p
          LEFT JOIN sites s ON s.province_id=p.id AND NOT s.archived
          GROUP BY p.id ORDER BY p.sort_order, p.name""").rows();
      res.json(r.stream().filter(p -> Auth.canSeeProvince(req.user, p.get("id"))).toList());
    });

    app.get("/api/sites", Auth.requireRole("viewer"), (req, res) -> {
      Integer pid = Js.truthy(req.q("province")) ? Sites.intParam(req.q("province"), "province") : null;
      List<Row> r = Db.q("""
          SELECT s.*, p.name AS province_name,
            (SELECT jsonb_array_length(data->'cameras') FROM site_registers r WHERE r.site_id=s.id ORDER BY version DESC LIMIT 1) AS camera_count
          FROM sites s JOIN provinces p ON p.id=s.province_id
          WHERE NOT s.archived AND ($1::int IS NULL OR s.province_id=$1) ORDER BY p.sort_order, s.name""", pid).rows();
      res.json(r.stream().filter(s -> Auth.canSeeProvince(req.user, s.get("province_id"))).map(s -> {
        Map<String, Object> m = Sites.publicSite(s);
        m.put("camera_count", s.get("camera_count") == null ? 0 : s.get("camera_count"));
        return m;
      }).toList());
    });

    app.post("/api/sites", Auth.requireRole("admin"), (req, res) -> {
      int provinceId = Sites.intParam(req.b("province_id"), "province_id");
      if (!Auth.canSeeProvince(req.user, provinceId)) throw new HttpError(403, "ไม่มีสิทธิ์ในจังหวัดนี้");
      String code = Js.string(req.b("code")).trim();
      if (!code.matches(SITE_CODE)) throw new HttpError(400, "รหัสไซต์ใช้ A–Z, 0–9, - หรือ _ ยาว 2–40 ตัว");
      String name = Js.slice(Js.string(req.b("name")).trim(), 200);
      if (name.isEmpty()) throw new HttpError(400, "ต้องระบุชื่อไซต์");
      double floors = Js.trunc(Js.num(Js.or(req.b("floors"), 1)));
      double width = Js.num(Js.or(req.b("width_m"), 60)), depth = Js.num(Js.or(req.b("depth_m"), 30));
      if (!(floors >= 1 && floors <= 200)) throw new HttpError(400, "จำนวนชั้นต้องเป็น 1–200");
      if (!(width > 0 && depth > 0 && width <= 5000 && depth <= 5000)) throw new HttpError(400, "ขนาดผังไม่ถูกต้อง");
      String gw = validateGatewayUrl(Js.string(req.b("gateway_url")).trim());
      Row site;
      try {
        site = Db.tx(c -> {
          Row s = c.query("INSERT INTO sites (province_id, code, name, address, gateway_url, gateway_token) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *",
              provinceId, code, name, Js.slice(Js.string(req.b("address")), 500), gw, Js.string(req.b("gateway_token"))).first();
          Sites.saveRegister(c, s.get("id"), Register.empty((int) floors, width, depth), "create", req.user.get("id"), null, 1);
          return s;
        });
      } catch (Db.DbException e) { if ("23505".equals(e.code)) throw new HttpError(409, "รหัสไซต์ " + code + " มีอยู่แล้ว"); throw e; }
      Sites.audit(req, "site_created", site.get("id"), code, o("name", name, "floors", floors));
      site.put("province_name", Db.q("SELECT name FROM provinces WHERE id=$1", provinceId).first().get("name"));
      res.status(201).json(Sites.publicSite(site));
    });

    app.patch("/api/sites/:id", Auth.requireRole("admin"), (req, res) -> {
      Row site = Sites.getSite(req, req.param("id"));
      String name = req.hasBodyKey("name") ? Js.slice(Js.string(req.b("name")).trim(), 200) : site.s("name");
      String address = req.hasBodyKey("address") ? Js.slice(Js.string(req.b("address")), 500) : site.str("address");
      String gw = req.hasBodyKey("gateway_url") ? validateGatewayUrl(Js.string(req.b("gateway_url")).trim()) : site.str("gateway_url");
      String token = req.hasBodyKey("gateway_token") ? Js.string(req.b("gateway_token")) : site.str("gateway_token");
      boolean archived = Boolean.TRUE.equals(req.b("archived"));
      Db.q("UPDATE sites SET name=$1, address=$2, gateway_url=$3, gateway_token=$4, archived=$5 WHERE id=$6",
          name.isEmpty() ? site.s("name") : name, address, gw, token, archived, site.get("id"));
      Gateway.resetSimulation(site.get("id"));
      Sites.audit(req, archived ? "site_archived" : "site_updated", site.get("id"), site.get("code"),
          o("name", name, "gateway_url", gw, "gateway_token_changed", req.hasBodyKey("gateway_token")));
      res.json(o("ok", true));
    });

    // ---------------------------------------------------------------- ไซต์ในคลัง / ลบไซต์ถาวร (Central Admin เท่านั้น)
    Handler centralAdmin = (req, res) -> { if (req.user.get("province_ids") != null) throw new HttpError(403, "ทำได้เฉพาะ Central Admin ที่ดูแลทุกจังหวัด"); };
    app.get("/api/sites-archived", Auth.requireRole("admin"), centralAdmin, (req, res) ->
        res.json(Db.q("SELECT s.id, s.code, s.name, s.created_at, p.name AS province_name FROM sites s JOIN provinces p ON p.id=s.province_id WHERE s.archived ORDER BY p.name, s.code").rows()));
    app.post("/api/sites/:id/restore", Auth.requireRole("admin"), centralAdmin, (req, res) -> {
      int id = Sites.intParam(req.param("id"));
      Db.Result r = Db.q("UPDATE sites SET archived=false WHERE id=$1 AND archived RETURNING code", id);
      if (r.rowCount() == 0) throw new HttpError(404, "ไม่พบไซต์ในคลัง");
      Sites.audit(req, "site_restored", id, r.first().get("code"), null);
      res.json(o("ok", true));
    });
    // ลบถาวร: ทะเบียนทุกเวอร์ชัน ผัง ประวัติดับ บันทึกซ่อม และไฟล์ในถัง ต้องพิมพ์รหัสไซต์ยืนยัน
    app.delete("/api/sites/:id", Auth.requireRole("admin"), centralAdmin, (req, res) -> {
      int id = Sites.intParam(req.param("id"));
      Row site = Db.q("SELECT * FROM sites WHERE id=$1", id).first();
      if (site == null) throw new HttpError(404, "ไม่พบไซต์");
      if (!Js.string(req.b("confirm")).equals(site.s("code"))) throw new HttpError(400, "พิมพ์รหัสไซต์ " + site.s("code") + " ให้ตรงเพื่อยืนยันการลบ");
      List<String> objects = Db.tx(c -> {
        c.query("SELECT 1 FROM sites WHERE id=$1 FOR UPDATE", id);
        List<String> keys = c.query("SELECT object_key FROM floor_plans WHERE site_id=$1 UNION SELECT object_key FROM site_registers WHERE site_id=$1 AND object_key IS NOT NULL", id)
            .rows().stream().map(r -> r.s("object_key")).toList();
        Row counts = c.query("""
            SELECT (SELECT count(*)::int FROM site_registers WHERE site_id=$1) AS versions,
              (SELECT count(*)::int FROM floor_plans WHERE site_id=$1) AS plans, (SELECT count(*)::int FROM incidents WHERE site_id=$1) AS incidents""", id).first();
        c.query("DELETE FROM sites WHERE id=$1", id);
        Map<String, Object> detail = o("site_id", id, "name", site.get("name"), "province_id", site.get("province_id"), "files", keys.size());
        detail.putAll(counts);
        c.query("INSERT INTO audit_log (user_id, username, site_id, action, target, detail, ip) VALUES ($1,$2,NULL,'site_deleted',$3,$4,$5)",
            req.user.get("id"), req.user.get("username"), site.get("code"), detail, req.ip());
        return keys;
      });
      int failed = 0;
      for (String k : objects) { try { Storage.store.del(k); } catch (Exception e) { failed++; System.err.println("ลบไฟล์ " + k + " ไม่สำเร็จ " + e.getMessage()); } }
      Gateway.resetSimulation(id);
      res.json(o("ok", true, "code", site.get("code"), "files_deleted", objects.size() - failed, "files_failed", failed));
    });

    app.get("/api/sites/:id", Auth.requireRole("viewer"), (req, res) -> {
      Row site = Sites.getSite(req, req.param("id"));
      Row reg = Sites.currentRegister(site.get("id"));
      List<Row> plans = Db.q("SELECT DISTINCT ON (floor) floor, id, original_name, size_bytes, uploaded_at FROM floor_plans WHERE site_id=$1 ORDER BY floor, id DESC", site.get("id")).rows();
      res.json(o("site", Sites.publicSite(site), "version", reg.get("version"), "register", reg.get("data"), "updated_at", reg.get("created_at"), "plans", plans));
    });

    // ---------------------------------------------------------------- ทะเบียนอุปกรณ์
    app.put("/api/sites/:id/register", Auth.requireRole("admin"), (req, res) -> {
      Row site = Sites.getSite(req, req.param("id"));
      double base = Js.num(req.b("base_version"));
      Map<String, Object> reg = Register.normalize(req.b("register"));
      Register.Check ch = Register.validate(reg);
      if (!ch.errors().isEmpty()) throw new HttpError(422, "ทะเบียนไม่ผ่านการตรวจ", o("errors", ch.errors(), "warnings", ch.warnings()));
      String source = "detection".equals(req.b("source")) ? "detection" : "edit";
      int v = Db.tx(c -> {
        c.query("SELECT 1 FROM sites WHERE id=$1 FOR UPDATE", site.get("id"));
        Row cur = Sites.currentRegister(site.get("id"), c);
        if (cur.integer("version") != base) throw new HttpError(409, "มีคนบันทึกเวอร์ชัน " + cur.get("version") + " ไปก่อนแล้ว กรุณาโหลดใหม่แล้วแก้อีกครั้ง", o("current_version", cur.get("version")));
        return Sites.saveRegister(c, site.get("id"), reg, source, req.user.get("id"), null, null);
      });
      Sites.audit(req, "register_saved", site.get("id"), "v" + v, o("source", source, "cameras", Js.list(reg.get("cameras")).size()));
      res.json(o("version", v, "warnings", ch.warnings()));
    });

    app.post("/api/sites/:id/register/import", Auth.requireRole("admin"), excelUpload, (req, res) -> {
      Row site = Sites.getSite(req, req.param("id"));
      if (req.file == null || !isXlsx(req.file.buffer())) throw new HttpError(400, "กรุณาเลือกไฟล์ .xlsx");
      ExcelRegister.Parsed parsed;
      try { parsed = ExcelRegister.read(req.file.buffer()); } catch (Exception e) { throw new HttpError(400, "อ่านไฟล์ Excel ไม่ได้"); }
      Map<String, Object> reg = Register.normalize(parsed.raw());
      Register.Check ch = Register.validate(reg);
      List<String> errors = new ArrayList<>(ch.errors());
      if (!parsed.missingSheets().isEmpty()) errors.add(0, "ไม่พบชีต: " + String.join(", ", parsed.missingSheets()));
      if (!errors.isEmpty()) {
        Sites.audit(req, "register_import_rejected", site.get("id"), req.file.originalname(), o("errors", errors.subList(0, Math.min(20, errors.size()))));
        throw new HttpError(422, "นำเข้าไม่ได้", o("errors", errors, "warnings", ch.warnings()));
      }
      int v = Db.tx(c -> {
        c.query("SELECT 1 FROM sites WHERE id=$1 FOR UPDATE", site.get("id"));
        int ver = c.query("SELECT coalesce(max(version),0)+1 AS v FROM site_registers WHERE site_id=$1", site.get("id")).first().integer("v");
        String key = Storage.registerKey(site.get("province_name"), site.get("code"), ver);
        Storage.store.put(key, req.file.buffer(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
        return Sites.saveRegister(c, site.get("id"), reg, "import", req.user.get("id"), key, ver);
      });
      Gateway.resetSimulation(site.get("id"));
      Sites.audit(req, "register_imported", site.get("id"), "v" + v,
          o("file", req.file.originalname(), "cameras", Js.list(reg.get("cameras")).size(), "racks", Js.list(reg.get("racks")).size()));
      res.json(o("version", v, "warnings", ch.warnings(), "counts", o("cameras", Js.list(reg.get("cameras")).size(), "racks", Js.list(reg.get("racks")).size(),
          "switches", Js.list(reg.get("switches")).size())));
    });

    app.get("/api/sites/:id/register/export", Auth.requireRole("viewer"), (req, res) -> {
      Row site = Sites.getSite(req, req.param("id"));
      Integer want = Js.truthy(req.q("version")) ? Sites.intParam(req.q("version"), "version") : null;
      Row r = want != null ? Db.q("SELECT version, data FROM site_registers WHERE site_id=$1 AND version=$2", site.get("id"), want).first() : Sites.currentRegister(site.get("id"));
      if (r == null) throw new HttpError(404, "ไม่พบเวอร์ชันนี้");
      byte[] buf = ExcelRegister.write(r.map("data"), site.s("province_name"), site.s("code"), site.s("name"), r.get("version"));
      String fname = "device-register-" + site.s("code") + "-v" + r.s("version") + ".xlsx";
      Object cams = Js.get(r.get("data"), "cameras");
      Sites.audit(req, "register_exported", site.get("id"), fname, o("version", r.get("version"), "cameras", cams instanceof List<?> l ? l.size() : 0));
      res.set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.set("Content-Disposition", "attachment; filename=\"" + fname + "\"");
      res.send(buf);
    });

    app.get("/api/sites/:id/register/versions", Auth.requireRole("viewer"), (req, res) -> {
      Row site = Sites.getSite(req, req.param("id"));
      res.json(Db.q("""
          SELECT r.version, r.source, r.created_at, u.username, jsonb_array_length(r.data->'cameras') AS cameras,
            r.object_key IS NOT NULL AS has_original
          FROM site_registers r LEFT JOIN users u ON u.id=r.created_by WHERE r.site_id=$1 ORDER BY version DESC LIMIT 200""", site.get("id")).rows());
    });

    app.post("/api/sites/:id/register/restore", Auth.requireRole("admin"), (req, res) -> {
      Row site = Sites.getSite(req, req.param("id"));
      int from = Sites.intParam(req.b("version"), "version");
      int v = Db.tx(c -> {
        c.query("SELECT 1 FROM sites WHERE id=$1 FOR UPDATE", site.get("id"));
        Row old = c.query("SELECT data FROM site_registers WHERE site_id=$1 AND version=$2", site.get("id"), from).first();
        if (old == null) throw new HttpError(404, "ไม่พบเวอร์ชันนี้");
        return Sites.saveRegister(c, site.get("id"), old.get("data"), "restore", req.user.get("id"), null, null);
      });
      Sites.audit(req, "register_restored", site.get("id"), "v" + from + " → v" + v, null);
      res.json(o("version", v));
    });

    // ---------------------------------------------------------------- ผังรายชั้น (ถังเก็บข้อมูล)
    app.post("/api/sites/:id/plans/:floor", Auth.requireRole("admin"), planUpload, (req, res) -> {
      Row site = Sites.getSite(req, req.param("id"));
      double floor = Js.num(req.param("floor"));
      Row reg = Sites.currentRegister(site.get("id"));
      if (Register.floor(reg.get("data"), floor) == null) throw new HttpError(400, "ไซต์นี้ไม่มีชั้น " + req.param("floor"));
      if (req.file == null) throw new HttpError(400, "กรุณาเลือกไฟล์ผัง");
      String type = sniffImage(req.file.buffer(), req.file.originalname());
      if (type == null) throw new HttpError(400, "รองรับเฉพาะ SVG, PNG, JPG หรือ WEBP");
      String key = Storage.planKey(site.get("province_name"), site.get("code"), floor, req.file.originalname());
      Storage.store.put(key, req.file.buffer(), type);
      Row row = Db.q("""
          INSERT INTO floor_plans (site_id, floor, object_key, content_type, size_bytes, original_name, uploaded_by)
          VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, uploaded_at""", site.get("id"), floor, key, type, req.file.size(), Js.slice(req.file.originalname(), 200), req.user.get("id")).first();
      Sites.audit(req, "plan_uploaded", site.get("id"), "F" + Js.numStr(floor), o("file", req.file.originalname(), "size", req.file.size(), "key", key));
      res.status(201).json(o("floor", floor, "id", row.get("id"), "uploaded_at", row.get("uploaded_at")));
    });

    app.get("/api/sites/:id/plans/:floor", Auth.requireRole("viewer"), (req, res) -> {
      Row site = Sites.getSite(req, req.param("id"));
      double floor = Js.num(req.param("floor"));
      Row p = Db.q("SELECT * FROM floor_plans WHERE site_id=$1 AND floor=$2 ORDER BY id DESC LIMIT 1", site.get("id"), Js.isFinite(floor) ? floor : null).first();
      if (p == null) throw new HttpError(404, "ชั้นนี้ยังไม่มีผัง");
      String etag = "\"plan-" + p.s("id") + "\"";
      if (etag.equals(req.get("If-None-Match"))) { res.status(304).end(); return; }
      Storage.Obj obj = Storage.store.get(p.s("object_key"));
      res.set("Content-Type", p.s("content_type"));
      res.set("Cache-Control", "private, max-age=86400");
      res.set("ETag", etag);
      // SVG ที่เปิดตรง ๆ ห้ามรันสคริปต์
      res.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox");
      if (obj.size() != null && obj.size() > 0) res.set("Content-Length", String.valueOf(obj.size()));
      res.stream(obj.stream());
    });

    // ---------------------------------------------------------------- ผนังห้องรายชั้น (ผัง 3 มิติ) [[x1, y1, x2, y2], ...] หน่วยเมตร
    app.get("/api/sites/:id/walls", Auth.requireRole("viewer"), (req, res) -> {
      Row site = Sites.getSite(req, req.param("id"));
      Map<String, Object> out = new LinkedHashMap<>();
      for (Row r : Db.q("SELECT floor, segments FROM floor_walls WHERE site_id=$1", site.get("id")).rows()) out.put(r.s("floor"), r.get("segments"));
      res.json(out);
    });
    app.put("/api/sites/:id/walls/:floor", Auth.requireRole("admin"), (req, res) -> {
      Row site = Sites.getSite(req, req.param("id"));
      double floor = Js.num(req.param("floor"));
      Map<String, Object> f = Register.floor(Sites.currentRegister(site.get("id")).get("data"), floor);
      if (f == null) throw new HttpError(400, "ไซต์นี้ไม่มีชั้น " + req.param("floor"));
      List<Object> segs = Js.list(req.b("segments"));
      if (segs == null || segs.size() > 20000) throw new HttpError(400, "segments ต้องเป็นรายการไม่เกิน 20,000 เส้น");
      double lim = Math.max(Math.max(Js.num(Js.or(f.get("width_m"), 0)), Js.num(Js.or(f.get("depth_m"), 0))), 1) * 1.5;
      List<Object> clean = new ArrayList<>();
      for (Object g : segs) {
        List<Object> gl = Js.list(g);
        if (gl == null || gl.size() != 4 || !gl.stream().allMatch(v -> Js.isFinite(v) && Js.num(v) >= -5 && Js.num(v) <= lim))
          throw new HttpError(400, "แต่ละเส้นต้องเป็น [x1, y1, x2, y2] หน่วยเมตรในขอบเขตผัง");
        clean.add(gl.stream().map(v -> Js.round(Js.num(v) * 100) / 100).toList());
      }
      if (clean.isEmpty()) Db.q("DELETE FROM floor_walls WHERE site_id=$1 AND floor=$2", site.get("id"), floor);
      else Db.q("""
          INSERT INTO floor_walls (site_id, floor, segments, updated_by) VALUES ($1,$2,$3,$4)
          ON CONFLICT (site_id, floor) DO UPDATE SET segments=EXCLUDED.segments, updated_at=now(), updated_by=EXCLUDED.updated_by""",
          site.get("id"), floor, Json.stringify(clean), req.user.get("id"));
      Sites.audit(req, "walls_updated", site.get("id"), "F" + Js.numStr(floor), o("segments", clean.size()));
      res.json(o("floor", floor, "segments", clean.size()));
    });

    // ช่องโซนรายชั้น {"1A2": [x0, y0, x1, y1], ...} หน่วยเมตร
    app.get("/api/sites/:id/zones", Auth.requireRole("viewer"), (req, res) -> {
      Row site = Sites.getSite(req, req.param("id"));
      Map<String, Object> out = new LinkedHashMap<>();
      for (Row r : Db.q("SELECT floor, rects FROM floor_zones WHERE site_id=$1", site.get("id")).rows()) out.put(r.s("floor"), r.get("rects"));
      res.json(out);
    });
    app.put("/api/sites/:id/zones/:floor", Auth.requireRole("admin"), (req, res) -> {
      Row site = Sites.getSite(req, req.param("id"));
      double floor = Js.num(req.param("floor"));
      Map<String, Object> f = Register.floor(Sites.currentRegister(site.get("id")).get("data"), floor);
      if (f == null) throw new HttpError(400, "ไซต์นี้ไม่มีชั้น " + req.param("floor"));
      Map<String, Object> z = Js.map(req.b("zones"));
      if (z == null || z.size() > 500) throw new HttpError(400, "zones ต้องเป็น {รหัสโซน: [x0, y0, x1, y1]} ไม่เกิน 500 โซน");
      double lim = Math.max(Math.max(Js.num(Js.or(f.get("width_m"), 0)), Js.num(Js.or(f.get("depth_m"), 0))), 1) * 1.5;
      Map<String, Object> clean = new LinkedHashMap<>();
      for (var e : z.entrySet()) {
        String code = e.getKey();
        if (!code.matches("^[0-9A-Za-z-]{1,20}$")) throw new HttpError(400, "รหัสโซน " + Js.slice(code, 30) + " ไม่ถูกต้อง");
        List<Object> r = Js.list(e.getValue());
        if (r == null || r.size() != 4 || !r.stream().allMatch(v -> Js.isFinite(v) && Js.num(v) >= -5 && Js.num(v) <= lim)
            || Js.num(r.get(2)) <= Js.num(r.get(0)) || Js.num(r.get(3)) <= Js.num(r.get(1)))
          throw new HttpError(400, "ช่องโซน " + code + " ต้องเป็น [x0, y0, x1, y1] หน่วยเมตร (x1 > x0, y1 > y0)");
        clean.put(code.toUpperCase(), r.stream().map(v -> Js.round(Js.num(v) * 100) / 100).toList());
      }
      if (clean.isEmpty()) Db.q("DELETE FROM floor_zones WHERE site_id=$1 AND floor=$2", site.get("id"), floor);
      else Db.q("""
          INSERT INTO floor_zones (site_id, floor, rects, updated_by) VALUES ($1,$2,$3,$4)
          ON CONFLICT (site_id, floor) DO UPDATE SET rects=EXCLUDED.rects, updated_at=now(), updated_by=EXCLUDED.updated_by""",
          site.get("id"), floor, Json.stringify(clean), req.user.get("id"));
      Sites.audit(req, "zones_updated", site.get("id"), "F" + Js.numStr(floor), o("zones", clean.size()));
      res.json(o("floor", floor, "zones", clean.size()));
    });

    // ---------------------------------------------------------------- ข้อมูลสด
    app.post("/api/sites/:id/ping", Auth.requireRole("operator"), (req, res) -> {
      Row site = Sites.getSite(req, req.param("id"));
      Row reg = Sites.currentRegister(site.get("id"));
      List<Row> assetDevices;
      try { assetDevices = Ops.siteAssetDevices(site.get("id")); } catch (Exception e) { e.printStackTrace(); assetDevices = List.of(); }
      if (Agent.isAgent(site)) {
        Map<String, Object> rep0 = Agent.pingViaAgent(site, 25000);
        List<String> off = new ArrayList<>();
        Map<String, Object> cams = Js.map(rep0.get("cameras"));
        if (cams != null) for (var e : cams.entrySet()) if ("off".equals(e.getValue())) off.add(e.getKey());
        Sites.audit(req, "ping", site.get("id"), "", o("mode", "agent", "off", off.size(), "offline", off.subList(0, Math.min(100, off.size()))));
        Map<String, Object> out = new LinkedHashMap<>(rep0);
        out.put("incidents", null);
        out.put("at", rep0.get("reported_at"));
        res.json(out);
        return;
      }
      Map<String, Object> result;
      try { result = Gateway.ping(site, Sites.data(reg), new ArrayList<>(new LinkedHashSet<>(assetDevices.stream().map(a -> a.s("ip")).toList()))); }
      catch (HttpError e) { throw e; }
      catch (Exception e) { throw new HttpError(502, "RE-PING ไม่สำเร็จ: " + e.getMessage()); }
      List<String> off = new ArrayList<>();
      int on = 0;
      for (var e : Js.map(result.get("cameras")).entrySet()) { if ("off".equals(e.getValue())) off.add(e.getKey()); if ("on".equals(e.getValue())) on++; }
      Sites.audit(req, "ping", site.get("id"), "", o("mode", result.get("mode"), "on", on, "off", off.size(), "offline", off.subList(0, Math.min(100, off.size()))));
      Map<String, Object> pr = Agent.processPingResult(site, Sites.data(reg), assetDevices, result, req.user.get("id"));
      Map<String, Object> out = new LinkedHashMap<>(result);
      out.put("assets_updated", pr.get("assetsUpdated"));
      out.put("incidents", pr.get("incidents"));
      out.put("at", java.time.Instant.now());
      res.json(out);
    });

    app.post("/api/sites/:id/cameras/:name/:action", Auth.requireRole("operator"), (req, res) -> {
      Row site = Sites.getSite(req, req.param("id"));
      String action = req.param("action");
      if (!List.of("sync-time", "reboot", "ptz", "preset").contains(action)) throw new HttpError(404, "ไม่พบคำสั่ง");
      Row reg = Sites.currentRegister(site.get("id"));
      Map<String, Object> cam = null;
      for (Object c : Js.list(Js.get(reg.get("data"), "cameras"))) if (req.param("name").equals(Js.get(c, "camera_name"))) { cam = Js.map(c); break; }
      if (cam == null) throw new HttpError(404, "ไม่พบกล้องในทะเบียน");
      if (!Js.truthy(cam.get("ip"))) throw new HttpError(400, "กล้องนี้ยังไม่มี IP");
      try {
        Map<String, Object> out = Agent.isAgent(site)
            ? Agent.commandViaAgent(site, cam.get("ip"), action, o("pan", req.b("pan"), "tilt", req.b("tilt"), "zoom", req.b("zoom"), "preset", req.b("preset")), req.user.get("id"), 25000)
            : Gateway.cameraCommand(site, cam, action, req.bodyMap());
        if (!action.equals("ptz")) Sites.audit(req, "camera_" + action, site.get("id"), cam.get("camera_name"), o("ip", cam.get("ip"), "simulated", Js.truthy(out.get("simulated"))));
        res.json(o("ok", true, "simulated", Js.truthy(out.get("simulated"))));
      } catch (HttpError e) {
        throw e;
      } catch (Exception e) {
        Sites.audit(req, "camera_" + action + "_failed", site.get("id"), cam.get("camera_name"), o("error", e.getMessage()));
        throw new HttpError(502, e.getMessage());
      }
    });

    app.get("/api/sites/:id/audit", (req, res) -> { if (!Auth.hasPerm(req.user, "audit.read")) Auth.requireRole("operator").handle(req, res); }, (req, res) -> {
      Row site = Sites.getSite(req, req.param("id"));
      res.json(Db.q("SELECT at, username, action, target, detail FROM audit_log WHERE site_id=$1 ORDER BY id DESC LIMIT 200", site.get("id")).rows());
    });

    // ---------------------------------------------------------------- ผู้ใช้ (admin ที่ดูแลทุกจังหวัดเท่านั้น)
    Handler superAdmin = (req, res) -> { if (req.user.get("province_ids") != null) throw new HttpError(403, "จัดการผู้ใช้ได้เฉพาะผู้ดูแลที่เห็นทุกจังหวัด"); };
    app.get("/api/users", Auth.requireRole("admin"), superAdmin, (req, res) ->
        res.json(Db.q("""
            SELECT id, username, display_name, role, province_ids, disabled, created_at, last_login_at,
              mfa_enabled_at IS NOT NULL AS mfa_enabled, coalesce(array_length(mfa_recovery, 1), 0) AS mfa_recovery_left FROM users ORDER BY username""").rows()
            .stream().map(u -> u.with("mfa_required", Config.mfaRoles.contains(u.s("role")))).toList()));
    app.post("/api/users", Auth.requireRole("admin"), superAdmin, (req, res) -> {
      String username = Js.string(req.b("username")).trim();
      if (!username.matches("^[A-Za-z0-9._-]{3,40}$")) throw new HttpError(400, "ชื่อผู้ใช้ใช้ A–Z, 0–9, . _ - ยาว 3–40 ตัว");
      if (!Auth.ROLES.contains(Js.string(req.b("role")))) throw new HttpError(400, "role ไม่ถูกต้อง");
      String bad = Auth.checkPasswordPolicy(req.b("password"));
      if (bad != null) throw new HttpError(400, bad);
      List<Object> pl = Js.list(req.b("province_ids"));
      List<Integer> prov = pl != null && !pl.isEmpty() ? pl.stream().map(x -> Sites.intParam(x, "province_ids")).toList() : null;
      Row u;
      try {
        u = Db.q("INSERT INTO users (username, display_name, password_hash, role, province_ids) VALUES ($1,$2,$3,$4,$5) RETURNING id, username, role, province_ids",
            username, Js.slice(Js.string(Js.or(req.b("display_name"), username)), 100), Auth.hashPassword((String) req.b("password")), req.b("role"), prov).first();
      } catch (Db.DbException e) { if ("23505".equals(e.code)) throw new HttpError(409, "ชื่อผู้ใช้นี้มีแล้ว"); throw e; }
      Sites.audit(req, "user_created", null, username, o("role", req.b("role"), "province_ids", prov));
      res.status(201).json(u);
    });
    app.patch("/api/users/:id", Auth.requireRole("admin"), superAdmin, (req, res) -> {
      int id = Sites.intParam(req.param("id"));
      List<String> sets = new ArrayList<>();
      List<Object> vals = new ArrayList<>();
      if (req.hasBodyKey("role")) { if (!Auth.ROLES.contains(Js.string(req.b("role")))) throw new HttpError(400, "role ไม่ถูกต้อง"); vals.add(req.b("role")); sets.add("role=$" + vals.size()); }
      if (req.hasBodyKey("disabled")) {
        if (Js.same(id, req.user.get("id")) && Js.truthy(req.b("disabled"))) throw new HttpError(400, "ปิดบัญชีตัวเองไม่ได้");
        vals.add(Js.truthy(req.b("disabled"))); sets.add("disabled=$" + vals.size());
      }
      if (req.hasBodyKey("province_ids")) {
        List<Object> pl = Js.list(req.b("province_ids"));
        vals.add(pl != null && !pl.isEmpty() ? pl.stream().map(x -> Sites.intParam(x, "province_ids")).toList() : null);
        sets.add("province_ids=$" + vals.size());
      }
      if (req.hasBodyKey("password")) {
        String bad = Auth.checkPasswordPolicy(req.b("password")); if (bad != null) throw new HttpError(400, bad);
        vals.add(Auth.hashPassword((String) req.b("password"))); sets.add("password_hash=$" + vals.size());
      }
      if (Boolean.TRUE.equals(req.b("mfa_reset"))) {
        if (Js.same(id, req.user.get("id"))) throw new HttpError(400, "รีเซ็ต MFA ของตัวเองไม่ได้ ให้ Central Admin อีกคนทำ");
        sets.addAll(List.of("mfa_secret=NULL", "mfa_enabled_at=NULL", "mfa_last_step=NULL", "mfa_recovery=NULL"));
      }
      if (sets.isEmpty()) throw new HttpError(400, "ไม่มีอะไรให้แก้");
      vals.add(id);
      Db.Result r = Db.q("UPDATE users SET " + String.join(",", sets) + " WHERE id=$" + vals.size() + " RETURNING username", vals.toArray());
      if (r.rowCount() == 0) throw new HttpError(404, "ไม่พบผู้ใช้");
      if (Js.truthy(req.b("disabled")) || req.hasBodyKey("password") || Boolean.TRUE.equals(req.b("mfa_reset"))) Db.q("DELETE FROM sessions WHERE user_id=$1", id);
      Map<String, Object> detail = new LinkedHashMap<>(req.bodyMap());
      if (detail.containsKey("password")) { if (Js.truthy(detail.get("password"))) detail.put("password", "***"); else detail.remove("password"); }
      Sites.audit(req, "user_updated", null, r.first().get("username"), detail);
      res.json(o("ok", true));
    });

    // ---------------------------------------------------------------- Gateway แบบเชื่อมออก / SLA แจ้งเตือน รายงาน
    app.use("/api", Agent.router());
    app.use("/api", Ops.router());
  }
}
