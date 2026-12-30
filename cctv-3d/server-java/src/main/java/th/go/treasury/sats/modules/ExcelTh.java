package th.go.treasury.sats.modules;

import static th.go.treasury.sats.core.Json.o;

import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.apache.poi.ss.usermodel.ClientAnchor;
import org.apache.poi.ss.usermodel.Comment;
import org.apache.poi.ss.usermodel.DataValidationHelper;
import org.apache.poi.ss.usermodel.Drawing;
import org.apache.poi.ss.usermodel.FillPatternType;
import org.apache.poi.ss.usermodel.Sheet;
import org.apache.poi.ss.usermodel.VerticalAlignment;
import org.apache.poi.ss.util.CellRangeAddress;
import org.apache.poi.ss.util.CellRangeAddressList;
import org.apache.poi.ss.util.CellReference;
import org.apache.poi.xssf.usermodel.XSSFCell;
import org.apache.poi.xssf.usermodel.XSSFCellStyle;
import org.apache.poi.xssf.usermodel.XSSFColor;
import org.apache.poi.xssf.usermodel.XSSFFont;
import org.apache.poi.xssf.usermodel.XSSFRichTextString;
import org.apache.poi.xssf.usermodel.XSSFRow;
import org.apache.poi.xssf.usermodel.XSSFSheet;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import th.go.treasury.sats.core.Db;
import th.go.treasury.sats.core.Js;
import th.go.treasury.sats.core.Row;
import th.go.treasury.sats.core.Xlsx;

/**
 * แบบฟอร์ม Excel ภาษาไทยสำหรับอัปโหลดครุภัณฑ์ — แปลงจาก src/excel-th.js
 *   ระบุอาคารด้วยรหัสอาคารในผัง 3 มิติ และตำแหน่งด้วย โซน/จุด (เช่น 1A2 / 5) ไม่ต้องรู้รหัสสถานที่
 *   ช่องว่าง = ใช้ค่าเดิมของรายการที่มีอยู่แล้ว · แปลงเป็นแถวมาตรฐานแล้วส่งเข้า runImport ตัวเดิม
 */
