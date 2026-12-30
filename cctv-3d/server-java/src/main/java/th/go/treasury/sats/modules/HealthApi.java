package th.go.treasury.sats.modules;

import static th.go.treasury.sats.core.Json.o;
import static th.go.treasury.sats.modules.V1Util.ok;

import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Function;
import java.util.regex.Pattern;
import org.apache.poi.ss.util.CellRangeAddress;
import org.apache.poi.xssf.usermodel.XSSFCellStyle;
import org.apache.poi.xssf.usermodel.XSSFFont;
import org.apache.poi.xssf.usermodel.XSSFRow;
import org.apache.poi.xssf.usermodel.XSSFSheet;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import th.go.treasury.sats.core.AuditArchive;
import th.go.treasury.sats.core.Db;
import th.go.treasury.sats.core.Js;
import th.go.treasury.sats.core.Row;
import th.go.treasury.sats.core.Th;
import th.go.treasury.sats.web.ApiError;
import th.go.treasury.sats.web.Req;
import th.go.treasury.sats.web.Router;

/**
 * ตรวจปัญหาล่วงหน้า (เฉพาะ Central Admin) — แปลงจาก src/health.js
 * สแกนข้อมูลทั้งระบบหา IP ซ้ำ/ผิดปกติ อุปกรณ์ที่มีแนวโน้มเสีย ข้อมูลไม่ครบ และการควบคุม Audit Log
 *   GET /api/v1/health/issues · /summary · /export · /ip-check?ip=
 */
public final class HealthApi {
  private HealthApi() {}
  static final Pattern IPV4 = Pattern.compile("^(25[0-5]|2[0-4]\\d|1?\\d?\\d)(\\.(25[0-5]|2[0-4]\\d|1?\\d?\\d)){3}$");
  static final int MAX_ITEMS = 200;

  // สถานที่ → อาคาร (site) ตามลำดับชั้น; อุปกรณ์ที่ยังใช้งาน พร้อม IP หลัก
  static final String EQ = """
      WITH RECURSIVE ls AS (
          SELECT location_id, site_id FROM locations WHERE site_id IS NOT NULL
          UNION ALL SELECT l.location_id, ls.site_id FROM locations l JOIN ls ON l.parent_location_id = ls.location_id WHERE l.site_id IS NULL),
        eq AS (
          SELECT e.equipment_id, e.asset_tag, e.description, e.pos_floor, e.warranty_end_date, e.lifecycle_status, t.type_code,
            ls.site_id, st.code AS site_code, coalesce(l.province_id, st.province_id) AS province_id, ipx.ip
          FROM equipment e JOIN equipment_types t USING (equipment_type_id)
          LEFT JOIN (SELECT DISTINCT ON (equipment_id) equipment_id, identifier_value AS ip FROM equipment_identifiers WHERE identifier_type = 'IP'
            ORDER BY equipment_id, is_primary DESC) ipx ON ipx.equipment_id = e.equipment_id
          LEFT JOIN locations l ON l.location_id = e.location_id LEFT JOIN ls ON ls.location_id = e.location_id
          LEFT JOIN sites st ON st.id = ls.site_id
          WHERE e.lifecycle_status NOT IN ('DISPOSED', 'RETIRED'))""";

  /** รายการหนึ่งของผลตรวจ: ใส่เฉพาะค่าที่มี (แบบ undefined ของ JS ไม่ถูกส่ง) */
  static Map<String, Object> item(Object... kv) {
    Map<String, Object> m = new java.util.LinkedHashMap<>();
    for (int i = 0; i < kv.length; i += 2) m.put((String) kv[i], kv[i + 1]);
    return m;
  }
  static final class Checks {
    final List<Map<String, Object>> list = new ArrayList<>();
    final int limit;
    Checks(int limit) { this.limit = limit; }
    void add(String code, String title, String severity, String hint, List<? extends Map<String, Object>> rows, Function<Map<String, Object>, Map<String, Object>> map) {
      List<Object> items = new ArrayList<>();
      for (int i = 0; i < Math.min(limit, rows.size()); i++) items.add(map.apply(rows.get(i)));
      list.add(o("code", code, "title", title, "severity", severity, "hint", hint, "count", rows.size(), "items", items));
    }
  }
  static Object dayOf(Object d) { return V1Util.day(d); }
  static String s(Map<String, Object> r, String k) { return Js.string(r.get(k)); }

