package th.go.treasury.sats.modules;

import static th.go.treasury.sats.core.Json.o;
import static th.go.treasury.sats.modules.V1Util.*;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.time.ZonedDateTime;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.apache.poi.ss.usermodel.Cell;
import org.apache.poi.ss.usermodel.CellType;
import org.apache.poi.ss.usermodel.DateUtil;
import org.apache.poi.ss.usermodel.Sheet;
import org.apache.poi.ss.util.CellRangeAddress;
import org.apache.poi.xssf.usermodel.XSSFCellStyle;
import org.apache.poi.xssf.usermodel.XSSFFont;
import org.apache.poi.xssf.usermodel.XSSFRow;
import org.apache.poi.xssf.usermodel.XSSFSheet;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import th.go.treasury.sats.auth.Auth;
import th.go.treasury.sats.core.Config;
import th.go.treasury.sats.core.Db;
import th.go.treasury.sats.core.Js;
import th.go.treasury.sats.core.Json;
import th.go.treasury.sats.core.Row;
import th.go.treasury.sats.web.ApiError;
import th.go.treasury.sats.web.Handler;
import th.go.treasury.sats.web.Req;
import th.go.treasury.sats.web.Router;
import th.go.treasury.sats.web.Uploads;

/**
 * ทะเบียนซอฟต์แวร์ / ใบอนุญาตใช้งาน — ผูกกับเครื่องในทะเบียนครุภัณฑ์ด้วยเลข Sticker — แปลงจาก src/software.js
 * ไม่เก็บรหัสผ่าน: คอลัมน์ password / รหัสผ่าน ถูกข้ามและแจ้งในผลนำเข้า
 * ข้อมูลอ่อนไหว (ชื่อผู้ถือครอง ตำแหน่ง โทรศัพท์ IP บัญชี License) เห็นและแก้ได้เฉพาะ Central Admin
 */
public final class Software {
  private Software() {}
  public static final Map<String, String> SW_STATUS = new LinkedHashMap<>();
  static { SW_STATUS.put("INSTALLED", "ติดตั้งแล้ว"); SW_STATUS.put("ALLOCATED", "จัดสรรแล้ว รอติดตั้ง"); SW_STATUS.put("REMOVED", "ถอนการติดตั้ง"); }
  /** ประเภทเครื่องที่ติดตั้งซอฟต์แวร์ได้ */
  static final List<String> HOST_TYPES = List.of("C", "NB", "AIO", "MAC", "TB", "SE", "TS", "PP");
  static final int MAX_ROWS = 20000;

  // ------------------------------------------------------------------ อ่านไฟล์
  static final Object[][] HEADERS = {
      {"password", Pattern.compile("password|รหัสผ่าน", Pattern.CASE_INSENSITIVE)},
      {"sticker", Pattern.compile("^sticker|เลข\\s*sticker|เลขครุภัณฑ์ที่เครื่อง|^รหัสครุภัณฑ์$", Pattern.CASE_INSENSITIVE)},
      {"assetTag", Pattern.compile("^เลขครุภัณฑ์ในระบบ$|^asset\\s*tag$", Pattern.CASE_INSENSITIVE)},
      {"area", Pattern.compile("^พื้นที่$")}, {"siteCode", Pattern.compile("^รหัสอาคาร$")}, {"province", Pattern.compile("^จังหวัด$")},
      {"org", Pattern.compile("^หน่วยงาน$")}, {"address", Pattern.compile("^ที่อยู่$")},
      {"category", Pattern.compile("^ประเภทรายการ$|^ประเภทซอฟต์แวร์$")},
      {"vendor", Pattern.compile("^ยี่ห้อ$|^ผู้ผลิต$|^vendor$", Pattern.CASE_INSENSITIVE)},
      {"product", Pattern.compile("^รุ่น$|^ชื่อซอฟต์แวร์$|^ซอฟต์แวร์$|^product$", Pattern.CASE_INSENSITIVE)},
      {"ip", Pattern.compile("^ip(\\s*address)?$", Pattern.CASE_INSENSITIVE)},
      {"account", Pattern.compile("^e-?mail$|^อีเมล|^บัญชี", Pattern.CASE_INSENSITIVE)},
      {"user", Pattern.compile("^ผู้ใช้งาน$|^ผู้ใช้$")}, {"position", Pattern.compile("^ตำแหน่ง$")}, {"installedOn", Pattern.compile("^วันที่ติดตั้ง$")},
      {"expiresOn", Pattern.compile("^วันที่สิ้นสุด$|^วันสิ้นสุด|^วันหมดอายุ|^หมดอายุ$")}, {"phone", Pattern.compile("^โทรศัพท์$|^เบอร์โทร")},
      {"status", Pattern.compile("^สถานะ$")}, {"note", Pattern.compile("^หมายเหตุ$")},
  };
  static String headerKey(String t) { for (Object[] h : HEADERS) if (((Pattern) h[1]).matcher(t).find()) return (String) h[0]; return null; }
  /** คีย์ของหัวคอลัมน์ทะเบียนซอฟต์แวร์ หรือ null */
  public static String swHeaderKey(Object text) { return headerKey(Js.string(text).replaceAll("\\s+", " ").trim().replaceAll("\\s*\\(.*\\)\\s*$", "")); }
  public static final Map<String, String> SW_LABELS = new LinkedHashMap<>();
  static {
    String[][] l = {{"sticker", "Sticker No."}, {"assetTag", "เลขครุภัณฑ์ในระบบ"}, {"area", "พื้นที่"}, {"siteCode", "รหัสอาคาร"}, {"province", "จังหวัด"}, {"org", "หน่วยงาน"},
        {"address", "ที่อยู่"}, {"category", "ประเภทรายการ"}, {"vendor", "ยี่ห้อ"}, {"product", "ชื่อซอฟต์แวร์"}, {"ip", "IP Address"}, {"account", "E-Mail"},
        {"user", "ผู้ใช้งาน"}, {"position", "ตำแหน่ง"}, {"installedOn", "วันที่ติดตั้ง"}, {"expiresOn", "วันที่สิ้นสุด"}, {"phone", "โทรศัพท์"}, {"status", "สถานะ"}, {"note", "หมายเหตุ"}};
    for (String[] x : l) SW_LABELS.put(x[0], x[1]);
  }
  static final List<String> TH_MONTHS = List.of("มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม");
  static final List<String> TH_MON_SHORT = List.of("ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค.");
  static final Map<String, String> STATUS_BY_TEXT = new HashMap<>();
  static { for (var e : SW_STATUS.entrySet()) { STATUS_BY_TEXT.put(e.getKey(), e.getKey()); STATUS_BY_TEXT.put(e.getValue(), e.getKey()); } }