public final class ExcelTh {
  private ExcelTh() {}
  /** คอลัมน์: [หัวคอลัมน์, คีย์, ความกว้าง, คำอธิบาย] คีย์ขึ้นต้นด้วย _ = แสดงอย่างเดียว ไม่นำเข้า */
  public static final String[][] TH_COLS = {
      {"จังหวัด", "_province", "14", "แสดงอย่างเดียว"},
      {"รหัสอาคาร", "site", "11", "บังคับ · รหัสอาคารในผัง 3 มิติ เช่น KBI, KKN-2 (ดูชีต \"อาคาร\")"},
      {"อาคาร", "_building", "36", "แสดงอย่างเดียว"},
      {"รหัสครุภัณฑ์", "asset_tag", "18", "บังคับ · ไม่ซ้ำทั้งระบบ เช่น C.6302-0310 · ตรงกับที่มีอยู่ = ปรับปรุง"},
      {"รหัสประเภท", "type_code", "9", "บังคับสำหรับรายการใหม่ · ดูชีต \"ประเภทอุปกรณ์\" เช่น C, M, U, PL"},
      {"ประเภท", "_type", "20", "แสดงอย่างเดียว"},
      {"ชื่ออุปกรณ์", "equipment_name", "30", "ว่าง = \"<ประเภท> จุด <โซน>-<จุด>\""},
      {"โซน", "zone", "7", "เช่น 1A2 (ตัวเลขแรก = ชั้น) ใช้ทำสถานที่และรหัสจุด"},
      {"จุด", "point", "6", "เลขจุดบนผัง เช่น 5 → รหัสจุด 1A2-5"},
      {"ชั้น (บนผัง)", "pos_floor", "8", "ชั้นของผังที่ใช้วาง ว่าง = ตามโซน"},
      {"IP", "ip", "15", "ไม่ซ้ำทั้งระบบ"},
      {"x (ม.)", "pos_x_m", "7", "ตำแหน่งบนผัง (เมตรจากมุมซ้ายบน) ต้องกรอกคู่กับ y"},
      {"y (ม.)", "pos_y_m", "7", ""},
      {"รหัสหน่วยงาน", "owner_org_unit_code", "12", "ต้องมีในระบบแล้ว (ดูชีต \"หน่วยงาน\")"},
      {"หน่วยงาน", "_org", "30", "แสดงอย่างเดียว"},
      {"หมายเหตุ", "description", "36", ""},
      {"สถานะการนำเข้า", "_status", "26", "ข้อความ \"ไม่ได้นำเข้า…\" = ข้ามแถวนี้ ลบข้อความออกเมื่อแก้แล้ว"},
      {"Serial Number", "serial_number", "16", ""},
      {"ยี่ห้อ", "manufacturer", "14", "ต้องมีในข้อมูลอ้างอิง › ผู้ผลิต"},
      {"รุ่น", "model", "16", ""},
      {"MAC", "mac", "17", ""},
      {"สถานะ", "lifecycle", "12", "ใช้งาน / อยู่ในคลัง / ส่งซ่อม / ปลดระวาง … รายการใหม่ว่าง = ใช้งาน"},
      {"ความสำคัญ", "criticality", "10", "ต่ำ / ปานกลาง / สูง / วิกฤต"},
      {"วันที่ซื้อ", "purchase_date", "11", "YYYY-MM-DD"},
      {"วันหมดประกัน", "warranty_end_date", "11", "YYYY-MM-DD"},
      {"ราคา (บาท)", "purchase_cost", "11", ""},
  };
  static final Map<String, String> ALIASES = Map.ofEntries(
      Map.entry("ชั้น", "pos_floor"), Map.entry("x", "pos_x_m"), Map.entry("y", "pos_y_m"), Map.entry("serial", "serial_number"), Map.entry("ผู้ผลิต", "manufacturer"),
      Map.entry("สถานะวงจรชีวิต", "lifecycle"), Map.entry("สถานะ life cycle", "lifecycle"), Map.entry("life cycle", "lifecycle"),
      Map.entry("รหัสจุด", "point_code"), Map.entry("site_code", "site"), Map.entry("asset tag", "asset_tag"));
  static final Map<String, String> LC = Map.ofEntries(
      Map.entry("ใช้งาน", "DEPLOYED"), Map.entry("ติดตั้งใช้งาน", "DEPLOYED"), Map.entry("อยู่ในคลัง", "IN_STOCK"), Map.entry("คลัง", "IN_STOCK"),
      Map.entry("ส่งซ่อม", "IN_MAINTENANCE"), Map.entry("ซ่อมบำรุง", "IN_MAINTENANCE"), Map.entry("วางแผน", "PLANNED"), Map.entry("สั่งซื้อแล้ว", "ORDERED"),
      Map.entry("รับมอบแล้ว", "RECEIVED"), Map.entry("โอนย้าย", "TRANSFERRED"), Map.entry("ปลดระวาง", "RETIRED"), Map.entry("จำหน่าย", "DISPOSED"), Map.entry("จำหน่ายแล้ว", "DISPOSED"));
  static final Map<String, String> LC_TH = new LinkedHashMap<>();
  static {
    LC_TH.put("DEPLOYED", "ใช้งาน"); LC_TH.put("IN_STOCK", "อยู่ในคลัง"); LC_TH.put("IN_MAINTENANCE", "ส่งซ่อม"); LC_TH.put("PLANNED", "วางแผน");
    LC_TH.put("ORDERED", "สั่งซื้อแล้ว"); LC_TH.put("RECEIVED", "รับมอบแล้ว"); LC_TH.put("TRANSFERRED", "โอนย้าย"); LC_TH.put("RETIRED", "ปลดระวาง"); LC_TH.put("DISPOSED", "จำหน่าย");
  }
  static final Map<String, String> CR = Map.of("ต่ำ", "LOW", "ปานกลาง", "MEDIUM", "สูง", "HIGH", "วิกฤต", "CRITICAL");
  static final Map<String, String> CR_TH = Map.of("LOW", "ต่ำ", "MEDIUM", "ปานกลาง", "HIGH", "สูง", "CRITICAL", "วิกฤต");
  static final Pattern ZONE = Pattern.compile("^(\\d+)([A-Z])(\\d+)$", Pattern.CASE_INSENSITIVE);
  static String norm(String h) { return String.valueOf(h == null ? "" : h).replace("*", "").replaceAll("\\s+", " ").trim().toLowerCase(); }
  static final Map<String, String> HEAD = new HashMap<>();
  static {
    for (String[] c : TH_COLS) HEAD.put(norm(c[0]), c[1]);
    for (var e : ALIASES.entrySet()) HEAD.put(norm(e.getKey()), e.getValue());
  }
  /** คีย์ของหัวคอลัมน์แบบฟอร์มไทย (รวมชื่อเรียกแทน) หรือ null */
  public static String thHeaderKey(String text) { return HEAD.get(norm(text)); }
  /** ชีตนี้เป็นแบบฟอร์มภาษาไทยหรือไม่ (มีคอลัมน์รหัสอาคารและรหัสครุภัณฑ์) คืน คอลัมน์ → คีย์ */
  public static Map<Integer, String> thHeader(Sheet ws) {
    Map<Integer, String> header = new LinkedHashMap<>();
    for (var e : Xlsx.header(ws).entrySet()) { String k = HEAD.get(norm(e.getValue())); if (k != null) header.put(e.getKey(), k); }
    return header.containsValue("site") && header.containsValue("asset_tag") ? header : null;
  }
  public record Picked(Sheet ws, Map<Integer, String> header) {}
  /** เลือกชีตที่จะนำเข้า: "อุปกรณ์" → "ครุภัณฑ์ทั้งหมด" → ชีตแรกที่เป็นแบบฟอร์ม */
  public static Picked pickThSheet(XSSFWorkbook wb) {
    for (String name : List.of("อุปกรณ์", "ครุภัณฑ์ทั้งหมด")) {
      Sheet ws = wb.getSheet(name);
      Map<Integer, String> h = ws == null ? null : thHeader(ws);
      if (h != null) return new Picked(ws, h);
    }
    for (Sheet ws : wb) { Map<Integer, String> h = thHeader(ws); if (h != null) return new Picked(ws, h); }
    return null;
  }