  /** ตรวจทุกหมวด (ผู้ใช้ส่วนกลางเท่านั้น เห็นทุกจังหวัด กรองจังหวัดได้ด้วย provinceId) */
  public static Map<String, Object> runChecks(Integer provinceId, int itemsLimit) {
    Object[] P = provinceId != null ? new Object[] {provinceId} : new Object[0];
    Function<String, String> pf = col -> provinceId != null ? "AND " + col + " = $1" : "";
    Checks ck = new Checks(itemsLimit);

    // 1) IP ซ้ำที่พบตอนนำเข้าผัง
    ck.add("ip_dup_plan", "IP ซ้ำในผัง (สองเครื่องใช้ IP เดียวกัน)", "critical",
        "ผังระบุ IP เดียวกันให้สองเครื่อง ระบบบันทึก IP ไว้ที่เครื่องแรกเท่านั้น ตรวจหน้างานว่าเครื่องไหนใช้ IP นี้จริง แล้วแก้ IP ของอีกเครื่อง",
        Db.q(EQ + " SELECT asset_tag, equipment_id, site_code, substring(description from 'IP ในผัง ([0-9.]+) ซ้ำกับ') AS ip, "
            + "substring(description from 'ซ้ำกับ ([^ (]+)') AS other FROM eq WHERE description ~ 'IP ในผัง [0-9.]+ ซ้ำกับ' " + pf.apply("province_id") + " ORDER BY site_code, asset_tag", P).rows(),
        r -> item("equipmentId", r.get("equipment_id"), "assetTag", r.get("asset_tag"), "siteCode", r.get("site_code"), "ip", r.get("ip"), "detail", "ซ้ำกับ " + s(r, "other")));

    // 2) IP ในทะเบียนซอฟต์แวร์เป็นของเครื่องอื่น
    ck.add("ip_sw_other_device", "IP ในทะเบียนซอฟต์แวร์เป็นของเครื่องอื่น", "critical",
        "License ระบุ IP ที่ทะเบียนครุภัณฑ์บันทึกไว้กับอีกเครื่อง อาจผูก License ผิดเครื่อง หรือมีสองเครื่องใช้ IP เดียวกันในเครือข่าย",
        Db.q(EQ + " " + """
             SELECT s.license_id, s.sticker_no, s.ip_address AS ip, s.org_unit_name, own.asset_tag AS own_tag, own.equipment_id AS own_id,
                other.asset_tag AS other_tag, other.equipment_id AS other_id, other.site_code
              FROM software_licenses s JOIN eq other ON other.ip = s.ip_address LEFT JOIN eq own ON own.equipment_id = s.equipment_id
              WHERE s.ip_address <> '' AND s.status <> 'REMOVED' AND (s.equipment_id IS NULL OR s.equipment_id <> other.equipment_id)""" + " "
            + pf.apply("coalesce(s.province_id, other.province_id)") + " ORDER BY other.site_code, s.sticker_no", P).rows(),
        r -> item("equipmentId", r.get("other_id"), "assetTag", r.get("other_tag"), "siteCode", r.get("site_code"), "ip", r.get("ip"),
            "detail", "License Sticker " + (Js.truthy(r.get("sticker_no")) ? s(r, "sticker_no") : "–") + (Js.truthy(r.get("own_tag")) ? " ผูกกับ " + s(r, "own_tag") : " (ยังไม่ผูกเครื่อง)")
                + " · " + s(r, "org_unit_name")));

    // 3) IP เดียวกันอยู่ใน License หลายเครื่อง
    ck.add("ip_sw_dup", "IP เดียวกันอยู่ในหลาย License (คนละเครื่อง)", "critical",
        "ไฟล์ติดตั้งซอฟต์แวร์ระบุ IP เดียวกันให้หลายเครื่อง ในเครือข่ายเดียวกันจะใช้งานพร้อมกันไม่ได้",
        Db.q("""
            SELECT s.ip_address AS ip, count(DISTINCT s.sticker_no)::int AS n, string_agg(DISTINCT s.sticker_no, ', ') AS stickers,
                min(s.org_unit_name) AS org FROM software_licenses s
              WHERE s.ip_address <> '' AND s.sticker_no <> '' AND s.status <> 'REMOVED'""" + " " + pf.apply("s.province_id")
            + " GROUP BY s.ip_address HAVING count(DISTINCT s.sticker_no) > 1 ORDER BY 2 DESC, 1", P).rows(),
        r -> item("ip", r.get("ip"), "detail", s(r, "n") + " เครื่อง: Sticker " + s(r, "stickers") + " · " + s(r, "org")));

    // 4) IP นอกวง (subnet /24) ของอาคาร
    ck.add("ip_subnet", "IP นอกวงเครือข่ายของอาคาร", "warning", "IP ไม่อยู่ในวงเดียวกับเครื่องส่วนใหญ่ของอาคาร อาจพิมพ์ผิดหรือย้ายเครื่องมาจากที่อื่น",
        Db.q(EQ + " " + """
            , net AS (SELECT site_id, regexp_replace(ip, '\\.[0-9]+$', '') AS pre, count(*) AS n FROM eq WHERE ip IS NOT NULL AND site_id IS NOT NULL GROUP BY 1, 2),
                tot AS (SELECT site_id, sum(n) AS total, max(n) AS top FROM net GROUP BY 1),
                main AS (SELECT DISTINCT ON (net.site_id) net.site_id, net.pre FROM net JOIN tot USING (site_id) WHERE tot.total >= 10 AND tot.top >= 0.6 * tot.total ORDER BY net.site_id, net.n DESC)
              SELECT eq.equipment_id, eq.asset_tag, eq.site_code, eq.ip, main.pre FROM eq JOIN main USING (site_id)
              WHERE eq.ip IS NOT NULL AND regexp_replace(eq.ip, '\\.[0-9]+$', '') <> main.pre
                AND regexp_replace(eq.ip, '\\.[0-9]+$', '') NOT IN (SELECT pre FROM net WHERE net.site_id = eq.site_id AND n >= 5)""" + " "
            + pf.apply("eq.province_id") + " ORDER BY eq.site_code, eq.asset_tag", P).rows(),
        r -> item("equipmentId", r.get("equipment_id"), "assetTag", r.get("asset_tag"), "siteCode", r.get("site_code"), "ip", r.get("ip"), "detail", "อาคารนี้ส่วนใหญ่ใช้ " + s(r, "pre") + ".x"));

    // 5) IP ในผังผิดรูปแบบ
    ck.add("ip_invalid", "IP ในผังผิดรูปแบบ (ยังไม่มี IP ในระบบ)", "warning", "แก้ IP ที่ถูกต้องในหน้าครุภัณฑ์ › ตัวระบุ",
        Db.q(EQ + " SELECT equipment_id, asset_tag, site_code, substring(description from 'IP ในผัง \"([^\"]+)\"') AS raw FROM eq "
            + "WHERE description ~ 'IP ในผัง \"[^\"]+\" ไม่ถูกต้อง' " + pf.apply("province_id") + " ORDER BY site_code, asset_tag", P).rows(),
        r -> item("equipmentId", r.get("equipment_id"), "assetTag", r.get("asset_tag"), "siteCode", r.get("site_code"), "detail", "ในผังเขียน \"" + s(r, "raw") + "\""));

    // 6) IP ในไฟล์ซอฟต์แวร์ไม่ตรงกับ IP ของเครื่องที่ผูก
    ck.add("ip_mismatch", "IP ในทะเบียนซอฟต์แวร์ไม่ตรงกับเครื่อง", "info", "เครื่องอาจเปลี่ยน IP แล้ว ตรวจว่า IP ไหนถูกต้องและปรับให้ตรงกัน",
        Db.q(EQ + " " + """
             SELECT s.sticker_no, s.ip_address AS sip, eq.ip, eq.asset_tag, eq.equipment_id, eq.site_code FROM software_licenses s JOIN eq ON eq.equipment_id = s.equipment_id
              WHERE s.ip_address <> '' AND eq.ip IS NOT NULL AND s.ip_address <> eq.ip AND s.status <> 'REMOVED'
                AND NOT EXISTS (SELECT 1 FROM eq o WHERE o.ip = s.ip_address AND o.equipment_id <> eq.equipment_id)""" + " "
            + pf.apply("eq.province_id") + " ORDER BY eq.site_code, eq.asset_tag", P).rows(),
        r -> item("equipmentId", r.get("equipment_id"), "assetTag", r.get("asset_tag"), "siteCode", r.get("site_code"), "ip", r.get("ip"), "detail", "ไฟล์ซอฟต์แวร์ระบุ " + s(r, "sip")));

    // 7) ดับนานเกิน 24 ชั่วโมง / ดับบ่อย
    ck.add("down_24h", "อุปกรณ์ดับนานเกิน 24 ชั่วโมง", "critical", "ส่งช่างตรวจ หรือบันทึกสาเหตุในรายงานอุปกรณ์ดับ",
        Db.q("""
            SELECT x.device_id, x.ip, x.started_at, s.code AS site_code, s.id AS site_id FROM incidents x JOIN sites s ON s.id = x.site_id
              WHERE x.resolved_at IS NULL AND x.started_at < now() - interval '24 hours'""" + " " + pf.apply("s.province_id") + " ORDER BY x.started_at", P).rows(),
        r -> item("siteId", r.get("site_id"), "siteCode", r.get("site_code"), "assetTag", r.get("device_id"), "ip", r.get("ip"), "since", r.get("started_at")));
    ck.add("flapping", "อุปกรณ์ดับบ่อย (มีแนวโน้มเสีย)", "warning", "ดับตั้งแต่ 3 ครั้งใน 30 วัน ตรวจสาย ไฟ UPS หรือวางแผนเปลี่ยนเครื่องก่อนเสีย",
        Db.q("""
            SELECT x.device_id, max(x.ip) AS ip, count(*)::int AS n, max(x.started_at) AS last, s.code AS site_code, s.id AS site_id
              FROM incidents x JOIN sites s ON s.id = x.site_id WHERE x.started_at > now() - interval '30 days'""" + " " + pf.apply("s.province_id")
            + " GROUP BY x.device_id, s.code, s.id HAVING count(*) >= 3 ORDER BY 3 DESC", P).rows(),
        r -> item("siteId", r.get("site_id"), "siteCode", r.get("site_code"), "assetTag", r.get("device_id"), "ip", r.get("ip"), "detail", "ดับ " + s(r, "n") + " ครั้งใน 30 วัน", "since", r.get("last")));

    // 8) License หมดอายุ / ใกล้หมด, ประกันใกล้หมด
    ck.add("license_expiry", "License หมดอายุแล้ว / หมดใน 30 วัน", "warning", "ต่ออายุ License หรือแก้วันที่สิ้นสุดถ้าข้อมูลผิด",
        Db.q("""
            SELECT s.sticker_no, s.expires_on, s.org_unit_name, s.product_name, e.asset_tag, e.equipment_id, st.code AS site_code
              FROM software_licenses s LEFT JOIN equipment e ON e.equipment_id = s.equipment_id LEFT JOIN sites st ON st.id = s.site_id
              WHERE s.status <> 'REMOVED' AND s.expires_on <= current_date + 30""" + " " + pf.apply("s.province_id") + " ORDER BY s.expires_on", P).rows(),
        r -> item("equipmentId", r.get("equipment_id"), "assetTag", Js.or(r.get("asset_tag"), r.get("sticker_no")), "siteCode", r.get("site_code"),
            "detail", s(r, "product_name") + " · " + s(r, "org_unit_name"), "date", dayOf(r.get("expires_on"))));
    ck.add("warranty_90", "ประกันจะหมดใน 90 วัน", "info", "วางแผนต่อประกันหรือจัดซื้อทดแทน",
        Db.q(EQ + " SELECT equipment_id, asset_tag, site_code, warranty_end_date FROM eq "
            + "WHERE lifecycle_status = 'DEPLOYED' AND warranty_end_date BETWEEN current_date AND current_date + 90 " + pf.apply("province_id") + " ORDER BY warranty_end_date", P).rows(),
        r -> item("equipmentId", r.get("equipment_id"), "assetTag", r.get("asset_tag"), "siteCode", r.get("site_code"), "date", dayOf(r.get("warranty_end_date"))));

    // 9) ข้อมูลไม่ครบ
    ck.add("sw_unlinked", "License ที่ไม่พบเครื่องในทะเบียน", "info", "ตรวจเลข Sticker ที่ตัวเครื่อง แล้วผูกเครื่องในหน้าซอฟต์แวร์",
        Db.q("""
            SELECT s.sticker_no, s.org_unit_name, s.match_note, st.code AS site_code FROM software_licenses s LEFT JOIN sites st ON st.id = s.site_id
              WHERE s.equipment_id IS NULL AND s.sticker_no <> '' AND s.status <> 'REMOVED'""" + " " + pf.apply("s.province_id") + " ORDER BY st.code, s.sticker_no", P).rows(),
        r -> item("assetTag", r.get("sticker_no"), "siteCode", r.get("site_code"), "detail", s(r, "org_unit_name") + (Js.truthy(r.get("match_note")) ? " · " + s(r, "match_note") : "")));
    ck.add("no_position", "ครุภัณฑ์ที่ยังไม่มีตำแหน่งบนผัง", "info", "วางตำแหน่งด้วยคำขอย้ายตำแหน่งจากผัง 3 มิติ",
        Db.q(EQ + " SELECT equipment_id, asset_tag, site_code, type_code FROM eq WHERE lifecycle_status = 'DEPLOYED' AND pos_floor IS NULL "
            + "AND site_id IS NOT NULL " + pf.apply("province_id") + " ORDER BY site_code, asset_tag", P).rows(),
        r -> item("equipmentId", r.get("equipment_id"), "assetTag", r.get("asset_tag"), "siteCode", r.get("site_code"), "detail", r.get("type_code")));

    // 10) ความปลอดภัยและการควบคุม Audit Log (ภาพรวมทั้งระบบ ไม่แยกจังหวัด)
    if (provinceId == null) securityChecks(ck);

    addNames(ck.list);
    java.util.function.ToIntFunction<String> sum = sev -> ck.list.stream().filter(c -> sev.equals(c.get("severity"))).mapToInt(c -> (Integer) c.get("count")).sum();
    return o("generatedAt", Instant.now(), "critical", sum.applyAsInt("critical"), "warning", sum.applyAsInt("warning"), "info", sum.applyAsInt("info"), "checks", ck.list);
  }

