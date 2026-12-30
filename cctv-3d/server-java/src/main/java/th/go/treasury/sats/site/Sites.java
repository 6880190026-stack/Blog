package th.go.treasury.sats.site;

import java.util.LinkedHashMap;
import java.util.Map;
import th.go.treasury.sats.auth.Auth;
import th.go.treasury.sats.core.Db;
import th.go.treasury.sats.core.Js;
import th.go.treasury.sats.core.Json;
import th.go.treasury.sats.core.Row;
import th.go.treasury.sats.web.HttpError;
import th.go.treasury.sats.web.Req;

/** ตัวช่วยร่วมของ API ผังอาคาร (ฟังก์ชันระดับไฟล์ใน src/app.js): ไซต์ ทะเบียน และ Audit แบบเดิม */
public final class Sites {
  private Sites() {}

  /** intParam(v, name): ต้องเป็นจำนวนเต็มบวก ไม่ใช่ = 400 */
  public static int intParam(Object v, String name) {
    double n = Js.num(v);
    if (!Js.isFinite(n) || n != Math.rint(n) || n <= 0) throw new HttpError(400, name + " ไม่ถูกต้อง");
    return (int) n;
  }
  public static int intParam(Object v) { return intParam(v, "id"); }

  /** audit(req, action, {siteId, target, detail}) ของ API เดิม (ตาราง audit_log มี hash chain จาก trigger) */
  public static void audit(Req req, String action, Object siteId, Object target, Object detail) {
    Db.q("INSERT INTO audit_log (user_id, username, site_id, action, target, detail, ip) VALUES ($1,$2,$3,$4,$5,$6,$7)",
        req.user == null ? null : req.user.get("id"), req.user == null ? "" : req.user.s("username"), siteId, action,
        Js.slice(Js.string(target), 200), detail == null ? new LinkedHashMap<>() : detail, req.ip() == null ? "" : req.ip());
  }
  public static void audit(Req req, String action) { audit(req, action, null, "", null); }

  /** โหลดไซต์ที่ผู้ใช้มีสิทธิ์เห็น ไม่มีสิทธิ์ = 404 (ไม่บอกว่ามีอยู่) */
  public static Row getSite(Req req, Object idParam) {
    int id = intParam(idParam);
    Row site = Db.q("SELECT s.*, p.name AS province_name FROM sites s JOIN provinces p ON p.id=s.province_id WHERE s.id=$1 AND NOT s.archived", id).first();
    if (site == null || !Auth.canSeeProvince(req.user, site.get("province_id"))) throw new HttpError(404, "ไม่พบไซต์");
    return site;
  }
  public static Row currentRegister(Object siteId) { return currentRegister(siteId, Db.POOL); }
  public static Row currentRegister(Object siteId, Db.Q c) {
    return c.query("SELECT version, data, created_at FROM site_registers WHERE site_id=$1 ORDER BY version DESC LIMIT 1", siteId).first();
  }
  public static int saveRegister(Db.Q c, Object siteId, Object data, String source, Object userId, String objectKey, Integer version) {
    int v = version != null ? version : c.query("SELECT coalesce(max(version),0)+1 AS v FROM site_registers WHERE site_id=$1", siteId).first().integer("v");
    c.query("INSERT INTO site_registers (site_id, version, data, source, object_key, created_by) VALUES ($1,$2,$3,$4,$5,$6)", siteId, v, data, source, objectKey, userId);
    return v;
  }
  /** ข้อมูลไซต์ที่ส่งให้หน้าเว็บ (ไม่มี token ของ Gateway) */
  public static Map<String, Object> publicSite(Row s) {
    return Json.o("id", s.get("id"), "code", s.get("code"), "name", s.get("name"), "address", s.get("address"), "province_id", s.get("province_id"),
        "province_name", s.get("province_name"),
        "gateway_configured", Js.truthy(s.get("gateway_url")) || Js.truthy(s.get("agent_token_hash")), "gateway_url", s.get("gateway_url"),
        "has_gateway_token", Js.truthy(s.get("gateway_token")), "created_at", s.get("created_at"),
        "agent_configured", Js.truthy(s.get("agent_token_hash")), "agent_seen_at", s.get("agent_seen_at"), "agent_info", s.get("agent_info"),
        "last_report_at", s.get("last_report_at"));
  }
  @SuppressWarnings("unchecked") public static Map<String, Object> data(Row reg) { return reg == null ? null : (Map<String, Object>) reg.get("data"); }
}