  public record Converted(List<Map<String, Object>> rows, List<Map<String, Object>> locSheet, List<Map<String, Object>> preErrors, int skipped) {}
  static String s(Object v) { return Js.s(v); }

  /** แปลงแถวแบบฟอร์มไทย → แถวมาตรฐาน + สถานที่ที่ต้องสร้าง (โซน/ชั้น) */
  public static Converted thToRows(Sheet ws, Map<Integer, String> header, Row user) {
    List<Map<String, Object>> raw = new ArrayList<>();
    for (Xlsx.XRow xr : Xlsx.rows(ws)) {
      if (xr.n() == 1) continue;
      Map<String, Object> o = new LinkedHashMap<>();
      o.put("_row", xr.n());
      for (var e : xr.cells().entrySet()) { String k = header.get(e.getKey()); if (k != null) o.put(k, e.getValue()); }
      if (o.entrySet().stream().anyMatch(e -> !e.getKey().startsWith("_") && !"".equals(e.getValue()))) raw.add(o);
    }
    int skipped = (int) raw.stream().filter(o -> s(o.get("_status")).startsWith("ไม่ได้นำเข้า") && Js.string(o.get("_status")).matches("^ไม่ได้นำเข้า[\\s\\S]*")).count();
    List<Map<String, Object>> list = raw.stream().filter(o -> !Js.string(o.get("_status")).startsWith("ไม่ได้นำเข้า")).toList();
    List<String> codes = list.stream().map(o -> Js.string(o.get("site"))).filter(x -> !x.isEmpty()).map(String::toUpperCase).distinct().toList();
    Map<String, Row> sites = new HashMap<>();
    for (Row x : Db.q("""
        SELECT s.id, upper(s.code) AS code, s.province_id, p.name AS province,
          (SELECT l.location_code FROM locations l WHERE l.site_id=s.id ORDER BY (l.location_type='BUILDING') DESC, l.location_code LIMIT 1) AS loc
        FROM sites s JOIN provinces p ON p.id=s.province_id WHERE upper(s.code) = ANY($1) AND NOT s.archived""", codes).rows()) sites.put(x.s("code"), x);
    List<String> tags = list.stream().map(o -> Js.string(o.get("asset_tag"))).filter(x -> !x.isEmpty()).map(String::toLowerCase).toList();
    Map<String, Row> existing = new HashMap<>();
    for (Row x : Db.q("""
        SELECT lower(e.asset_tag) AS k, e.*, t.type_code, t.type_name, m.manufacturer_name,
          (SELECT location_code FROM locations WHERE location_id=e.location_id) AS location_code
        FROM equipment e JOIN equipment_types t USING (equipment_type_id) LEFT JOIN manufacturers m USING (manufacturer_id)
        WHERE lower(e.asset_tag) = ANY($1)""", tags).rows()) existing.put(x.s("k"), x);
    Map<String, String> types = new HashMap<>();
    for (Row x : Db.q("SELECT upper(type_code) AS k, type_name FROM equipment_types").rows()) types.put(x.s("k"), x.s("type_name"));
    List<Map<String, Object>> locSheet = new ArrayList<>(), preErrors = new ArrayList<>(), rows = new ArrayList<>();
    Set<String> madeLoc = new HashSet<>();
    java.util.function.Consumer<Map<String, Object>> addLoc = l -> {
      String code = Js.string(l.get("location_code")).toLowerCase();
      if (madeLoc.add(code)) { Map<String, Object> m = new LinkedHashMap<>(o("_row", 0, "_sheet", "auto")); m.putAll(l); locSheet.add(m); }
    };
    for (Map<String, Object> o : list) {
      java.util.function.Consumer<String> err = m -> preErrors.add(o("row", o.get("_row"), "assetTag", Js.truthy(o.get("asset_tag")) ? o.get("asset_tag") : null,
          "errors", List.of(o("field", "site", "message", m))));
      Row ex = existing.get(Js.string(o.get("asset_tag")).toLowerCase());
      String siteCode = Js.string(o.get("site"));
      Row site = siteCode.isEmpty() ? null : sites.get(siteCode.toUpperCase());
      if (siteCode.isEmpty()) { err.accept("ต้องกรอกรหัสอาคาร"); continue; }
      if (site == null || (user.get("province_ids") != null && !V1Util.inScope(user, site.get("province_id")))) { err.accept("ไม่พบอาคาร " + siteCode + " หรือไม่มีสิทธิ์"); continue; }
      Map<String, Object> r = new LinkedHashMap<>();
      r.put("_row", o.get("_row"));
      for (String k : List.of("asset_tag", "type_code", "equipment_name", "ip", "mac", "serial_number", "manufacturer", "model", "description",
          "owner_org_unit_code", "purchase_date", "warranty_end_date", "purchase_cost", "pos_floor", "pos_x_m", "pos_y_m"))
        r.put(k, o.get(k) == null ? "" : o.get(k));
      r.put("type_code", (Js.truthy(r.get("type_code")) ? Js.string(r.get("type_code")) : ex != null ? ex.s("type_code") : "").toUpperCase());
      String zone = Js.string(o.get("zone")).toUpperCase();
      Integer floorOfZone = null;
      String sc = site.s("code");
      if (!zone.isEmpty()) {
        Matcher zm = ZONE.matcher(zone);
        if (!zm.find()) { err.accept("โซน \"" + Js.string(o.get("zone")) + "\" ต้องเป็นรูปแบบ <ชั้น><อักษร><เลข> เช่น 1A2"); continue; }
        floorOfZone = Integer.parseInt(zm.group(1));
        String parent = site.str("loc");
        if (parent == null) addLoc.accept(o("location_code", sc + "-B1", "location_name", "อาคาร " + sc, "location_type", "BUILDING", "province", site.get("province"), "site_code", sc));
        String bld = parent != null ? parent : sc + "-B1";
        addLoc.accept(o("location_code", sc + "-F" + floorOfZone, "location_name", "ชั้น " + floorOfZone, "location_type", "FLOOR", "parent_code", bld));
        addLoc.accept(o("location_code", sc + "-" + zone, "location_name", "โซน " + zone, "location_type", "ROOM", "parent_code", sc + "-F" + floorOfZone));
        r.put("location_code", sc + "-" + zone);
      } else if (ex == null) {
        if (site.str("loc") == null) addLoc.accept(o("location_code", sc + "-B1", "location_name", "อาคาร " + sc, "location_type", "BUILDING", "province", site.get("province"), "site_code", sc));
        r.put("location_code", site.str("loc") != null ? site.str("loc") : sc + "-B1");
      } else r.put("location_code", "");
      r.put("point_code", Js.truthy(o.get("point_code")) ? o.get("point_code") : (!zone.isEmpty() && Js.truthy(o.get("point")) ? zone + "-" + Js.string(o.get("point")) : ""));
      if ((Js.truthy(r.get("pos_x_m")) || Js.truthy(r.get("pos_y_m"))) && !Js.truthy(r.get("pos_floor"))) r.put("pos_floor", floorOfZone != null ? String.valueOf(floorOfZone) : "");
      String lc = s(o.get("lifecycle"));
      r.put("lifecycle_status", !lc.isEmpty() ? LC.getOrDefault(lc, lc.toUpperCase()) : (ex != null ? "" : "DEPLOYED"));
      String cr = s(o.get("criticality"));
      r.put("criticality", !cr.isEmpty() ? CR.getOrDefault(cr, cr.toUpperCase()) : "");
      if (ex != null) {
        Map<String, Object> keep = new LinkedHashMap<>();
        keep.put("equipment_name", ex.get("equipment_name")); keep.put("serial_number", ex.get("serial_number")); keep.put("manufacturer", ex.get("manufacturer_name"));
        keep.put("model", ex.get("model")); keep.put("description", ex.get("description")); keep.put("criticality", ex.get("criticality"));
        keep.put("purchase_date", V1Util.day(ex.get("purchase_date"))); keep.put("warranty_end_date", V1Util.day(ex.get("warranty_end_date")));
        keep.put("purchase_cost", ex.get("purchase_cost")); keep.put("point_code", ex.get("point_code"));
        for (var e : keep.entrySet()) if ("".equals(r.get(e.getKey())) && e.getValue() != null) r.put(e.getKey(), Js.string(e.getValue()));
        if ("".equals(r.get("pos_x_m")) && "".equals(r.get("pos_y_m")) && ex.get("pos_floor") != null) {
          r.put("pos_floor", ex.s("pos_floor")); r.put("pos_x_m", ex.s("pos_x_m")); r.put("pos_y_m", ex.s("pos_y_m"));
        }
      }
      if (!Js.truthy(r.get("equipment_name"))) {
        String tc = Js.string(r.get("type_code"));
        r.put("equipment_name", types.getOrDefault(tc, tc) + (Js.truthy(r.get("point_code")) ? " จุด " + Js.string(r.get("point_code")) : ""));
      }
      if (!Js.truthy(r.get("criticality"))) r.put("criticality", "MEDIUM");
      rows.add(r);
    }
    return new Converted(rows, locSheet, preErrors, skipped);
  }