  static final String OFF_HOURS = "(extract(hour FROM a.at AT TIME ZONE 'Asia/Bangkok') NOT BETWEEN 6 AND 21 OR extract(isodow FROM a.at AT TIME ZONE 'Asia/Bangkok') >= 6)";
  @SuppressWarnings("unchecked")
  static void securityChecks(Checks ck) {
    Map<String, Object> chain = AuditArchive.verifyChain(20);
    ck.add("sec_chain", "Audit Log ถูกแก้ไขหรือลบ (hash chain ไม่ต่อเนื่อง)", "critical",
        "มีการแก้ข้อมูล log ที่ระดับฐานข้อมูล ตรวจสอบผู้มีสิทธิ์เข้าฐานข้อมูล เทียบกับสำเนาในถังเก็บ และบันทึกเป็นเหตุการณ์ความปลอดภัย",
        (List<Map<String, Object>>) (List<?>) chain.get("broken"), x -> item("assetTag", "ลำดับ " + s(x, "seq"), "detail", x.get("reason")));

    ck.add("sec_login_fail", "ล็อกอินผิดซ้ำ / บัญชีถูกล็อก (24 ชั่วโมง)", "warning",
        "อาจมีผู้พยายามเดารหัสผ่าน ติดต่อเจ้าของบัญชีว่าเป็นตัวเขาเองหรือไม่ ถ้าไม่ใช่ให้เปลี่ยนรหัสผ่านและตรวจ IP ต้นทาง",
        Db.q("""
            SELECT a.username, count(*)::int AS n, count(*) FILTER (WHERE a.action = 'login_locked')::int AS locked,
                count(DISTINCT a.ip)::int AS ips, max(a.ip) AS ip, max(a.at) AS last
              FROM audit_log a WHERE a.action IN ('login_failed', 'mfa_failed', 'login_locked') AND a.at > now() - interval '24 hours'
              GROUP BY a.username HAVING count(*) FILTER (WHERE a.action <> 'login_locked') >= 5 OR count(*) FILTER (WHERE a.action = 'login_locked') > 0
              ORDER BY 2 DESC""").rows(),
        r -> {
          int n = (Integer) r.get("n"), locked = (Integer) r.get("locked"), ips = (Integer) r.get("ips");
          Map<String, Object> m = item("assetTag", Js.truthy(r.get("username")) ? r.get("username") : "(ไม่ระบุชื่อ)");
          if (ips == 1) m.put("ip", r.get("ip"));
          m.put("detail", "ผิด " + (n - locked) + " ครั้ง" + (locked > 0 ? " · ถูกล็อก " + locked + " ครั้ง" : "") + (ips > 1 ? " · จาก " + ips + " IP" : ""));
          m.put("since", r.get("last"));
          return m;
        });

    ck.add("sec_priv_change", "เปลี่ยนแปลงสิทธิ์ผู้ใช้ (7 วัน)", "info", "ตรวจว่าการเปลี่ยนแปลงมีคำขอและผู้อนุมัติถูกต้อง",
        Db.q("""
            SELECT a.at, a.username, a.action, a.target, a.detail FROM audit_log a
              WHERE a.at > now() - interval '7 days' AND (a.action IN ('user_created', 'user_disabled', 'mfa_recovery_used')
                OR (a.action = 'user_updated' AND (a.detail ?? 'role' OR a.detail ?? 'province_ids' OR a.detail ?? 'disabled' OR a.detail ?? 'mfa_reset')))
              ORDER BY a.at DESC""").rows(),
        r -> item("assetTag", Js.or(r.get("target"), r.get("username")), "detail", what(r) + " โดย " + s(r, "username"), "since", r.get("at")));

    ck.add("sec_off_hours", "เข้าระบบนอกเวลาทำการ (22:00–06:00 หรือวันหยุด, 7 วัน)", "info", "ตรวจว่าเป็นการทำงานที่ได้รับมอบหมาย",
        Db.q("SELECT a.username, count(*)::int AS n, max(a.at) AS last FROM audit_log a WHERE a.action = 'login' AND a.at > now() - interval '7 days' AND "
            + OFF_HOURS + " GROUP BY a.username ORDER BY 2 DESC").rows(),
        r -> item("assetTag", r.get("username"), "detail", s(r, "n") + " ครั้ง", "since", r.get("last")));

    Map<String, Instant> lastOf = new HashMap<>();
    for (Row x : Db.q("SELECT kind, max(reviewed_at) AS at FROM reviews GROUP BY kind").rows()) lastOf.put(x.s("kind"), x.time("at"));
    List<Map<String, Object>> overdue = new ArrayList<>();
    Instant lr = lastOf.get("log"), ar = lastOf.get("access");
    long now = System.currentTimeMillis();
    if (lr == null || now - lr.toEpochMilli() > Compliance.LOG_REVIEW_DAYS * 86400000L)
      overdue.add(item("assetTag", "ทบทวน Log", "detail", lr != null ? "ครั้งล่าสุดเกิน " + Compliance.LOG_REVIEW_DAYS + " วัน" : "ยังไม่เคยบันทึก", "since", lr));
    if (ar == null || now - ar.toEpochMilli() > Compliance.ACCESS_REVIEW_DAYS * 86400000L)
      overdue.add(item("assetTag", "ทบทวนสิทธิ์ผู้ใช้", "detail", ar != null ? "ครั้งล่าสุดเกิน " + Compliance.ACCESS_REVIEW_DAYS + " วัน" : "ยังไม่เคยบันทึก", "since", ar));
    Map<String, Object> arch = AuditArchive.archiveStatus();
    if (arch.get("oldestPending") instanceof Instant op && now - op.toEpochMilli() > 2 * 86400000L)
      overdue.add(item("assetTag", "สำเนา Audit Log", "detail", "ค้างส่ง " + String.format("%,d", ((Number) arch.get("pending")).longValue()) + " แถว", "since", op));
    ck.add("sec_review_due", "ถึงกำหนดทบทวน / สำเนา Log ค้าง", "warning", "ไปที่เมนู ควบคุมและตรวจสอบ เพื่อทบทวนและกดยืนยัน", overdue, x -> x);

    List<Map<String, Object>> stale = Compliance.accessList().stream()
        .filter(u -> !Js.truthy(u.get("disabled")) && (Boolean.TRUE.equals(u.get("inactive")) || (Boolean.TRUE.equals(u.get("mfaRequired")) && !Boolean.TRUE.equals(u.get("mfa"))))).toList();
    ck.add("sec_access", "บัญชีที่ควรทบทวน (ไม่ใช้งานเกิน 90 วัน / ยังไม่ตั้ง MFA)", "info", "ปิดบัญชีที่ไม่ใช้แล้ว ผู้ดูแลที่ยังไม่ตั้ง MFA จะต้องตั้งตอนล็อกอินครั้งถัดไป",
        stale, u -> {
          List<String> d = new ArrayList<>(List.of(Js.string(u.get("roleName"))));
          if (Boolean.TRUE.equals(u.get("inactive"))) d.add("ไม่ใช้งานเกิน 90 วัน");
          if (Boolean.TRUE.equals(u.get("mfaRequired")) && !Boolean.TRUE.equals(u.get("mfa"))) d.add("ยังไม่ตั้ง MFA");
          Map<String, Object> m = item("assetTag", u.get("username"), "detail", String.join(" · ", d));
          if (u.get("lastLoginAt") != null) m.put("since", u.get("lastLoginAt"));
          return m;
        });

    ck.add("sec_actions_overdue", "Finding ที่เลยกำหนดแก้ไข", "warning", "อัปเดตสถานะหรือเลื่อนกำหนดพร้อมเหตุผลในหน้า ควบคุมและตรวจสอบ › ติดตาม Finding",
        Db.q("SELECT code, finding, owner_role, due_date FROM audit_actions WHERE status NOT IN ('CLOSED', 'DEFERRED') AND due_date < current_date ORDER BY due_date").rows(),
        r -> item("assetTag", r.get("code"), "detail", s(r, "finding") + " · " + s(r, "owner_role"), "date", dayOf(r.get("due_date"))));
  }
  static String what(Map<String, Object> r) {
    Map<String, Object> d = Js.map(r.get("detail"));
    if (d == null) d = new HashMap<>();
    String a = s(r, "action");
    if (a.equals("user_created")) return "สร้างบัญชี สิทธิ์ " + Js.string(d.get("role"));
    if (a.equals("user_disabled")) return "ปิดบัญชี";
    if (a.equals("mfa_recovery_used")) return "ใช้รหัสสำรอง MFA เข้าระบบ";
    List<String> out = new ArrayList<>();
    if (Js.truthy(d.get("role"))) out.add("เปลี่ยนสิทธิ์เป็น " + Js.string(d.get("role")));
    if (d.containsKey("province_ids")) out.add("เปลี่ยนจังหวัดที่ดูแล");
    if (d.containsKey("disabled")) out.add(Js.truthy(d.get("disabled")) ? "ปิดบัญชี" : "เปิดบัญชี");
    if (Js.truthy(d.get("mfa_reset"))) out.add("รีเซ็ต MFA");
    return String.join(" · ", out);
  }