  /** ค่าดิบของเซลล์แบบ exceljs: Instant (วันที่) / Double / String / Boolean / null */
  static Object raw(Cell c) {
    if (c == null) return null;
    CellType t = c.getCellType() == CellType.FORMULA ? c.getCachedFormulaResultType() : c.getCellType();
    return switch (t) {
      case NUMERIC -> DateUtil.isCellDateFormatted(c) ? (Object) c.getDateCellValue().toInstant() : (Object) c.getNumericCellValue();
      case STRING -> c.getStringCellValue();
      case BOOLEAN -> c.getBooleanCellValue();
      default -> null;
    };
  }
  static String cellText(Object v) {
    if (v == null) return "";
    if (v instanceof Instant t) return Json.ISO.format(t).substring(0, 10);
    return Js.string(v).trim();
  }
  static String clean(Object v) { return cellText(v).replaceAll("\\s+", " ").trim(); }

  /** วันที่: วันที่ของ Excel, YYYY-MM-DD, D/M/YYYY (พ.ศ. หรือ ค.ศ.), "20 พฤษภาคม 2569", "20 พ.ค. 69" · null = ไม่ระบุ · UNREADABLE = อ่านไม่ได้ */
  public static final String UNREADABLE = "\u0000unreadable";
  public static String parseThaiDate(Object v) {
    if (v instanceof Instant t) {
      ZonedDateTime z = t.atZone(ZoneOffset.UTC);
      int y = z.getYear();
      return (y > 2400 ? LocalDate.of(y - 543, z.getMonthValue(), z.getDayOfMonth()) : z.toLocalDate()).toString();
    }
    String x = clean(v);
    if (x.isEmpty() || x.matches("(?i)^[-–—.]+$|^n/?a$|^ไม่มี$")) return null;
    Matcher m = Pattern.compile("^(\\d{4})-(\\d{1,2})-(\\d{1,2})$").matcher(x);
    if (m.find()) return iso(Integer.parseInt(m.group(1)), Integer.parseInt(m.group(2)), Integer.parseInt(m.group(3)));
    m = Pattern.compile("^(\\d{1,2})[/.-](\\d{1,2})[/.-](\\d{2,4})$").matcher(x);
    if (m.find()) return iso(Integer.parseInt(m.group(3)), Integer.parseInt(m.group(2)), Integer.parseInt(m.group(1)));
    m = Pattern.compile("^(\\d{1,2})\\s*(\\S+?)\\s*(\\d{2,4})$").matcher(x);
    if (m.find()) {
      int mi = TH_MONTHS.indexOf(m.group(2));
      if (mi < 0) mi = TH_MON_SHORT.indexOf(m.group(2));
      if (mi >= 0) return iso(Integer.parseInt(m.group(3)), mi + 1, Integer.parseInt(m.group(1)));
    }
    return UNREADABLE;
  }
  static String iso(int y, int mo, int d) {
    if (y < 100) y += 2500;
    if (y > 2400) y -= 543;
    try { return LocalDate.of(y, mo, d).toString(); } catch (Exception e) { return UNREADABLE; }
  }
  /** เบอร์โทรที่ Excel เก็บเป็นตัวเลขจะหาย 0 นำหน้า */
  static String phoneText(Object v) { String x = clean(v); return x.matches("^\\d{8,9}$") ? "0" + x : Js.slice(x, 50); }
  static String keyOf(Map<String, Object> r) {
    List<String> p = new ArrayList<>();
    for (String k : List.of("vendor", "product", "account", "sticker")) p.add(Js.string(r.get(k)).toLowerCase());
    return String.join("|", p);
  }
  static String tagSuffix(Object tag) { Matcher m = Pattern.compile("^[A-Za-z]{1,6}\\s?\\.?\\s?(\\d.*)$").matcher(Js.string(tag)); return m.find() ? m.group(1).toLowerCase() : null; }

  public record Read(List<Map<String, Object>> rows, List<String> ignoredColumns, List<String> sheets) {}
  /** อ่านทุกชีตที่มีหัวตารางซอฟต์แวร์ */
  public static Read readWorkbook(XSSFWorkbook wb) {
    List<Map<String, Object>> rows = new ArrayList<>();
    Set<String> ignored = new LinkedHashSet<>();
    List<String> sheets = new ArrayList<>();
    for (Sheet ws : wb) {
      int hdrRow = -1;
      Map<String, Integer> cols = null;
      for (int r = 0; r <= Math.min(ws.getLastRowNum(), 7) && cols == null; r++) {
        org.apache.poi.ss.usermodel.Row row = ws.getRow(r);
        if (row == null) continue;
        Map<String, Integer> map = new LinkedHashMap<>();
        for (Cell c : row) {
          String t = clean(raw(c)).replaceAll("\\s*\\(.*\\)\\s*$", "");
          if (t.isEmpty()) continue;
          String h = headerKey(t);
          if ("installedOn".equals(h) && map.containsKey("installedOn") && !map.containsKey("expiresOn")) { map.put("expiresOn", c.getColumnIndex()); continue; }
          if (h != null && !(map.containsKey(h) && !h.equals("password"))) {
            if (h.equals("password")) ignored.add(clean(raw(c)));
            else map.put(h, c.getColumnIndex());
          }
        }
        if ((map.containsKey("product") || map.containsKey("vendor")) && (map.containsKey("sticker") || map.containsKey("account"))) { hdrRow = r; cols = map; }
      }
      if (cols == null) continue;
      sheets.add(ws.getSheetName());
      final Map<String, Integer> cc = cols;
      for (int r = hdrRow + 1; r <= ws.getLastRowNum(); r++) {
        org.apache.poi.ss.usermodel.Row row = ws.getRow(r);
        if (row == null) continue;
        java.util.function.Function<String, Object> get = k -> cc.containsKey(k) ? raw(row.getCell(cc.get(k))) : null;
        String product = clean(get.apply("product")), vendor = clean(get.apply("vendor"));
        String sticker = clean(get.apply("sticker")).replaceAll("\\s+", "").replaceAll("^[-–—.]+$", "");
        String account = clean(get.apply("account"));
        if (product.isEmpty() && vendor.isEmpty() && sticker.isEmpty() && account.isEmpty()) continue;
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("sheet", ws.getSheetName()); m.put("rowNo", r + 1);
        m.put("product", product.replaceAll("(?i)\\bAcobat\\b", "Acrobat")); m.put("productRaw", product); m.put("vendor", vendor);
        m.put("sticker", sticker); m.put("account", account); m.put("assetTag", clean(get.apply("assetTag"))); m.put("area", clean(get.apply("area")));
        m.put("siteCode", clean(get.apply("siteCode")).toUpperCase()); m.put("province", clean(get.apply("province"))); m.put("org", clean(get.apply("org")));
        m.put("address", clean(get.apply("address"))); m.put("category", clean(get.apply("category"))); m.put("ip", clean(get.apply("ip")));
        m.put("user", clean(get.apply("user"))); m.put("position", clean(get.apply("position"))); m.put("installedRaw", get.apply("installedOn"));
        m.put("expiresRaw", get.apply("expiresOn")); m.put("phone", phoneText(get.apply("phone"))); m.put("status", clean(get.apply("status"))); m.put("note", clean(get.apply("note")));
        rows.add(m);
      }
    }
    return new Read(rows, new ArrayList<>(ignored), sheets);
  }