  // ------------------------------------------------------------------ สร้างไฟล์แบบฟอร์ม
  static XSSFColor rgb(int r, int g, int b) { return new XSSFColor(new byte[] {(byte) r, (byte) g, (byte) b}, null); }

  /** สร้างไฟล์แบบฟอร์ม (data = แถวครุภัณฑ์ปัจจุบันสำหรับส่งออกแก้ไข, null = แบบฟอร์มเปล่าพร้อมตัวอย่าง) */
  public static byte[] buildThWorkbook(Row user, List<Map<String, Object>> data) throws Exception {
    List<Object> params = new ArrayList<>();
    if (user.get("province_ids") != null) params.add(user.get("province_ids"));
    List<Row> sites = Db.q("SELECT s.code, s.name, p.name AS province FROM sites s JOIN provinces p ON p.id=s.province_id WHERE NOT s.archived "
        + (user.get("province_ids") != null ? "AND s.province_id = ANY($1) " : "") + "ORDER BY p.sort_order, s.code", params.toArray()).rows();
    List<Row> types = Db.q("SELECT type_code, type_name FROM equipment_types WHERE is_active ORDER BY type_code").rows();
    List<Row> orgs = Db.q("SELECT org_unit_code, org_unit_name FROM org_units WHERE is_active ORDER BY org_unit_code").rows();
    try (XSSFWorkbook wb = new XSSFWorkbook(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
      XSSFSheet help = wb.createSheet("วิธีใช้");
      help.setTabColor(rgb(0x1f, 0x06, 0x85));
      help.setColumnWidth(0, 22 * 256);
      help.setColumnWidth(1, 100 * 256);
      List<String[]> lines = new ArrayList<>(List.of(
          new String[] {"แบบฟอร์มอัปโหลดครุภัณฑ์", ""}, new String[] {"", ""},
          new String[] {"ขั้นตอน", "1) กรอกรายการในชีต \"อุปกรณ์\" หนึ่งแถวต่อหนึ่งชิ้น (ดูตัวอย่างในชีต \"ตัวอย่าง\")"},
          new String[] {"", "2) ทะเบียนครุภัณฑ์ › IMPORT EXCEL › เลือกไฟล์ › ติ๊ก \"ตรวจอย่างเดียว\" ก่อน เพื่อดูข้อผิดพลาดรายแถว"},
          new String[] {"", "3) ตรวจผ่านแล้วเอาเครื่องหมายออกแล้วกดอีกครั้งเพื่อบันทึก (ผิดแถวเดียว ระบบไม่บันทึกอะไรเลย)"},
          new String[] {"หัวคอลัมน์สีส้ม", "บังคับกรอก"}, new String[] {"หัวคอลัมน์สีเทา", "แสดงอย่างเดียว ระบบไม่นำเข้า (เว้นว่างได้)"},
          new String[] {"รายการที่มีอยู่แล้ว", "รหัสครุภัณฑ์ตรงกับในระบบ = ปรับปรุง · ช่องว่าง = ใช้ค่าเดิม แก้เฉพาะช่องที่กรอก"},
          new String[] {"ตำแหน่งบนผัง", "กรอก โซน + จุด (เช่น 1A2 / 5) ระบบสร้างสถานที่ \"โซน 1A2\" และรหัสจุด 1A2-5 ให้ · กรอก x, y (เมตร) เพื่อวางบนผัง 3 มิติ"},
          new String[] {"", "ไม่ทราบ x, y: เว้นว่าง แล้วแจ้งย้ายตำแหน่งจากผัง 3 มิติภายหลัง (คลิกจุด › ย้าย › เลือกบนผัง)"},
          new String[] {"ไฟล์ที่ส่งออก", "ปุ่ม \"ส่งออกแบบฟอร์ม\" ให้ไฟล์รูปแบบเดียวกันพร้อมข้อมูลปัจจุบัน แก้แล้วอัปโหลดกลับได้ทันที"},
          new String[] {"ข้อห้าม", "ห้ามใส่รหัสผ่านอุปกรณ์ในไฟล์ · ไม่เกิน 20,000 แถวต่อไฟล์"},
          new String[] {"", ""}, new String[] {"คอลัมน์", "คำอธิบาย"}));
      for (String[] c : TH_COLS) lines.add(new String[] {c[0], c[3]});
      XSSFCellStyle boldCol = wb.createCellStyle(); XSSFFont bf = wb.createFont(); bf.setBold(true); boldCol.setFont(bf);
      XSSFCellStyle titleSt = wb.createCellStyle(); XSSFFont tf = wb.createFont(); tf.setBold(true); tf.setFontHeightInPoints((short) 16); tf.setColor(rgb(0x1f, 0x06, 0x85)); titleSt.setFont(tf);
      for (int i = 0; i < lines.size(); i++) {
        XSSFRow r = help.createRow(i);
        r.createCell(0).setCellValue(lines.get(i)[0]);
        r.createCell(1).setCellValue(lines.get(i)[1]);
        r.getCell(0).setCellStyle(i == 0 ? titleSt : boldCol);
        if (i == 13) r.getCell(1).setCellStyle(boldCol);
      }
      XSSFCellStyle head = style(wb, rgb(0x1f, 0x06, 0x85)), req = style(wb, rgb(0xb4, 0x53, 0x09)), ro = style(wb, rgb(0x6b, 0x72, 0x80));
      java.util.function.BiFunction<String, String[][], XSSFSheet> sheet = (name, cols) -> {
        XSSFSheet ws = wb.createSheet(name);
        ws.createFreezePane(0, 1);
        XSSFRow hr = ws.createRow(0);
        Drawing<?> dr = ws.createDrawingPatriarch();
        for (int i = 0; i < cols.length; i++) {
          XSSFCell c = hr.createCell(i);
          c.setCellValue(cols[i][0]);
          String k = cols[i][1];
          c.setCellStyle(List.of("site", "asset_tag", "type_code").contains(k) ? req : k.startsWith("_") ? ro : head);
          ws.setColumnWidth(i, Integer.parseInt(cols[i][2]) * 256);
          if (cols[i].length > 3 && !cols[i][3].isEmpty()) {
            ClientAnchor a = wb.getCreationHelper().createClientAnchor();
            a.setCol1(i); a.setCol2(i + 3); a.setRow1(0); a.setRow2(4);
            Comment cm = dr.createCellComment(a);
            cm.setString(new XSSFRichTextString(cols[i][3]));
            c.setCellComment(cm);
          }
        }
        ws.setAutoFilter(new CellRangeAddress(0, 0, 0, cols.length - 1));
        return ws;
      };
      java.util.function.BiConsumer<XSSFSheet, List<Object[]>> fill = (ws, rows) -> {
        int n = 1;
        for (Object[] r : rows) {
          XSSFRow xr = ws.createRow(n++);
          for (int i = 0; i < r.length; i++) {
            Object v = r[i];
            if (v == null) continue;
            if ("".equals(v)) { xr.createCell(i).setCellValue(""); continue; }
            if (v instanceof Number num) xr.createCell(i).setCellValue(num.doubleValue()); else xr.createCell(i).setCellValue(Js.string(v));
          }
        }
      };
      java.util.function.Function<Map<String, Object>, Object[]> toRow = x -> { Object[] r = new Object[TH_COLS.length]; for (int i = 0; i < TH_COLS.length; i++) r[i] = x.getOrDefault(TH_COLS[i][1], ""); return r; };
      XSSFSheet main = sheet.apply("อุปกรณ์", TH_COLS);
      fill.accept(main, (data == null ? List.<Map<String, Object>>of() : data).stream().map(toRow).toList());
      int n = Math.max(1000, (data == null ? 0 : data.size()) + 200);
      DataValidationHelper dv = main.getDataValidationHelper();
      java.util.function.BiConsumer<String, String> listFormula = (key, formula) -> {
        int ci = col(key) - 1;
        main.addValidationData(dv.createValidation(dv.createFormulaListConstraint(formula), new CellRangeAddressList(1, n - 1, ci, ci)));
      };
      listFormula.accept("site", "'อาคาร'!$A$2:$A$" + Math.max(2, sites.size() + 1));
      listFormula.accept("type_code", "'ประเภทอุปกรณ์'!$A$2:$A$" + (types.size() + 1));
      int lci = col("lifecycle") - 1, cci = col("criticality") - 1;
      main.addValidationData(dv.createValidation(dv.createExplicitListConstraint(LC_TH.values().toArray(new String[0])), new CellRangeAddressList(1, n - 1, lci, lci)));
      main.addValidationData(dv.createValidation(dv.createExplicitListConstraint(new String[] {"ต่ำ", "ปานกลาง", "สูง", "วิกฤต"}), new CellRangeAddressList(1, n - 1, cci, cci)));
      if (data == null) {
        Row ex = sites.isEmpty() ? new Row(o("code", "KBI", "name", "อาคารสำนักงานธนารักษ์พื้นที่กระบี่", "province", "กระบี่")) : sites.get(0);
        List<Map<String, Object>> sample = List.of(
            o("site", ex.get("code"), "_building", ex.get("name"), "_province", ex.get("province"), "asset_tag", "C.6801-0001", "type_code", "C", "_type", "Computer", "zone", "1A2", "point", "5", "ip", "10.0.0.15", "pos_x_m", 12.5, "pos_y_m", 8.2, "description", "ตัวอย่าง: เครื่องใหม่ จุด 1A2-5", "lifecycle", "ใช้งาน"),
            o("site", ex.get("code"), "_building", ex.get("name"), "_province", ex.get("province"), "asset_tag", "M.6801-1001", "type_code", "M", "_type", "Monitor", "zone", "1A2", "point", "5", "pos_x_m", 12.5, "pos_y_m", 8.2, "description", "ตัวอย่าง: ติดตั้งร่วมกับ C.6801-0001"),
            o("site", ex.get("code"), "_building", ex.get("name"), "_province", ex.get("province"), "asset_tag", "U.6801-2001", "type_code", "U", "_type", "UPS", "zone", "2B1", "point", "3", "description", "ตัวอย่าง: ไม่ทราบ x, y ยังไม่วางบนผัง"),
            o("site", ex.get("code"), "asset_tag", "C.6302-0310", "ip", "10.0.0.41", "description", "ตัวอย่าง: แก้เฉพาะ IP ของรายการเดิม ช่องอื่นว่าง = ค่าเดิม"));
        XSSFSheet sw = sheet.apply("ตัวอย่าง", TH_COLS);
        fill.accept(sw, sample.stream().map(toRow).toList());
      }
      fill.accept(sheet.apply("อาคาร", new String[][] {{"รหัสอาคาร", "code", "12"}, {"ชื่ออาคาร", "name", "50"}, {"จังหวัด", "province", "16"}}),
          sites.stream().map(x -> new Object[] {x.get("code"), x.get("name"), x.get("province")}).toList());
      fill.accept(sheet.apply("ประเภทอุปกรณ์", new String[][] {{"รหัสประเภท", "type_code", "12"}, {"ชื่อประเภท", "type_name", "36"}}),
          types.stream().map(x -> new Object[] {x.get("type_code"), x.get("type_name")}).toList());
      fill.accept(sheet.apply("หน่วยงาน", new String[][] {{"รหัสหน่วยงาน", "code", "14"}, {"ชื่อหน่วยงาน", "name", "60"}}),
          orgs.stream().map(x -> new Object[] {x.get("org_unit_code"), x.get("org_unit_name")}).toList());
      wb.setActiveSheet(1);
      wb.setSelectedTab(1);
      wb.write(out);
      return out.toByteArray();
    }
  }
  static int col(String k) { for (int i = 0; i < TH_COLS.length; i++) if (TH_COLS[i][1].equals(k)) return i + 1; return 0; }
  static XSSFCellStyle style(XSSFWorkbook wb, XSSFColor fill) {
    XSSFCellStyle st = wb.createCellStyle();
    XSSFFont f = wb.createFont(); f.setBold(true); f.setColor(rgb(255, 255, 255)); st.setFont(f);
    st.setFillForegroundColor(fill); st.setFillPattern(FillPatternType.SOLID_FOREGROUND);
    st.setVerticalAlignment(VerticalAlignment.CENTER); st.setWrapText(true);
    return st;
  }

  /** แถวครุภัณฑ์ปัจจุบันในรูปแบบแบบฟอร์ม */
  public static Map<String, Object> eqToThRow(Row x) {
    String zone = "", point = "";
    String pc = x.str("point_code");
    if (pc != null && pc.matches("(?i)^\\d+[A-Z]\\d+-\\d+$")) { String[] p = pc.split("-"); zone = p[0]; point = p[1]; }
    return o("_province", x.s("province_name"), "site", x.s("site_code"), "_building", x.s("site_name"), "asset_tag", x.get("asset_tag"), "type_code", x.get("type_code"),
        "_type", x.get("type_name"), "equipment_name", x.get("equipment_name"), "zone", zone, "point", point, "pos_floor", x.get("pos_floor") == null ? "" : x.get("pos_floor"),
        "ip", x.s("ip"), "pos_x_m", x.get("pos_x_m") == null ? "" : Js.num(x.get("pos_x_m")), "pos_y_m", x.get("pos_y_m") == null ? "" : Js.num(x.get("pos_y_m")),
        "owner_org_unit_code", x.s("org_unit_code"), "_org", x.s("org_unit_name"), "description", x.s("description"), "serial_number", x.s("serial_number"),
        "manufacturer", x.s("manufacturer_name"), "model", x.s("model"), "mac", x.s("mac"), "lifecycle", LC_TH.getOrDefault(x.s("lifecycle_status"), x.s("lifecycle_status")),
        "criticality", CR_TH.getOrDefault(x.s("criticality"), x.s("criticality")), "purchase_date", x.get("purchase_date") == null ? "" : V1Util.day(x.get("purchase_date")),
        "warranty_end_date", x.get("warranty_end_date") == null ? "" : V1Util.day(x.get("warranty_end_date")),
        "purchase_cost", x.get("purchase_cost") == null ? "" : Js.num(x.get("purchase_cost")));
  }
  static { CellReference.class.getName(); }
}