  /** เติมชื่อภาษาไทย: จังหวัด อาคาร และสถานที่ของเครื่อง ให้ทุกรายการ */
  @SuppressWarnings("unchecked")
  static void addNames(List<Map<String, Object>> checks) {
    List<Map<String, Object>> items = new ArrayList<>();
    for (Map<String, Object> c : checks) for (Object x : (List<Object>) c.get("items")) items.add((Map<String, Object>) x);
    LinkedHashSet<String> eqIds = new LinkedHashSet<>();
    for (Map<String, Object> x : items) if (Js.truthy(x.get("equipmentId"))) eqIds.add(Js.string(x.get("equipmentId")));
    Map<String, Row> eqMap = new HashMap<>();
    if (!eqIds.isEmpty()) {
      for (Row r : Db.q(EQ + " " + """
           SELECT eq.equipment_id, eq.site_code, l.location_name, p.name AS province_name FROM eq
            LEFT JOIN equipment e ON e.equipment_id = eq.equipment_id LEFT JOIN locations l ON l.location_id = e.location_id
            LEFT JOIN provinces p ON p.id = eq.province_id WHERE eq.equipment_id = ANY($1::uuid[])""", new ArrayList<>(eqIds)).rows())
        eqMap.put(r.s("equipment_id"), r);
    }
    Map<String, Row> siteMap = new HashMap<>();
    for (Row r : Db.q("SELECT s.code, s.name, p.name AS province_name FROM sites s LEFT JOIN provinces p ON p.id = s.province_id").rows()) siteMap.put(r.s("code"), r);
    for (Map<String, Object> x : items) {
      Row e = Js.truthy(x.get("equipmentId")) ? eqMap.get(Js.string(x.get("equipmentId"))) : null;
      if (!Js.truthy(x.get("siteCode")) && e != null && Js.truthy(e.get("site_code"))) x.put("siteCode", e.get("site_code"));
      Row st = Js.truthy(x.get("siteCode")) ? siteMap.get(Js.string(x.get("siteCode"))) : null;
      x.put("siteName", st != null && Js.truthy(st.get("name")) ? st.get("name") : null);
      x.put("locationName", e != null && Js.truthy(e.get("location_name")) ? e.get("location_name") : null);
      Object pn = e != null && Js.truthy(e.get("province_name")) ? e.get("province_name") : st != null && Js.truthy(st.get("province_name")) ? st.get("province_name") : null;
      x.put("provinceName", pn);
    }
  }