  // ------------------------------------------------------------------ จับคู่กับเครื่อง
  public static final class Ctx {
    final Map<String, Row> byTag = new HashMap<>(), byIp = new HashMap<>();
    final Map<String, List<Row>> bySuffix = new HashMap<>();
    final Map<String, Row> locById = new HashMap<>();
    final Map<String, Row> siteByCode = new HashMap<>();
    final Map<Object, Row> siteById = new HashMap<>();
    List<Row> provs;
    Object siteOfLoc(Object id) {
      Row l = locById.get(Js.string(id));
      for (int n = 0; l != null && n < 30; l = locById.get(l.s("parent_location_id")), n++) if (l.get("site_id") != null) return l.get("site_id");
      return null;
    }
  }
  /** โหลดข้อมูลอ้างอิงสำหรับจับคู่: เครื่องตามเลขท้ายรหัส, สถานที่ → อาคาร, อาคารตามรหัส, จังหวัดตามชื่อ */
  public static Ctx loadMatchContext(Db.Q c) {
    Ctx ctx = new Ctx();
    for (Row e : c.query("""
        SELECT e.equipment_id, e.asset_tag, e.equipment_name, t.type_code, e.location_id, l.province_id,
          (SELECT identifier_value FROM equipment_identifiers i WHERE i.equipment_id=e.equipment_id AND i.identifier_type='IP' ORDER BY is_primary DESC LIMIT 1) AS ip
        FROM equipment e JOIN equipment_types t ON t.equipment_type_id=e.equipment_type_id LEFT JOIN locations l ON l.location_id=e.location_id
        WHERE e.lifecycle_status <> 'DISPOSED'""").rows()) {
      ctx.byTag.put(e.s("asset_tag").toLowerCase(), e);
      if (Js.truthy(e.get("ip")) && HOST_TYPES.contains(e.s("type_code"))) ctx.byIp.put(e.s("ip"), e);
      String sfx = tagSuffix(e.get("asset_tag"));
      if (sfx != null) ctx.bySuffix.computeIfAbsent(sfx, k -> new ArrayList<>()).add(e);
    }
    for (Row l : c.query("SELECT location_id, parent_location_id, site_id, province_id FROM locations").rows()) ctx.locById.put(l.s("location_id"), l);
    for (Row s : c.query("SELECT id, code, name, province_id FROM sites WHERE NOT archived").rows()) { ctx.siteByCode.put(s.s("code").toUpperCase(), s); ctx.siteById.put(s.get("id"), s); }
    ctx.provs = new ArrayList<>(c.query("SELECT id, name FROM provinces").rows());
    ctx.provs.sort(Comparator.comparingInt((Row p) -> p.s("name").length()).reversed());
    return ctx;
  }

  /** ระยะแก้ไขของตัวเลข (Damerau–Levenshtein แบบสลับหลักติดกันนับ 1) */
  public static int digitDistance(Object a, Object b) {
    String x = Js.string(a).replaceAll("\\D", ""), y = Js.string(b).replaceAll("\\D", "");
    int[][] d = new int[x.length() + 1][y.length() + 1];
    for (int i = 0; i <= x.length(); i++) d[i][0] = i;
    for (int j = 0; j <= y.length(); j++) d[0][j] = j;
    for (int i = 1; i <= x.length(); i++) for (int j = 1; j <= y.length(); j++) {
      d[i][j] = Math.min(Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1), d[i - 1][j - 1] + (x.charAt(i - 1) == y.charAt(j - 1) ? 0 : 1));
      if (i > 1 && j > 1 && x.charAt(i - 1) == y.charAt(j - 2) && x.charAt(i - 2) == y.charAt(j - 1)) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
    return d[x.length()][y.length()];
  }

  public record Match(Row eq, String note) {}
  /** หาเครื่องจากเลข Sticker (หรือรหัสครุภัณฑ์เต็ม) */
  public static Match matchEquipment(Ctx ctx, String sticker, String ip, String assetTag) {
    if (assetTag != null && !assetTag.isEmpty()) { Row e = ctx.byTag.get(assetTag.toLowerCase()); if (e != null) return new Match(e, ""); }
    if (sticker == null || sticker.isEmpty()) return new Match(null, "");
    Row full = ctx.byTag.get(sticker.toLowerCase());
    if (full != null) return new Match(full, "");
    String sfx = tagSuffix(sticker);
    List<Row> cands = ctx.bySuffix.getOrDefault(sfx != null ? sfx : sticker.toLowerCase(), List.of());
    if (cands.isEmpty()) {
      Row byIp = ip != null && !ip.isEmpty() ? ctx.byIp.get(ip) : null;
      if (byIp != null) {
        String ts = tagSuffix(byIp.get("asset_tag"));
        int d = digitDistance(sticker, ts == null ? "" : ts);
        if (d <= 2) return new Match(byIp, "จับคู่จาก IP " + ip + ": เลข Sticker ในไฟล์ " + sticker + " ต่างจากเลขครุภัณฑ์ " + byIp.s("asset_tag") + " " + d + " หลัก (คาดว่าพิมพ์ผิด) ตรวจสอบ");
        return new Match(null, "ไม่พบเครื่องเลข " + sticker + " ในทะเบียนครุภัณฑ์ · IP " + ip + " ตรงกับ " + byIp.s("asset_tag") + " แต่เลขต่างกันมาก ตรวจสอบแล้วผูกเอง");
      }
      return new Match(null, "ไม่พบเครื่องเลข " + sticker + " ในทะเบียนครุภัณฑ์");
    }
    List<Row> hosts = cands.stream().filter(e -> HOST_TYPES.contains(e.s("type_code"))).toList();
    List<Row> pool = hosts.isEmpty() ? cands : hosts;
    if (pool.size() == 1) return new Match(pool.get(0), !hosts.isEmpty() ? "" : "เครื่องเลข " + sticker + " ในทะเบียนเป็นประเภท " + pool.get(0).s("type_code") + " (ไม่ใช่คอมพิวเตอร์) ตรวจสอบ");
    List<Row> byIp = ip != null && !ip.isEmpty() ? pool.stream().filter(e -> ip.equals(e.get("ip"))).toList() : List.of();
    if (byIp.size() == 1) return new Match(byIp.get(0), "");
    return new Match(null, "เลข " + sticker + " ตรงกับหลายเครื่อง (" + String.join(", ", pool.stream().map(e -> e.s("asset_tag")).toList()) + ") เลือกเครื่องเอง");
  }