  static final Map<String, String> SEV_TH = Map.of("critical", "วิกฤต", "warning", "เตือน", "info", "ข้อมูลไม่ครบ");

  /** ผลตรวจทั้งหมดเป็นไฟล์ Excel: ชีตสรุป + ชีตรายการปัญหา (ไม่จำกัดจำนวน) */
  @SuppressWarnings("unchecked")
  static byte[] issuesXlsx(Map<String, Object> data) throws Exception {
    try (XSSFWorkbook wb = new XSSFWorkbook(); java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream()) {
      XSSFCellStyle bold = wb.createCellStyle(); XSSFFont bf = wb.createFont(); bf.setBold(true); bold.setFont(bf);
      XSSFSheet s1 = wb.createSheet("สรุป");
      Object[][] c1 = {{"ระดับ", 14}, {"หมวดปัญหา", 46}, {"จำนวน", 10}, {"วิธีแก้", 90}};
      header(s1, c1, bold);
      List<Map<String, Object>> checks = (List<Map<String, Object>>) data.get("checks");
      for (Map<String, Object> c : checks) row(s1, SEV_TH.get((String) c.get("severity")), c.get("title"), c.get("count"), c.get("hint"));
      s1.createRow(s1.getLastRowNum() + 1);
      row(s1, "ตรวจเมื่อ", Th.fmtFull(data.get("generatedAt")));
      XSSFSheet ws = wb.createSheet("รายการปัญหา");
      ws.createFreezePane(0, 1);
      Object[][] c2 = {{"ลำดับ", 7}, {"ระดับ", 12}, {"หมวดปัญหา", 40}, {"จังหวัด", 16}, {"อาคาร", 40}, {"รหัสอาคาร", 12}, {"สถานที่", 34},
          {"เครื่อง / รหัส", 18}, {"IP", 15}, {"รายละเอียด", 60}, {"วันที่", 18}};
      header(ws, c2, bold);
      int n = 0;
      for (Map<String, Object> c : checks) for (Object o0 : (List<Object>) c.get("items")) {
        Map<String, Object> x = (Map<String, Object>) o0;
        String d = x.get("since") != null ? Th.fmtFull(x.get("since")) : Js.string(Js.or(x.get("date"), ""));
        row(ws, ++n, SEV_TH.get((String) c.get("severity")), c.get("title"), Js.or(x.get("provinceName"), ""), Js.or(x.get("siteName"), ""), Js.or(x.get("siteCode"), ""),
            Js.or(x.get("locationName"), ""), Js.or(x.get("assetTag"), ""), Js.or(x.get("ip"), ""), Js.or(x.get("detail"), ""), d);
      }
      ws.setAutoFilter(new CellRangeAddress(0, 0, 0, c2.length - 1));
      wb.write(out);
      return out.toByteArray();
    }
  }
  static void header(XSSFSheet ws, Object[][] cols, XSSFCellStyle bold) {
    XSSFRow hr = ws.createRow(0);
    for (int i = 0; i < cols.length; i++) { hr.createCell(i).setCellValue((String) cols[i][0]); hr.getCell(i).setCellStyle(bold); ws.setColumnWidth(i, (Integer) cols[i][1] * 256); }
  }
  static void row(XSSFSheet ws, Object... v) { XSSFRow r = ws.createRow(ws.getLastRowNum() + 1); for (int i = 0; i < v.length; i++) Assets.setCell(r, i, v[i]); }