  /** จังหวัด/อาคารของรายการ: เครื่องที่ผูก → รหัสอาคาร → คำนำหน้าบัญชี → ชื่อจังหวัดในหน่วยงาน/ที่อยู่ → ส่วนกลาง = กรุงเทพฯ */
  static Object[] resolvePlace(Ctx ctx, Map<String, Object> row, Row eq) {
    if (eq != null) {
      Object siteId = eq.get("location_id") != null ? ctx.siteOfLoc(eq.get("location_id")) : null;
      Object prov = eq.get("province_id") != null ? eq.get("province_id") : ctx.siteById.get(siteId) == null ? null : ctx.siteById.get(siteId).get("province_id");
      return new Object[] {siteId, prov};
    }
    String code = Js.string(row.get("siteCode"));
    if (code.isEmpty()) { Matcher m = Pattern.compile("(?i)^([A-Za-z]{3})(?:-\\d+)?-SW").matcher(Js.string(row.get("account"))); code = m.find() ? m.group(1) : ""; }
    code = code.toUpperCase();
    Row site = code.isEmpty() ? null : ctx.siteByCode.get(code);
    if (site != null) return new Object[] {site.get("id"), site.get("province_id")};
    String text = (Js.string(row.get("province")) + " " + Js.string(row.get("org")) + " " + Js.string(row.get("address"))).replace("กรุงเทพฯ", "กรุงเทพมหานคร");
    Row p = ctx.provs.stream().filter(x -> text.contains(x.s("name"))).findFirst().orElse(null);
    if (p == null && Js.string(row.get("area")).contains("ส่วนกลาง")) p = ctx.provs.stream().filter(x -> x.s("name").equals("กรุงเทพมหานคร")).findFirst().orElse(null);
    Row bkk = p != null && p.s("name").equals("กรุงเทพมหานคร") ? ctx.siteByCode.get("BKK") : null;
    return new Object[] {bkk == null ? null : bkk.get("id"), p == null ? null : p.get("id")};
  }

  // ------------------------------------------------------------------ แปลงเป็น API
  static final String SELECT = """
      SELECT s.*, e.asset_tag, e.equipment_name, t.type_code, st.code AS site_code, st.name AS site_name, p.name AS province_name,
          l.location_name FROM software_licenses s LEFT JOIN equipment e ON e.equipment_id=s.equipment_id
          LEFT JOIN equipment_types t ON t.equipment_type_id=e.equipment_type_id LEFT JOIN locations l ON l.location_id=e.location_id
          LEFT JOIN sites st ON st.id=s.site_id LEFT JOIN provinces p ON p.id=s.province_id""";
  static final Pattern IP_RE = Pattern.compile("\\b(?:\\d{1,3}\\.){3}\\d{1,3}\\b");
  static Map<String, Object> toApi(Row r, Row user) {
    boolean full = isCentralAdmin(user);
    java.util.function.Function<String, Object> hide = k -> full ? r.get(k) : null;
    return o("licenseId", r.get("license_id"), "vendor", r.get("vendor"), "productName", r.get("product_name"), "category", r.get("category"),
        "licenseAccount", hide.apply("license_account"), "stickerNo", r.get("sticker_no"), "equipmentId", r.get("equipment_id"), "assetTag", r.get("asset_tag"),
        "equipmentName", r.get("equipment_name"), "typeCode", r.get("type_code"), "locationName", r.get("location_name"), "siteId", r.get("site_id"),
        "siteCode", r.get("site_code"), "siteName", r.get("site_name"), "provinceId", r.get("province_id"), "provinceName", r.get("province_name"),
        "orgUnitName", r.get("org_unit_name"), "ipAddress", hide.apply("ip_address"), "userName", hide.apply("user_name"), "userPosition", hide.apply("user_position"),
        "phone", hide.apply("phone"), "installedOn", day(r.get("installed_on")), "expiresOn", day(r.get("expires_on")), "status", r.get("status"),
        "matchNote", full ? r.get("match_note") : IP_RE.matcher(r.s("match_note")).replaceAll("•••"), "note", r.get("note"), "updatedAt", r.get("updated_at"),
        "sensitiveVisible", full);
  }

  static String filters(Req req, List<Object> params) {
    List<String> where = new ArrayList<>(List.of("true"));
    if (req.user.get("province_ids") != null) { params.add(req.user.get("province_ids")); where.add("s.province_id = ANY($" + params.size() + "::int[])"); }
    if (!s(req.q("provinceId")).isEmpty()) { params.add(Js.num(req.q("provinceId"))); where.add("s.province_id=$" + params.size()); }
    if (!s(req.q("siteId")).isEmpty()) { params.add(Js.num(req.q("siteId"))); where.add("s.site_id=$" + params.size()); }
    if (!s(req.q("status")).isEmpty()) { params.add(s(req.q("status")).toUpperCase()); where.add("s.status=$" + params.size()); }
    if ("true".equals(req.q("linked"))) where.add("s.equipment_id IS NOT NULL");
    Map<String, String> expiry = Map.of("expired", "s.expires_on < current_date", "30", "s.expires_on BETWEEN current_date AND current_date + 30",
        "60", "s.expires_on BETWEEN current_date + 31 AND current_date + 60", "90", "s.expires_on BETWEEN current_date + 61 AND current_date + 90");
    if (expiry.containsKey(s(req.q("expiry")))) where.add(expiry.get(s(req.q("expiry"))));
    if (!s(req.q("expiring")).isEmpty()) {
      double n = Js.num(req.q("expiring"));
      params.add((int) Math.max(0, Math.min(3650, Js.truthy(n) ? n : 0)));
      where.add("s.expires_on IS NOT NULL AND s.expires_on <= current_date + $" + params.size() + "::int");
    }
    if ("false".equals(req.q("linked"))) where.add("s.equipment_id IS NULL AND s.sticker_no <> ''");
    if (!s(req.q("equipmentId")).isEmpty()) { params.add(s(req.q("equipmentId"))); where.add("s.equipment_id::text=$" + params.size()); }
    if (!s(req.q("product")).isEmpty()) { params.add(s(req.q("product"))); where.add("s.product_name=$" + params.size()); }
    if (!s(req.q("q")).isEmpty()) {
      params.add(likeEscape(s(req.q("q"))));
      String p = "$" + params.size();
      where.add(isCentralAdmin(req.user)
          ? "(s.sticker_no ILIKE " + p + " OR s.license_account ILIKE " + p + " OR s.user_name ILIKE " + p + " OR s.org_unit_name ILIKE " + p
              + " OR s.product_name ILIKE " + p + " OR s.ip_address ILIKE " + p + " OR e.asset_tag ILIKE " + p + ")"
          : "(s.sticker_no ILIKE " + p + " OR s.org_unit_name ILIKE " + p + " OR s.product_name ILIKE " + p + " OR e.asset_tag ILIKE " + p + ")");
    }
    return String.join(" AND ", where);
  }
  static Row loadOne(Db.Q c, Object id, Row user) {
    Row x = c.query(SELECT + " WHERE s.license_id::text=$1", Js.string(id)).first();
    if (x == null || !inScope(user, x.get("province_id"))) throw ApiError.notFound("รายการซอฟต์แวร์");
    return x;
  }
  static int clampLimit(Req req, int def, int max) { double n = Js.num(req.q("limit")); return (int) Math.min(Math.max(Js.truthy(n) ? n : def, 1), max); }