  /** ล้างผลตรวจที่จำไว้ (หลังบันทึกผลทบทวน / แก้ Finding ป้ายแจ้งเตือนจะอัปเดตทันที) */
  record Hit(long at, Map<String, Object> data) {}
  static final Map<String, Hit> CACHE = new ConcurrentHashMap<>();
  public static void clearHealthCache() { CACHE.clear(); }

  static Integer prov(Req req) {
    String v = req.q("provinceId");
    return v != null && !v.isEmpty() && Js.isInteger(Js.num(v)) ? (int) Js.num(v) : null;
  }
  /** ผลตรวจเก็บไว้ 5 นาที (ป้ายแจ้งเตือนที่เมนูเรียกทุกหน้า) ปุ่ม "ตรวจอีกครั้ง" ส่ง refresh=1 */
  static Map<String, Object> cached(Req req) {
    Integer p = prov(req);
    String key = p == null ? "all" : String.valueOf(p);
    Hit hit = CACHE.get(key);
    if (hit != null && !"1".equals(req.q("refresh")) && System.currentTimeMillis() - hit.at() < 5 * 60 * 1000) return hit.data();
    Map<String, Object> data = runChecks(p, MAX_ITEMS);
    CACHE.put(key, new Hit(System.currentTimeMillis(), data));
    return data;
  }