  public static Router router() {
    Router r = new Router();
    Handler read = Auth.requirePerm("equipment.read"), write = Auth.requirePerm("equipment.write");
    Handler central = (req, res) -> { if (!isCentralAdmin(req.user)) throw new ApiError(403, "FORBIDDEN", "นำเข้าไฟล์ซอฟต์แวร์ได้เฉพาะ Central Admin (มีชื่อผู้ถือครอง IP และบัญชี License)"); };
    Handler upload = Uploads.single("file", Config.maxExcelBytes);

    r.get("/", read, (req, res) -> {
      List<Object> params = new ArrayList<>();
      String where = filters(req, params);
      int limit = clampLimit(req, 500, 5000);
      long total = Long.parseLong(Db.q("SELECT count(*) FROM software_licenses s LEFT JOIN equipment e ON e.equipment_id=s.equipment_id WHERE " + where, params.toArray()).first().s("count"));
      String order = "expires".equals(req.q("sort")) || !s(req.q("expiry")).isEmpty() || !s(req.q("expiring")).isEmpty()
          ? "s.expires_on NULLS LAST, p.name NULLS LAST, s.org_unit_name" : "p.name NULLS LAST, st.code NULLS LAST, s.org_unit_name, s.license_account";
      List<Row> rows = Db.q(SELECT + " WHERE " + where + " ORDER BY " + order + " LIMIT " + limit, params.toArray()).rows();
      ok(req, res, rows.stream().map(x -> toApi(x, req.user)).toList(), 200, o("total", total, "limit", limit));
    });

    // แจ้งเตือนวันหมดอายุ: จำนวนตามช่วง + รายการที่หมดแล้วหรือใกล้หมดที่สุด (ไม่นับที่ถอนการติดตั้ง)
    r.get("/expiry", read, (req, res) -> {
      List<Object> params = new ArrayList<>();
      String where = filters(req, params) + " AND s.status <> 'REMOVED'";
      Row c = Db.q("""
          SELECT count(*) FILTER (WHERE s.expires_on < current_date)::int AS expired,
            count(*) FILTER (WHERE s.expires_on BETWEEN current_date AND current_date + 30)::int AS d30,
            count(*) FILTER (WHERE s.expires_on BETWEEN current_date + 31 AND current_date + 60)::int AS d60,
            count(*) FILTER (WHERE s.expires_on BETWEEN current_date + 61 AND current_date + 90)::int AS d90,
            count(*) FILTER (WHERE s.expires_on IS NULL)::int AS "noDate", min(s.expires_on) FILTER (WHERE s.expires_on >= current_date) AS "nextExpiry"
          FROM software_licenses s LEFT JOIN equipment e ON e.equipment_id=s.equipment_id WHERE""" + " " + where, params.toArray()).first();
      int limit = clampLimit(req, 15, 100);
      List<Row> rows = Db.q(SELECT + " WHERE " + where + " AND s.expires_on <= current_date + 90 ORDER BY s.expires_on, p.name NULLS LAST, s.org_unit_name LIMIT " + limit, params.toArray()).rows();
      Map<String, Object> out = new LinkedHashMap<>(c);
      out.put("nextExpiry", day(c.get("nextExpiry")));
      out.put("soonest", rows.stream().map(x -> toApi(x, req.user)).toList());
      ok(req, res, out);
    });

    r.get("/summary", read, (req, res) -> {
      List<Object> params = new ArrayList<>();
      String where = filters(req, params);
      List<Row> rows = Db.q("""
          SELECT s.vendor, s.product_name, count(*)::int AS total,
            count(*) FILTER (WHERE s.status='INSTALLED')::int AS installed, count(*) FILTER (WHERE s.status='ALLOCATED')::int AS allocated,
            count(*) FILTER (WHERE s.equipment_id IS NOT NULL)::int AS linked,
            count(*) FILTER (WHERE s.equipment_id IS NULL AND s.sticker_no <> '')::int AS unlinked,
            count(*) FILTER (WHERE s.expires_on < current_date)::int AS expired,
            count(*) FILTER (WHERE s.expires_on >= current_date AND s.expires_on <= current_date + 60)::int AS expiring
          FROM software_licenses s LEFT JOIN equipment e ON e.equipment_id=s.equipment_id WHERE""" + " " + where + " GROUP BY 1, 2 ORDER BY 3 DESC", params.toArray()).rows();
      ok(req, res, rows.stream().map(x -> o("vendor", x.get("vendor"), "productName", x.get("product_name"), "total", x.get("total"), "installed", x.get("installed"),
          "allocated", x.get("allocated"), "linked", x.get("linked"), "unlinked", x.get("unlinked"), "expired", x.get("expired"), "expiring", x.get("expiring"))).toList());
    });

    r.get("/export", read, (req, res) -> {
      List<Object> params = new ArrayList<>();
      List<Map<String, Object>> rows = Db.q(SELECT + " WHERE " + filters(req, params) + " ORDER BY p.name NULLS LAST, st.code NULLS LAST, s.org_unit_name, s.license_account", params.toArray())
          .rows().stream().map(x -> toApi(x, req.user)).toList();
      boolean full = isCentralAdmin(req.user);
      List<String> sens = List.of("IP Address", "E-Mail", "ผู้ใช้งาน", "ตำแหน่ง", "โทรศัพท์");
      Object[][] cols = {{"ลำดับ", 7}, {"จังหวัด", 16}, {"รหัสอาคาร", 10}, {"หน่วยงาน", 34}, {"ประเภทรายการ", 26}, {"ยี่ห้อ", 10}, {"รุ่น", 24}, {"Sticker No.", 13},
          {"เลขครุภัณฑ์ในระบบ", 16}, {"ประเภทเครื่อง", 10}, {"IP Address", 15}, {"E-Mail", 30}, {"ผู้ใช้งาน", 24}, {"ตำแหน่ง", 28}, {"โทรศัพท์", 13},
          {"วันที่ติดตั้ง", 12}, {"วันที่สิ้นสุด", 12}, {"สถานะ", 18}, {"ผลการจับคู่", 40}, {"หมายเหตุ", 30}};
      boolean[] keep = new boolean[cols.length];
      for (int i = 0; i < cols.length; i++) keep[i] = full || !sens.contains((String) cols[i][0]);
      byte[] buf;
      try (XSSFWorkbook wb = new XSSFWorkbook(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
        XSSFSheet ws = wb.createSheet("ซอฟต์แวร์");
        ws.createFreezePane(0, 1);
        XSSFCellStyle bold = wb.createCellStyle(); XSSFFont bf = wb.createFont(); bf.setBold(true); bold.setFont(bf);
        XSSFRow hr = ws.createRow(0);
        int ci = 0;
        for (int i = 0; i < cols.length; i++) if (keep[i]) { hr.createCell(ci).setCellValue((String) cols[i][0]); hr.getCell(ci).setCellStyle(bold); ws.setColumnWidth(ci, (Integer) cols[i][1] * 256); ci++; }
        int n = 1;
        for (Map<String, Object> x : rows) {
          Object[] v = {n, Js.or(x.get("provinceName"), ""), Js.or(x.get("siteCode"), ""), x.get("orgUnitName"), x.get("category"), x.get("vendor"), x.get("productName"), x.get("stickerNo"),
              Js.or(x.get("assetTag"), ""), Js.or(x.get("typeCode"), ""), x.get("ipAddress"), x.get("licenseAccount"), x.get("userName"), x.get("userPosition"), x.get("phone"),
              Js.or(x.get("installedOn"), ""), Js.or(x.get("expiresOn"), ""), SW_STATUS.getOrDefault(Js.string(x.get("status")), Js.string(x.get("status"))), x.get("matchNote"), x.get("note")};
          XSSFRow xr = ws.createRow(n++);
          int cj = 0;
          for (int j = 0; j < v.length; j++) if (keep[j]) { Assets.setCell(xr, cj, v[j]); cj++; }
        }
        ws.setAutoFilter(new CellRangeAddress(0, 0, 0, ci - 1));
        wb.write(out);
        buf = out.toByteArray();
      }
      audit(req, o("action", "EXPORT", "entity", "SoftwareLicense", "target", rows.size() + " รายการ", "detail", o("query", req.query, "sensitiveColumns", full)));
      res.set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.set("Content-Disposition", "attachment; filename=\"software-" + Json.ISO.format(Instant.now()).substring(0, 10) + ".xlsx\"");
      res.send(buf);
    });

    r.post("/import", write, central, upload, (req, res) -> {
      if (req.file == null) throw ApiError.bad("VALIDATION_ERROR", "ไม่พบไฟล์");
      byte[] fb = req.file.buffer();
      if (!(fb.length > 1 && fb[0] == 0x50 && fb[1] == 0x4b)) throw ApiError.bad("VALIDATION_ERROR", "ต้องเป็นไฟล์ .xlsx");
      boolean dryRun = "true".equals(req.q("dryRun")) || "true".equals(req.b("dryRun"));
      Read rd;
      try (XSSFWorkbook wb = new XSSFWorkbook(new ByteArrayInputStream(fb))) { rd = readWorkbook(wb); } catch (ApiError e) { throw e; } catch (Exception e) { throw ApiError.bad("VALIDATION_ERROR", "อ่านไฟล์ Excel ไม่ได้"); }
      List<Map<String, Object>> rows = rd.rows();
      if (rd.sheets().isEmpty()) throw ApiError.bad("TEMPLATE_INVALID", "ไม่พบหัวตารางซอฟต์แวร์ (ต้องมีคอลัมน์ ยี่ห้อ/รุ่น และ Sticker No. หรือ E-Mail)");
      if (rows.isEmpty()) throw ApiError.bad("VALIDATION_ERROR", "ไม่มีรายการในไฟล์");
      if (rows.size() > MAX_ROWS) throw ApiError.bad("TOO_MANY_ROWS", "นำเข้าได้ครั้งละไม่เกิน " + String.format("%,d", MAX_ROWS) + " แถว");
      Map<String, Object> summary = Db.tx(c -> {
        Ctx ctx = loadMatchContext(c);
        Map<String, Object> sum = new LinkedHashMap<>(o("rows", rows.size(), "sheets", rd.sheets(), "created", 0, "updated", 0, "installed", 0, "allocated", 0, "linked", 0,
            "unlinked", 0, "ipDiffers", 0, "ignoredColumns", rd.ignoredColumns(), "productFixed", 0));
        List<Map<String, Object>> errors = new ArrayList<>(), unmatched = new ArrayList<>();
        sum.put("errors", errors); sum.put("unmatched", unmatched);
        java.util.function.BiConsumer<String, Integer> inc = (k, d) -> sum.put(k, ((Number) sum.getOrDefault(k, 0)).intValue() + d);
        Set<String> seen = new HashSet<>();
        for (Map<String, Object> row : rows) {
          String where = row.get("sheet") + " แถว " + row.get("rowNo");
          java.util.function.Consumer<String> err = m -> errors.add(o("row", where, "message", m));
          String vendor = Js.string(row.get("vendor")), product = Js.string(row.get("product")), sticker = Js.string(row.get("sticker")), account = Js.string(row.get("account"));
          if (vendor.isEmpty() && product.isEmpty()) { err.accept("ไม่มียี่ห้อ/รุ่นซอฟต์แวร์"); continue; }
          String installedOn = parseThaiDate(row.get("installedRaw"));
          if (UNREADABLE.equals(installedOn)) { err.accept("วันที่ติดตั้ง \"" + clean(row.get("installedRaw")) + "\" อ่านไม่ได้"); continue; }
          String expiresOn = parseThaiDate(row.get("expiresRaw"));
          if (UNREADABLE.equals(expiresOn)) { err.accept("วันที่สิ้นสุด \"" + clean(row.get("expiresRaw")) + "\" อ่านไม่ได้"); continue; }
          String key = keyOf(row);
          if (seen.contains(key)) { err.accept("ซ้ำกับแถวก่อนหน้า (บัญชี " + (account.isEmpty() ? "–" : account) + " เครื่อง " + (sticker.isEmpty() ? "–" : sticker) + ")"); continue; }
          seen.add(key);
          if (!product.equals(row.get("productRaw"))) inc.accept("productFixed", 1);
          Match m = matchEquipment(ctx, sticker, Js.string(row.get("ip")), Js.string(row.get("assetTag")));
          Object[] place = resolvePlace(ctx, row, m.eq());
          if (!inScope(req.user, place[1])) { err.accept("อยู่นอกจังหวัดที่คุณดูแล"); continue; }
          List<String> notes = new ArrayList<>(List.of(m.note()));
          String rip = Js.string(row.get("ip"));
          if (m.eq() != null && !rip.isEmpty() && Js.truthy(m.eq().get("ip")) && !m.eq().s("ip").equals(rip)) { notes.add("IP ในทะเบียนซอฟต์แวร์ " + rip + " ต่างจาก IP ของเครื่อง " + m.eq().s("ip")); inc.accept("ipDiffers", 1); }
          String st = Js.string(row.get("status"));
          String status = STATUS_BY_TEXT.containsKey(st) ? STATUS_BY_TEXT.get(st) : STATUS_BY_TEXT.containsKey(st.toUpperCase()) ? STATUS_BY_TEXT.get(st.toUpperCase())
              : (!sticker.isEmpty() || installedOn != null ? "INSTALLED" : "ALLOCATED");
          inc.accept(status.equals("INSTALLED") ? "installed" : "allocated", status.equals("REMOVED") ? 0 : 1);
          if (m.eq() != null) inc.accept("linked", 1);
          else if (!sticker.isEmpty()) { inc.accept("unlinked", 1); if (unmatched.size() < 300) unmatched.add(o("row", where, "stickerNo", sticker, "orgUnitName", row.get("org"), "reason", m.note())); }
          if (!account.isEmpty() && c.query("SELECT 1 FROM software_licenses WHERE uniq_key=$1", key).rowCount() == 0) {
            List<Row> ex = c.query("SELECT license_id, sticker_no FROM software_licenses WHERE lower(vendor)=lower($1) AND lower(product_name)=lower($2) AND lower(license_account)=lower($3)",
                vendor, product, account).rows();
            if (ex.size() == 1) {
              if (Js.truthy(ex.get(0).get("sticker_no")) && !ex.get(0).s("sticker_no").equals(sticker)) inc.accept("moved", 1);
              if (!Js.truthy(ex.get(0).get("sticker_no")) && !sticker.isEmpty()) inc.accept("nowInstalled", 1);
              if (!dryRun) c.query("UPDATE software_licenses SET uniq_key=$2, sticker_no=$3::varchar, equipment_id = CASE WHEN sticker_no = $3::varchar THEN equipment_id ELSE NULL END WHERE license_id=$1",
                  ex.get(0).get("license_id"), key, Js.slice(sticker, 60));
            }
          }
          if (dryRun) continue;
          List<String> nn = notes.stream().filter(x -> x != null && !x.isEmpty()).toList();
          Row x = c.query("""
              INSERT INTO software_licenses (uniq_key, vendor, product_name, category, license_account, sticker_no, equipment_id, site_id,
                  province_id, org_unit_name, ip_address, user_name, user_position, phone, installed_on, status, match_note, note, created_by, updated_by, expires_on)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$19,$20)
                ON CONFLICT (uniq_key) DO UPDATE SET
                  equipment_id = CASE WHEN EXCLUDED.equipment_id IS NOT NULL THEN EXCLUDED.equipment_id
                    WHEN software_licenses.sticker_no = EXCLUDED.sticker_no THEN software_licenses.equipment_id END,
                  site_id = CASE WHEN EXCLUDED.equipment_id IS NULL AND software_licenses.equipment_id IS NOT NULL AND software_licenses.sticker_no = EXCLUDED.sticker_no
                    THEN software_licenses.site_id ELSE coalesce(EXCLUDED.site_id, software_licenses.site_id) END,
                  province_id = CASE WHEN EXCLUDED.equipment_id IS NULL AND software_licenses.equipment_id IS NOT NULL AND software_licenses.sticker_no = EXCLUDED.sticker_no
                    THEN software_licenses.province_id ELSE coalesce(EXCLUDED.province_id, software_licenses.province_id) END,
                  match_note = CASE WHEN EXCLUDED.equipment_id IS NULL AND software_licenses.equipment_id IS NOT NULL AND software_licenses.sticker_no = EXCLUDED.sticker_no
                    THEN software_licenses.match_note ELSE EXCLUDED.match_note END,
                  category = coalesce(nullif(EXCLUDED.category, ''), software_licenses.category),
                  org_unit_name = coalesce(nullif(EXCLUDED.org_unit_name, ''), software_licenses.org_unit_name),
                  ip_address = coalesce(nullif(EXCLUDED.ip_address, ''), software_licenses.ip_address),
                  user_name = coalesce(nullif(EXCLUDED.user_name, ''), software_licenses.user_name),
                  user_position = coalesce(nullif(EXCLUDED.user_position, ''), software_licenses.user_position),
                  phone = coalesce(nullif(EXCLUDED.phone, ''), software_licenses.phone),
                  note = coalesce(nullif(EXCLUDED.note, ''), software_licenses.note),
                  installed_on = coalesce(EXCLUDED.installed_on, software_licenses.installed_on),
                  expires_on = coalesce(EXCLUDED.expires_on, software_licenses.expires_on),
                  status = EXCLUDED.status, updated_by = EXCLUDED.updated_by, updated_at = now()
                RETURNING (xmax = 0) AS inserted""",
              key, Js.slice(vendor, 100), Js.slice(product, 200), Js.slice(Js.string(row.get("category")), 200), Js.slice(account, 255), Js.slice(sticker, 60),
              m.eq() == null ? null : m.eq().get("equipment_id"), place[0], place[1], Js.slice(Js.string(row.get("org")), 255), Js.slice(rip, 64),
              Js.slice(Js.string(row.get("user")), 200), Js.slice(Js.string(row.get("position")), 200), row.get("phone"), installedOn, status, String.join(" · ", nn),
              row.get("note"), req.user.get("id"), expiresOn).first();
          inc.accept(x.bool("inserted") ? "created" : "updated", 1);
        }
        if (!dryRun) audit(c, req, o("action", "IMPORT", "entity", "SoftwareLicense", "target", Js.truthy(req.file.originalname()) ? req.file.originalname() : "software.xlsx",
            "detail", o("rows", sum.get("rows"), "created", sum.get("created"), "updated", sum.get("updated"), "linked", sum.get("linked"), "unlinked", sum.get("unlinked"),
                "errors", errors.size(), "ignoredColumns", rd.ignoredColumns())));
        return sum;
      });
      summary.put("dryRun", dryRun);
      @SuppressWarnings("unchecked") List<Object> errs = (List<Object>) summary.get("errors");
      summary.put("errors", errs.subList(0, Math.min(300, errs.size())));
      ok(req, res, summary);
    });

    r.post("/rematch", write, (req, res) -> {
      Map<String, Object> result = Db.tx(c -> {
        Ctx ctx = loadMatchContext(c);
        List<Object> params = new ArrayList<>();
        String scope = "";
        if (req.user.get("province_ids") != null) { params.add(req.user.get("province_ids")); scope = "AND province_id = ANY($1::int[])"; }
        List<Row> rows = c.query("SELECT * FROM software_licenses WHERE equipment_id IS NULL AND sticker_no <> '' " + scope, params.toArray()).rows();
        int linked = 0;
        for (Row x : rows) {
          Match m = matchEquipment(ctx, x.s("sticker_no"), x.s("ip_address"), null);
          if (m.eq() == null) {
            if (!m.note().equals(x.s("match_note"))) c.query("UPDATE software_licenses SET match_note=$2 WHERE license_id=$1", x.get("license_id"), m.note());
            continue;
          }
          Object[] place = resolvePlace(ctx, new LinkedHashMap<>(), m.eq());
          List<String> nn = new ArrayList<>();
          if (!m.note().isEmpty()) nn.add(m.note());
          if (Js.truthy(x.get("ip_address")) && Js.truthy(m.eq().get("ip")) && !m.eq().s("ip").equals(x.s("ip_address")))
            nn.add("IP ในทะเบียนซอฟต์แวร์ " + x.s("ip_address") + " ต่างจาก IP ของเครื่อง " + m.eq().s("ip"));
          c.query("UPDATE software_licenses SET equipment_id=$2, site_id=coalesce($3, site_id), province_id=coalesce($4, province_id), match_note=$5, updated_by=$6, updated_at=now() WHERE license_id=$1",
              x.get("license_id"), m.eq().get("equipment_id"), place[0], place[1], String.join(" · ", nn), req.user.get("id"));
          linked++;
        }
        if (linked > 0) audit(c, req, o("action", "UPDATE", "entity", "SoftwareLicense", "target", "rematch", "detail", o("checked", rows.size(), "linked", linked)));
        return o("checked", rows.size(), "linked", linked);
      });
      ok(req, res, result);
    });

    r.patch("/:id", write, (req, res) -> {
      Map<String, Object> b = req.bodyMap();
      Row row = Db.tx(c -> {
        Row cur = loadOne(c, req.param("id"), req.user);
        Map<String, Object> set = new LinkedHashMap<>();
        List<String> sens = List.of("userName", "userPosition", "phone", "ipAddress", "licenseAccount");
        if (!isCentralAdmin(req.user) && sens.stream().anyMatch(b::containsKey)) throw new ApiError(403, "FORBIDDEN", "แก้ชื่อผู้ถือครอง IP และบัญชี License ได้เฉพาะ Central Admin");
        for (Object[] k : new Object[][] {{"userName", "user_name", 200}, {"userPosition", "user_position", 200}, {"phone", "phone", 50}, {"ipAddress", "ip_address", 64},
            {"note", "note", 2000}, {"licenseAccount", "license_account", 255}, {"orgUnitName", "org_unit_name", 255}})
          if (b.containsKey(k[0])) set.put((String) k[1], Js.slice(s(b.get(k[0])), (Integer) k[2]));
        if (b.containsKey("installedOn")) { String d = parseThaiDate(b.get("installedOn")); if (UNREADABLE.equals(d)) throw ApiError.bad("VALIDATION_ERROR", "วันที่ติดตั้งไม่ถูกต้อง"); set.put("installed_on", d); }
        if (b.containsKey("expiresOn")) { String d = parseThaiDate(b.get("expiresOn")); if (UNREADABLE.equals(d)) throw ApiError.bad("VALIDATION_ERROR", "วันที่สิ้นสุดไม่ถูกต้อง"); set.put("expires_on", d); }
        if (b.containsKey("status")) {
          if (!SW_STATUS.containsKey(s(b.get("status")).toUpperCase())) throw ApiError.bad("VALIDATION_ERROR", "สถานะต้องเป็น " + String.join("/", SW_STATUS.keySet()));
          set.put("status", s(b.get("status")).toUpperCase());
        }
        if (b.containsKey("assetTag")) {
          String tag = s(b.get("assetTag"));
          if (tag.isEmpty()) { set.put("equipment_id", null); set.put("match_note", "ยกเลิกการผูกเครื่องโดยผู้ใช้"); }
          else {
            Row e = c.query("SELECT e.equipment_id, e.location_id, l.province_id FROM equipment e LEFT JOIN locations l ON l.location_id=e.location_id WHERE lower(e.asset_tag)=lower($1)", tag).first();
            if (e == null) throw ApiError.bad("VALIDATION_ERROR", "ไม่พบครุภัณฑ์ " + tag);
            if (!inScope(req.user, e.get("province_id"))) throw ApiError.bad("VALIDATION_ERROR", "ครุภัณฑ์ " + tag + " อยู่นอกจังหวัดที่คุณดูแล");
            Object[] place = resolvePlace(loadMatchContext(c), new LinkedHashMap<>(), e);
            set.put("equipment_id", e.get("equipment_id")); set.put("site_id", place[0] != null ? place[0] : cur.get("site_id"));
            set.put("province_id", place[1] != null ? place[1] : cur.get("province_id")); set.put("match_note", "ผูกเครื่องโดยผู้ใช้");
            if (!set.containsKey("status") && "ALLOCATED".equals(cur.get("status"))) set.put("status", "INSTALLED");
          }
        }
        List<String> keys = new ArrayList<>(set.keySet());
        if (keys.isEmpty()) throw ApiError.bad("VALIDATION_ERROR", "ไม่มีอะไรให้แก้");
        List<Object> vals = new ArrayList<>(List.of(cur.get("license_id")));
        List<String> sets = new ArrayList<>();
        for (int i = 0; i < keys.size(); i++) { sets.add(keys.get(i) + "=$" + (i + 2)); vals.add(set.get(keys.get(i))); }
        vals.add(req.user.get("id"));
        c.query("UPDATE software_licenses SET " + String.join(",", sets) + ", updated_by=$" + (keys.size() + 2) + ", updated_at=now() WHERE license_id=$1", vals.toArray());
        Map<String, Object> before = new LinkedHashMap<>();
        for (String k : keys) before.put(k, cur.get(k));
        audit(c, req, o("action", "UPDATE", "entity", "SoftwareLicense", "recordId", cur.get("license_id"), "target", cur.s("product_name") + " " + cur.s("license_account"), "before", before, "after", set));
        return loadOne(c, cur.get("license_id"), req.user);
      });
      ok(req, res, toApi(row, req.user));
    });

    r.delete("/:id", write, (req, res) -> {
      Db.tx(c -> {
        Row cur = loadOne(c, req.param("id"), req.user);
        c.query("DELETE FROM software_licenses WHERE license_id=$1", cur.get("license_id"));
        audit(c, req, o("action", "DELETE", "entity", "SoftwareLicense", "recordId", cur.get("license_id"), "target", cur.s("product_name") + " " + cur.s("license_account"),
            "before", o("sticker_no", cur.get("sticker_no"), "asset_tag", cur.get("asset_tag"), "user_name", cur.get("user_name"))));
        return null;
      });
      ok(req, res, o("deleted", true));
    });
    return r;
  }
}