  public static Router router() {
    Router r = new Router();
    // เฉพาะ Central Admin (ข้อมูลทุกจังหวัด รวม IP และความเชื่อมโยงของ License)
    r.use((req, res) -> { if (!V1Util.isCentralAdmin(req.user)) throw new ApiError(403, "FORBIDDEN", "การตรวจปัญหาล่วงหน้าใช้ได้เฉพาะ Central Admin"); });
    r.get("/issues", (req, res) -> ok(req, res, cached(req)));
    r.get("/export", (req, res) -> {
      Map<String, Object> data = runChecks(prov(req), Integer.MAX_VALUE);
      int total = (Integer) data.get("critical") + (Integer) data.get("warning") + (Integer) data.get("info");
      V1Util.audit(req, o("action", "EXPORT", "entity", "HealthIssues", "target", total + " รายการ", "detail", o("provinceId", prov(req))));
      byte[] buf = issuesXlsx(data);
      res.set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.set("Content-Disposition", "attachment; filename=\"issues-" + Instant.now().toString().substring(0, 10) + ".xlsx\"");
      res.send(buf);
    });
    r.get("/summary", (req, res) -> {
      Map<String, Object> x = cached(req);
      @SuppressWarnings("unchecked") List<Map<String, Object>> checks = (List<Map<String, Object>>) x.get("checks");
      ok(req, res, o("critical", x.get("critical"), "warning", x.get("warning"), "info", x.get("info"),
          "checks", checks.stream().map(c -> o("code", c.get("code"), "title", c.get("title"), "severity", c.get("severity"), "count", c.get("count"))).toList()));
    });
    r.get("/ip-check", (req, res) -> {
      String ip = Js.string(req.q("ip")).trim();
      if (!IPV4.matcher(ip).find()) { ok(req, res, o("ip", ip, "valid", false, "equipment", List.of(), "software", List.of())); return; }
      String exclude = Js.string(req.q("equipmentId"));
      List<Row> eq = Db.q("""
          SELECT e.equipment_id, e.asset_tag, e.equipment_name, l.location_name FROM equipment_identifiers i JOIN equipment e USING (equipment_id)
            LEFT JOIN locations l ON l.location_id = e.location_id WHERE i.identifier_type = 'IP' AND i.identifier_value = $1 AND e.equipment_id::text <> $2""", ip, exclude).rows();
      List<Row> sw = Db.q("""
          SELECT s.sticker_no, s.org_unit_name, e.asset_tag FROM software_licenses s LEFT JOIN equipment e ON e.equipment_id = s.equipment_id
            WHERE s.ip_address = $1 AND s.status <> 'REMOVED' AND ($2 = '' OR coalesce(s.equipment_id::text, '') <> $2)""", ip, exclude).rows();
      ok(req, res, o("ip", ip, "valid", true,
          "equipment", eq.stream().map(x -> o("equipmentId", x.get("equipment_id"), "assetTag", x.get("asset_tag"), "name", x.get("equipment_name"), "locationName", x.get("location_name"))).toList(),
          "software", sw.stream().map(x -> o("stickerNo", x.get("sticker_no"), "orgUnitName", x.get("org_unit_name"), "assetTag", x.get("asset_tag"))).toList()));
    });
    return r;
  }
}
