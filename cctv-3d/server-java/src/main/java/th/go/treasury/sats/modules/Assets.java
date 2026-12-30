package th.go.treasury.sats.modules;

import static th.go.treasury.sats.core.Json.o;
import static th.go.treasury.sats.modules.V1Util.*;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import org.apache.poi.ss.usermodel.DataValidationHelper;
import org.apache.poi.ss.usermodel.FillPatternType;
import org.apache.poi.ss.usermodel.Sheet;
import org.apache.poi.ss.util.CellRangeAddressList;
import org.apache.poi.xssf.usermodel.XSSFCellStyle;
import org.apache.poi.xssf.usermodel.XSSFColor;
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
import th.go.treasury.sats.core.Xlsx;
import th.go.treasury.sats.web.ApiError;
import th.go.treasury.sats.web.BodyError;
import th.go.treasury.sats.web.Handler;
import th.go.treasury.sats.web.Req;
import th.go.treasury.sats.web.Router;
import th.go.treasury.sats.web.UploadError;
import th.go.treasury.sats.web.Uploads;

/**
 * Enterprise Asset & Infrastructure Management — API v1 (Equipment Registry, Reference Data, Lifecycle, Audit)
 * แปลงจาก src/assets.js · base path /api/v1 · REST/JSON · UUID · ISO 8601
 */
public final class Assets {
  private Assets() {}
  // ------------------------------------------------------------------ ค่าคงที่ของโดเมน
  public static final List<String> LIFECYCLE = List.of("PLANNED", "ORDERED", "RECEIVED", "IN_STOCK", "DEPLOYED", "IN_MAINTENANCE", "TRANSFERRED", "RETIRED", "DISPOSED");
  public static final List<String> OPERATIONAL = List.of("UNKNOWN", "ONLINE", "OFFLINE", "WARNING", "ERROR", "MAINTENANCE");
  public static final List<String> CRITICALITY = List.of("LOW", "MEDIUM", "HIGH", "CRITICAL");
  static final List<String> LOCATION_TYPES = List.of("SITE", "BUILDING", "FLOOR", "ROOM", "OTHER");
  static final List<String> CATEGORIES = List.of("IT_NETWORK", "SECURITY", "POWER", "FACILITY", "IOT", "OTHER");
  /** Transition Rule ของ Life cycle */
  public static final Map<String, List<String>> TRANSITIONS = new LinkedHashMap<>();
  static {
    TRANSITIONS.put("PLANNED", List.of("ORDERED", "RECEIVED", "RETIRED"));
    TRANSITIONS.put("ORDERED", List.of("RECEIVED", "PLANNED"));
    TRANSITIONS.put("RECEIVED", List.of("IN_STOCK", "DEPLOYED"));
    TRANSITIONS.put("IN_STOCK", List.of("DEPLOYED", "IN_MAINTENANCE", "TRANSFERRED", "RETIRED"));
    TRANSITIONS.put("DEPLOYED", List.of("IN_STOCK", "IN_MAINTENANCE", "TRANSFERRED", "RETIRED"));
    TRANSITIONS.put("IN_MAINTENANCE", List.of("DEPLOYED", "IN_STOCK", "RETIRED"));
    TRANSITIONS.put("TRANSFERRED", List.of("DEPLOYED", "IN_STOCK"));
    TRANSITIONS.put("RETIRED", List.of("DISPOSED", "IN_STOCK"));
    TRANSITIONS.put("DISPOSED", List.of());
  }
  /** สถานะที่ใช้ตอนลงทะเบียนอุปกรณ์ใหม่ได้ */
  public static final List<String> INITIAL_LIFECYCLE = List.of("PLANNED", "ORDERED", "RECEIVED", "IN_STOCK", "DEPLOYED");
  /** สถานะที่ต้องมีตำแหน่งติดตั้งก่อน */
  static final List<String> NEEDS_LOCATION = List.of("DEPLOYED");

  /** แถวจากฐานข้อมูลในรูปที่เทียบกับค่าที่ผู้ใช้ส่งมาได้ */
  static Map<String, Object> comparable(Row e) {
    Map<String, Object> m = new LinkedHashMap<>(e);
    m.put("purchase_date", day(e.get("purchase_date")));
    m.put("warranty_end_date", day(e.get("warranty_end_date")));
    m.put("pos_x_m", e.get("pos_x_m") == null ? null : Js.num(e.get("pos_x_m")));
    m.put("pos_y_m", e.get("pos_y_m") == null ? null : Js.num(e.get("pos_y_m")));
    m.put("purchase_cost", e.get("purchase_cost") == null ? null : Js.num(e.get("purchase_cost")));
    return m;
  }

  // ------------------------------------------------------------------ คิวรีอุปกรณ์
  public static final String EQ_SELECT = """
       SELECT e.*, t.type_code, t.type_name, t.category, m.manufacturer_name, l.location_code, l.location_name, l.province_id,
             o.org_unit_code, o.org_unit_name, cu.username AS created_by_name, uu.username AS updated_by_name,
             (SELECT identifier_value FROM equipment_identifiers i WHERE i.equipment_id=e.equipment_id AND i.identifier_type='IP'
                ORDER BY is_primary DESC, identifier_value LIMIT 1) AS primary_ip
        FROM equipment e
        JOIN equipment_types t ON t.equipment_type_id=e.equipment_type_id
        LEFT JOIN manufacturers m ON m.manufacturer_id=e.manufacturer_id
        LEFT JOIN locations l ON l.location_id=e.location_id
        LEFT JOIN org_units o ON o.org_unit_id=e.owner_org_unit_id
        LEFT JOIN users cu ON cu.id=e.created_by
        LEFT JOIN users uu ON uu.id=e.updated_by""";

  public static Map<String, Object> toApi(Row r) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("equipmentId", r.get("equipment_id")); m.put("assetTag", r.get("asset_tag")); m.put("equipmentName", r.get("equipment_name"));
    m.put("serialNumber", r.get("serial_number")); m.put("equipmentTypeId", r.get("equipment_type_id")); m.put("typeCode", r.get("type_code"));
    m.put("typeName", r.get("type_name")); m.put("category", r.get("category")); m.put("manufacturerId", r.get("manufacturer_id"));
    m.put("manufacturerName", r.get("manufacturer_name")); m.put("model", r.get("model")); m.put("description", r.get("description"));
    m.put("criticality", r.get("criticality")); m.put("lifecycleStatus", r.get("lifecycle_status")); m.put("operationalStatus", r.get("operational_status"));
    m.put("operationalSource", r.get("operational_source")); m.put("operationalAt", r.get("operational_at"));
    m.put("purchaseDate", day(r.get("purchase_date"))); m.put("warrantyEndDate", day(r.get("warranty_end_date")));
    m.put("purchaseCost", r.get("purchase_cost") == null ? null : Js.num(r.get("purchase_cost"))); m.put("currencyCode", r.get("currency_code"));
    m.put("locationId", r.get("location_id")); m.put("locationCode", r.get("location_code")); m.put("locationName", r.get("location_name"));
    m.put("ownerOrgUnitId", r.get("owner_org_unit_id")); m.put("ownerOrgUnitCode", r.get("org_unit_code")); m.put("ownerOrgUnitName", r.get("org_unit_name"));
    m.put("primaryIp", r.get("primary_ip")); m.put("pointCode", r.get("point_code")); m.put("posFloor", r.get("pos_floor"));
    m.put("posX", r.get("pos_x_m") == null ? null : Js.num(r.get("pos_x_m"))); m.put("posY", r.get("pos_y_m") == null ? null : Js.num(r.get("pos_y_m")));
    m.put("version", r.get("row_version")); m.put("createdAt", r.get("created_at")); m.put("updatedAt", r.get("updated_at"));
    m.put("createdBy", r.get("created_by_name")); m.put("updatedBy", r.get("updated_by_name"));
    return m;
  }

  /** โหลดอุปกรณ์ที่ผู้ใช้เห็นได้ ไม่เห็น = 404 */
  public static Row loadEquipment(Db.Q c, Row user, Object id, boolean lock) {
    String eid = uuidParam(id, "อุปกรณ์");
    if (lock) c.query("SELECT 1 FROM equipment WHERE equipment_id=$1 FOR UPDATE", eid);
    Row r = c.query(EQ_SELECT + " WHERE e.equipment_id=$1", eid).first();
    if (r == null || (user.get("province_ids") != null && !inScope(user, r.get("province_id")))) throw ApiError.notFound("อุปกรณ์");
    return r;
  }
  public static Row loadEquipment(Db.Q c, Row user, Object id) { return loadEquipment(c, user, id, false); }

  static List<Object> locationPath(Db.Q c, Object locationId) {
    if (locationId == null) return new ArrayList<>();
    return new ArrayList<>(c.query("""
        WITH RECURSIVE up AS (
          SELECT location_id, location_code, location_name, location_type, parent_location_id, 0 AS d FROM locations WHERE location_id=$1
          UNION ALL SELECT l.location_id, l.location_code, l.location_name, l.location_type, l.parent_location_id, up.d+1
            FROM locations l JOIN up ON l.location_id=up.parent_location_id WHERE up.d < 20)
        SELECT location_id, location_code, location_name, location_type FROM up ORDER BY d DESC""", locationId).rows().stream()
        .map(x -> o("locationId", x.get("location_id"), "locationCode", x.get("location_code"), "locationName", x.get("location_name"), "locationType", x.get("location_type"))).toList());
  }

  /** ตรวจว่าค่าอ้างอิงมีอยู่จริงและใช้ได้ */
  public static void checkRefs(Db.Q c, Row user, String typeId, String manufacturerId, String locationId, String orgId, List<Map<String, Object>> errors) {
    if (typeId != null) {
      Row t = c.query("SELECT is_active FROM equipment_types WHERE equipment_type_id=$1", typeId).first();
      if (t == null) err(errors, "equipmentTypeId", "ไม่พบประเภทอุปกรณ์");
      else if (!t.bool("is_active")) err(errors, "equipmentTypeId", "ประเภทอุปกรณ์นี้ถูกปิดใช้งาน");
    }
    if (manufacturerId != null) {
      if (c.query("SELECT is_active FROM manufacturers WHERE manufacturer_id=$1", manufacturerId).first() == null) err(errors, "manufacturerId", "ไม่พบผู้ผลิต");
    }
    if (orgId != null) {
      Row x = c.query("SELECT is_active FROM org_units WHERE org_unit_id=$1", orgId).first();
      if (x == null) err(errors, "ownerOrgUnitId", "ไม่พบหน่วยงาน");
      else if (!x.bool("is_active")) err(errors, "ownerOrgUnitId", "หน่วยงานนี้ถูกปิดใช้งาน");
    }
    if (locationId != null) {
      Row l = c.query("SELECT is_active, province_id FROM locations WHERE location_id=$1", locationId).first();
      if (l == null || !inScope(user, l.get("province_id"))) err(errors, "locationId", "ไม่พบสถานที่ หรือไม่มีสิทธิ์ในสถานที่นี้");
      else if (!l.bool("is_active")) err(errors, "locationId", "สถานที่นี้ถูกปิดใช้งาน");
    } else if (user.get("province_ids") != null) {
      err(errors, "locationId", "ผู้ใช้ที่ดูแลเฉพาะจังหวัดต้องระบุสถานที่");
    }
  }

  /** อ่านฟิลด์ข้อมูลหลักของอุปกรณ์จาก body (camelCase) → คอลัมน์ฐานข้อมูล (เฉพาะที่ส่งมาเมื่อ partial) */
  public static Map<String, Object> readMaster(Map<String, Object> b, List<Map<String, Object>> errors, boolean partial) {
    Map<String, Object> out = new LinkedHashMap<>();
    java.util.function.Predicate<String> has = k -> !partial || b.containsKey(k);
    if (has.test("assetTag")) out.put("asset_tag", str(errors, "assetTag", b.get("assetTag"), true, 50, CODE, "Asset Tag"));
    if (has.test("equipmentName")) out.put("equipment_name", str(errors, "equipmentName", b.get("equipmentName"), true, 255, null, "ชื่ออุปกรณ์"));
    if (has.test("equipmentTypeId")) out.put("equipment_type_id", uuidField(errors, "equipmentTypeId", b.get("equipmentTypeId"), true));
    if (has.test("serialNumber")) out.put("serial_number", str(errors, "serialNumber", b.get("serialNumber"), 100));
    if (has.test("manufacturerId")) out.put("manufacturer_id", uuidField(errors, "manufacturerId", b.get("manufacturerId"), false));
    if (has.test("model")) out.put("model", str(errors, "model", b.get("model"), 150));
    if (has.test("description")) out.put("description", Js.slice(s(b.get("description")), 4000));
    if (has.test("criticality")) out.put("criticality", oneOf(errors, "criticality", b.get("criticality"), CRITICALITY, true, "MEDIUM"));
    if (has.test("purchaseDate")) out.put("purchase_date", dateField(errors, "purchaseDate", b.get("purchaseDate")));
    if (has.test("warrantyEndDate")) out.put("warranty_end_date", dateField(errors, "warrantyEndDate", b.get("warrantyEndDate")));
    if (has.test("purchaseCost")) out.put("purchase_cost", money(errors, "purchaseCost", b.get("purchaseCost")));
    if (has.test("pointCode")) out.put("point_code", str(errors, "pointCode", b.get("pointCode"), false, 40, CODE, "รหัสจุดติดตั้ง"));
    if (has.test("posFloor") || has.test("posX") || has.test("posY")) {
      List<String> raw = List.of(s(b.get("posFloor")), s(b.get("posX")), s(b.get("posY")));
      if (raw.stream().allMatch(String::isEmpty)) { out.put("pos_floor", null); out.put("pos_x_m", null); out.put("pos_y_m", null); }
      else if (raw.stream().anyMatch(String::isEmpty)) err(errors, "posFloor", "ตำแหน่งบนผังต้องมีทั้งชั้น, x และ y");
      else {
        double f = Js.num(raw.get(0)), x = Js.num(raw.get(1)), y = Js.num(raw.get(2));
        if (!(Js.isFinite(f) && f == Math.rint(f)) || f < -20 || f > 300) err(errors, "posFloor", "ชั้นต้องเป็นจำนวนเต็ม");
        if (!(x >= 0 && x <= 5000) || !(y >= 0 && y <= 5000)) err(errors, "posX", "พิกัด x, y ต้องเป็นเมตร 0–5000");
        out.put("pos_floor", Js.isFinite(f) && f == Math.rint(f) ? (Object) (int) f : f); out.put("pos_x_m", Js.round(x * 100) / 100); out.put("pos_y_m", Js.round(y * 100) / 100);
      }
    }
    if (has.test("currencyCode")) {
      String cc = str(errors, "currencyCode", b.get("currencyCode"), false, 3, Pattern.compile("^[A-Z]{3}$", Pattern.CASE_INSENSITIVE), null);
      out.put("currency_code", (cc == null ? "THB" : cc).toUpperCase());
    }
    Object pd = out.get("purchase_date"), wd = out.get("warranty_end_date");
    if (pd != null && wd != null && Js.string(wd).compareTo(Js.string(pd)) < 0) err(errors, "warrantyEndDate", "วันสิ้นสุดประกันต้องไม่ก่อนวันที่ซื้อ");
    return out;
  }

  public static void assertUniqueTag(Db.Q c, Object tag, Object exceptId) {
    Db.Result r = c.query("SELECT equipment_id FROM equipment WHERE lower(asset_tag)=lower($1) AND ($2::uuid IS NULL OR equipment_id<>$2)", tag, exceptId);
    if (r.rowCount() > 0) throw ApiError.conflict("ASSET_TAG_DUPLICATE", "Asset Tag " + Js.string(tag) + " มีอยู่แล้ว", List.of(o("field", "assetTag", "equipmentId", r.first().get("equipment_id"))));
  }

  public static Row addIdentifier(Db.Q c, Object equipmentId, Ident n, boolean isPrimary) {
    Db.Result dup = c.query("""
        SELECT i.equipment_id, e.asset_tag FROM equipment_identifiers i JOIN equipment e USING (equipment_id)
        WHERE i.identifier_type=$1 AND lower(i.identifier_value)=lower($2) AND $1<>'OTHER'""", n.type(), n.value());
    if (dup.rowCount() > 0) throw ApiError.conflict("IDENTIFIER_DUPLICATE", n.type() + " " + n.value() + " ถูกใช้กับอุปกรณ์ " + dup.first().s("asset_tag") + " แล้ว",
        List.of(o("equipmentId", dup.first().get("equipment_id"))));
    if (isPrimary) c.query("UPDATE equipment_identifiers SET is_primary=false WHERE equipment_id=$1 AND identifier_type=$2", equipmentId, n.type());
    else if (c.query("SELECT 1 FROM equipment_identifiers WHERE equipment_id=$1 AND identifier_type=$2 AND is_primary", equipmentId, n.type()).rowCount() == 0) isPrimary = true;
    return c.query("INSERT INTO equipment_identifiers (equipment_id, identifier_type, identifier_value, is_primary) VALUES ($1,$2,$3,$4) RETURNING *",
        equipmentId, n.type(), n.value(), isPrimary).first();
  }

  public static void writeStatus(Db.Q c, Req req, Map<String, Object> eq, String domain, String newStatus, String reason, String effectiveAt, String source) {
    Object old = domain.equals("LIFECYCLE") ? eq.get("lifecycle_status") : eq.get("operational_status");
    c.query("""
        INSERT INTO equipment_status_history (equipment_id, status_domain, old_status, new_status, source, effective_at, changed_by, change_reason)
        VALUES ($1,$2,$3,$4,$5,coalesce($6::timestamptz, now()),$7,$8)""",
        eq.get("equipment_id"), domain, old, newStatus, source == null ? "MANUAL" : source, effectiveAt, req.user == null ? null : req.user.get("id"), reason == null ? "" : reason);
  }

  public static void transition(Db.Q c, Req req, Row eq, String target, String reason, String effectiveAt) {
    if (!LIFECYCLE.contains(target)) throw ApiError.bad("VALIDATION_ERROR", "targetStatus ต้องเป็น " + String.join("/", LIFECYCLE));
    List<String> allowed = TRANSITIONS.getOrDefault(eq.s("lifecycle_status"), List.of());
    if (!allowed.contains(target))
      throw ApiError.conflict("INVALID_TRANSITION", "เปลี่ยนสถานะจาก " + eq.s("lifecycle_status") + " เป็น " + target + " ไม่ได้", List.of(o("from", eq.get("lifecycle_status"), "allowed", allowed)));
    if (NEEDS_LOCATION.contains(target) && eq.get("location_id") == null) throw ApiError.bad("LOCATION_REQUIRED", "ต้องระบุสถานที่ติดตั้งก่อนเปลี่ยนเป็น " + target);
    writeStatus(c, req, eq, "LIFECYCLE", target, reason, effectiveAt, null);
    c.query("UPDATE equipment SET lifecycle_status=$2, row_version=row_version+1, updated_at=now(), updated_by=$3 WHERE equipment_id=$1", eq.get("equipment_id"), target, req.user.get("id"));
    audit(c, req, o("action", "STATUS_CHANGE", "entity", "Equipment", "recordId", eq.get("equipment_id"), "target", eq.get("asset_tag"),
        "before", o("lifecycle_status", eq.get("lifecycle_status")), "after", o("lifecycle_status", target), "detail", o("reason", reason)));
  }

  /** หมายเหตุค่าที่ไม่ได้ส่ง (undefined ใน JS) */
  public static final Object UNDEF = new Object();
  public static void transfer(Db.Q c, Req req, Row eq, Object locationId, Object orgId, Object userId, String reason) {
    Object newLoc = locationId == UNDEF ? eq.get("location_id") : locationId;
    Object newOrg = orgId == UNDEF ? eq.get("owner_org_unit_id") : orgId;
    if (newOrg == null) throw ApiError.bad("OWNER_REQUIRED", "การโอนย้ายต้องมีหน่วยงานเจ้าของ (เดิมหรือใหม่) เพื่อเก็บประวัติการมอบหมาย");
    Row cur = c.query("SELECT * FROM equipment_assignments WHERE equipment_id=$1 AND valid_to IS NULL", eq.get("equipment_id")).first();
    Object curUser = cur == null ? null : cur.get("assigned_to_user_id");
    if (userId == UNDEF) userId = curUser;
    if (Js.same(newLoc, eq.get("location_id")) && Js.same(newOrg, eq.get("owner_org_unit_id")) && Js.same(userId, curUser))
      throw ApiError.bad("NO_CHANGE", "สถานที่ หน่วยงาน และผู้รับผิดชอบเหมือนเดิม");
    c.query("UPDATE equipment_assignments SET valid_to=now() WHERE equipment_id=$1 AND valid_to IS NULL", eq.get("equipment_id"));
    c.query("INSERT INTO equipment_assignments (equipment_id, assigned_to_org_unit_id, assigned_to_user_id, location_id, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6)",
        eq.get("equipment_id"), newOrg, userId, newLoc, reason, req.user.get("id"));
    c.query("UPDATE equipment SET location_id=$2, owner_org_unit_id=$3, row_version=row_version+1, updated_at=now(), updated_by=$4 WHERE equipment_id=$1",
        eq.get("equipment_id"), newLoc, newOrg, req.user.get("id"));
    audit(c, req, o("action", "TRANSFER", "entity", "Equipment", "recordId", eq.get("equipment_id"), "target", eq.get("asset_tag"),
        "before", o("location_id", eq.get("location_id"), "owner_org_unit_id", eq.get("owner_org_unit_id"), "assigned_to_user_id", curUser),
        "after", o("location_id", newLoc, "owner_org_unit_id", newOrg, "assigned_to_user_id", userId), "detail", o("reason", reason)));
  }

  /** จังหวัด / อาคาร / ชั้น / โซน ของสถานที่ (เดินขึ้นตามลำดับชั้น) */
  static Map<String, Map<String, Object>> locContext(List<Object> ids) {
    List<Object> list = new ArrayList<>(new LinkedHashSet<>(ids.stream().filter(java.util.Objects::nonNull).toList()));
    Map<String, Map<String, Object>> out = new HashMap<>();
    if (list.isEmpty()) return out;
    List<Row> rows = Db.q("""
        WITH RECURSIVE up AS (
          SELECT l.location_id AS start, l.location_id, l.location_code, l.location_name, l.location_type, l.parent_location_id, l.site_id, 0 AS d
            FROM locations l WHERE l.location_id = ANY($1::uuid[])
          UNION ALL SELECT up.start, x.location_id, x.location_code, x.location_name, x.location_type, x.parent_location_id, x.site_id, up.d + 1
            FROM locations x JOIN up ON x.location_id=up.parent_location_id WHERE up.d < 20)
        SELECT up.*, pr.name AS province_name, st.code AS site_code FROM up
          JOIN locations s0 ON s0.location_id=up.start LEFT JOIN provinces pr ON pr.id=s0.province_id LEFT JOIN sites st ON st.id=up.site_id
        ORDER BY up.start, up.d""", list).rows();
    Map<String, List<Row>> by = new LinkedHashMap<>();
    for (Row r : rows) by.computeIfAbsent(r.s("start"), k -> new ArrayList<>()).add(r);
    for (var en : by.entrySet()) {
      List<Row> chain = en.getValue();
      Row self = chain.get(0);
      Row bld = chain.stream().filter(x -> "BUILDING".equals(x.get("location_type"))).findFirst()
          .orElse(chain.stream().filter(x -> x.get("site_id") != null).findFirst().orElse(chain.get(chain.size() - 1)));
      Row floor = chain.stream().filter(x -> "FLOOR".equals(x.get("location_type"))).findFirst().orElse(null);
      String siteCode = chain.stream().filter(x -> Js.truthy(x.get("site_code"))).map(x -> x.s("site_code")).findFirst().orElse(null);
      out.put(en.getKey(), o("provinceName", Js.truthy(self.get("province_name")) ? self.get("province_name") : null,
          "buildingName", bld.get("location_name"), "buildingCode", siteCode != null ? siteCode : bld.get("location_code"), "buildingId", bld.get("location_id"),
          "floorName", floor == null ? null : floor.get("location_name"),
          "zoneName", "ROOM".equals(self.get("location_type")) && !Js.same(self.get("location_id"), bld.get("location_id")) ? self.get("location_name") : null));
    }
    return out;
  }

  // ------------------------------------------------------------------ ค้นหา
  static final Map<String, String> SORTS = new LinkedHashMap<>();
  static {
    SORTS.put("assetTag", "e.asset_tag"); SORTS.put("equipmentName", "e.equipment_name"); SORTS.put("type", "t.type_code"); SORTS.put("location", "l.location_name");
    SORTS.put("lifecycleStatus", "e.lifecycle_status"); SORTS.put("operationalStatus", "e.operational_status");
    SORTS.put("criticality", "array_position(ARRAY['LOW','MEDIUM','HIGH','CRITICAL']::varchar[], e.criticality)");
    SORTS.put("warrantyEndDate", "e.warranty_end_date"); SORTS.put("updatedAt", "e.updated_at"); SORTS.put("createdAt", "e.created_at");
  }
  static List<String> listParam(Object v, List<String> allowed) {
    List<String> out = new ArrayList<>();
    for (String x : s(v).toUpperCase().split(",")) { String t = x.trim(); if (allowed.contains(t)) out.add(t); }
    return out;
  }
  record Search(String where, List<Object> params) {}
  static Search buildSearch(Row user, Req req) {
    List<Object> params = new ArrayList<>();
    List<String> where = new ArrayList<>(List.of(scopeSql(user, params)));
    java.util.function.Function<Object, String> p = v -> { params.add(v); return "$" + params.size(); };
    String text = Js.slice(s(req.q("q")), 100);
    if (!text.isEmpty()) {
      String like = p.apply(likeEscape(text));
      where.add("(e.asset_tag ILIKE " + like + " OR e.equipment_name ILIKE " + like + " OR e.serial_number ILIKE " + like + " OR e.model ILIKE " + like
          + " OR EXISTS (SELECT 1 FROM equipment_identifiers i WHERE i.equipment_id=e.equipment_id AND i.identifier_value ILIKE " + like + "))");
    }
    String type = s(req.q("equipmentType"));
    if (!type.isEmpty()) where.add(UUID.matcher(type).find() ? "e.equipment_type_id=" + p.apply(type) : "t.type_code=" + p.apply(type.toUpperCase()));
    String cat = s(req.q("category")).toUpperCase();
    if (!cat.isEmpty()) where.add("t.category=" + p.apply(cat));
    List<String> lc = listParam(req.q("lifecycleStatus"), LIFECYCLE);
    if (!lc.isEmpty()) where.add("e.lifecycle_status = ANY(" + p.apply(lc) + "::varchar[])");
    List<String> op = listParam(req.q("operationalStatus"), OPERATIONAL);
    if (!op.isEmpty()) where.add("e.operational_status = ANY(" + p.apply(op) + "::varchar[])");
    List<String> cr = listParam(req.q("criticality"), CRITICALITY);
    if (!cr.isEmpty()) where.add("e.criticality = ANY(" + p.apply(cr) + "::varchar[])");
    if (!s(req.q("provinceId")).isEmpty()) { double pid = Js.num(req.q("provinceId")); where.add("l.province_id=" + p.apply(Js.truthy(pid) ? pid : 0)); }
    String locId = !s(req.q("zoneId")).isEmpty() ? s(req.q("zoneId")) : !s(req.q("buildingId")).isEmpty() ? s(req.q("buildingId")) : s(req.q("locationId"));
    if (!locId.isEmpty()) {
      String loc = uuidParam(locId, "สถานที่");
      where.add("e.location_id IN (WITH RECURSIVE sub AS (SELECT location_id FROM locations WHERE location_id=" + p.apply(loc)
          + " UNION ALL SELECT l2.location_id FROM locations l2 JOIN sub ON l2.parent_location_id=sub.location_id) SELECT location_id FROM sub)");
    }
    if (!s(req.q("ownerOrgUnitId")).isEmpty()) where.add("e.owner_org_unit_id=" + p.apply(uuidParam(req.q("ownerOrgUnitId"), "หน่วยงาน")));
    double wd = Js.num(req.q("warrantyExpiringDays"));
    if (Js.isFinite(wd) && wd == Math.rint(wd) && wd > 0 && wd <= 3650)
      where.add("e.warranty_end_date BETWEEN current_date AND current_date + " + p.apply((int) wd) + "::int AND e.lifecycle_status NOT IN ('RETIRED','DISPOSED')");
    if ("true".equals(req.q("alert"))) where.add("e.operational_status IN ('OFFLINE','WARNING','ERROR') AND e.lifecycle_status NOT IN ('RETIRED','DISPOSED')");
    if (!"true".equals(req.q("includeDisposed")) && !lc.contains("DISPOSED")) where.add("e.lifecycle_status <> 'DISPOSED'");
    return new Search(String.join(" AND ", where), params);
  }

  // ------------------------------------------------------------------ Excel
  static final int MAX_IMPORT_ROWS = 20000;
  static final List<String> XLSX_COLS = List.of("asset_tag", "equipment_name", "type_code", "serial_number", "manufacturer", "model", "criticality", "lifecycle_status",
      "operational_status", "location_code", "owner_org_unit_code", "purchase_date", "warranty_end_date", "purchase_cost", "currency_code",
      "ip", "mac", "hostname", "description", "point_code", "pos_floor", "pos_x_m", "pos_y_m");

  /** ผลการนำเข้า (ทั้งกรณีตรวจไม่ผ่าน และ dry run) ส่งออกจาก transaction ด้วยข้อยกเว้นนี้ = ย้อนทุกอย่างที่ทำไป */
  static final class ImportResult extends RuntimeException {
    final Map<String, Object> result;
    ImportResult(Map<String, Object> r) { super("import-result", null, false, false); result = r; }
  }

  /** นำเข้าครุภัณฑ์ (+ หน่วยงาน/สถานที่ที่ยังไม่มี) ใน transaction เดียว ผิดแถวเดียวย้อนทั้งหมด */
  static Map<String, Object> runImport(Req req, List<Map<String, Object>> rows, List<Map<String, Object>> orgSheet, List<Map<String, Object>> locSheet,
      boolean dryRun, String fileName, boolean reassignIp) {
    try {
      return Db.tx(c -> {
        List<Map<String, Object>> refErrors = new ArrayList<>();
        int createdOrgs = 0, createdLocs = 0;
        for (Map<String, Object> og : orgSheet) {
          String code = s(og.get("org_unit_code"));
          if (code.isEmpty()) { refErrors.add(o("row", og.get("_row"), "assetTag", "OrgUnits", "errors", List.of(o("message", "org_unit_code ต้องกรอก")))); continue; }
          if (c.query("SELECT 1 FROM org_units WHERE lower(org_unit_code)=lower($1)", code).rowCount() > 0) continue;
          if (!Auth.hasPerm(req.user, "refdata.write")) { refErrors.add(o("row", og.get("_row"), "assetTag", "OrgUnits " + code, "errors", List.of(o("message", "สร้างหน่วยงานใหม่ได้เฉพาะ Central Admin")))); continue; }
          Row parent = !s(og.get("parent_code")).isEmpty() ? c.query("SELECT org_unit_id FROM org_units WHERE lower(org_unit_code)=lower($1)", s(og.get("parent_code"))).first() : null;
          if (!s(og.get("parent_code")).isEmpty() && parent == null) { refErrors.add(o("row", og.get("_row"), "assetTag", "OrgUnits " + code, "errors", List.of(o("message", "ไม่พบหน่วยงานแม่ " + Js.string(og.get("parent_code")))))); continue; }
          Row x = c.query("INSERT INTO org_units (org_unit_code, org_unit_name, parent_org_unit_id) VALUES ($1,$2,$3) RETURNING org_unit_id",
              Js.slice(code, 50), Js.slice(s(og.get("org_unit_name")).isEmpty() ? code : s(og.get("org_unit_name")), 200), parent == null ? null : parent.get("org_unit_id")).first();
          audit(c, req, o("action", "CREATE", "entity", "OrgUnit", "recordId", x.get("org_unit_id"), "target", code, "detail", o("source", "import")));
          createdOrgs++;
        }
        for (Map<String, Object> l : locSheet) {
          String code = s(l.get("location_code"));
          java.util.function.Consumer<String> e = m -> refErrors.add(o("row", l.get("_row"), "assetTag", "Locations " + code, "errors", List.of(o("message", m))));
          if (code.isEmpty()) { e.accept("location_code ต้องกรอก"); continue; }
          if (c.query("SELECT 1 FROM locations WHERE lower(location_code)=lower($1)", code).rowCount() > 0) continue;
          String type = s(l.get("location_type")).toUpperCase();
          if (type.isEmpty()) type = "OTHER";
          if (!LOCATION_TYPES.contains(type)) { e.accept("location_type " + type + " ไม่ถูกต้อง"); continue; }
          Row parent = null, site = null;
          Object province = null;
          if (!s(l.get("parent_code")).isEmpty()) {
            parent = c.query("SELECT location_id, province_id FROM locations WHERE lower(location_code)=lower($1)", s(l.get("parent_code"))).first();
            if (parent == null) { e.accept("ไม่พบสถานที่แม่ " + Js.string(l.get("parent_code")) + " (เรียงแถวแม่ไว้ก่อนลูก)"); continue; }
            province = parent.get("province_id");
          } else if (!s(l.get("province")).isEmpty()) {
            Row pr = c.query("SELECT id FROM provinces WHERE name=$1 OR id::text=$1", s(l.get("province"))).first();
            province = pr == null ? null : pr.get("id");
            if (province == null) { e.accept("ไม่พบจังหวัด " + Js.string(l.get("province"))); continue; }
          }
          if (!inScope(req.user, province)) { e.accept("ไม่มีสิทธิ์ในจังหวัดนี้"); continue; }
          if (!s(l.get("site_code")).isEmpty()) {
            site = c.query("SELECT id FROM sites WHERE lower(code)=lower($1) AND NOT archived", s(l.get("site_code"))).first();
            if (site == null) { e.accept("ไม่พบไซต์ผัง 3 มิติ " + Js.string(l.get("site_code")) + " — สร้างไซต์ก่อน หรือเว้นว่าง"); continue; }
          }
          Row x = c.query("""
              INSERT INTO locations (location_code, location_name, location_type, parent_location_id, province_id, site_id, address)
              VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING location_id""",
              Js.slice(code, 50), Js.slice(s(l.get("location_name")).isEmpty() ? code : s(l.get("location_name")), 200), type,
              parent == null ? null : parent.get("location_id"), province, site == null ? null : site.get("id"), Js.slice(s(l.get("address")), 1000)).first();
          audit(c, req, o("action", "CREATE", "entity", "Location", "recordId", x.get("location_id"), "target", code, "detail", o("source", "import")));
          createdLocs++;
        }
        if (!refErrors.isEmpty()) throw fail(rows.size(), refErrors);
        Map<String, Row> types = refs(c, "SELECT lower(type_code) AS k, equipment_type_id AS id, is_active FROM equipment_types");
        Map<String, Row> mfrs = refs(c, "SELECT lower(manufacturer_name) AS k, manufacturer_id AS id FROM manufacturers");
        Map<String, Row> locs = refs(c, "SELECT lower(location_code) AS k, location_id AS id, province_id, is_active FROM locations");
        Map<String, Row> orgs = refs(c, "SELECT lower(org_unit_code) AS k, org_unit_id AS id, is_active FROM org_units");
        List<Map<String, Object>> rowErrors = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        List<Map<String, Object>> plan = new ArrayList<>();
        Map<String, Object> identSeen = new HashMap<>();
        Map<Object, Map<String, Object>> release = new LinkedHashMap<>();
        for (Map<String, Object> raw : rows) {
          List<Map<String, Object>> errors = new ArrayList<>();
          Row t = ref(types, raw, "type_code", "type_code", "ประเภท", errors);
          Row mf = ref(mfrs, raw, "manufacturer", "manufacturer", "ผู้ผลิต", errors);
          Row loc = ref(locs, raw, "location_code", "location_code", "สถานที่", errors);
          Row org = ref(orgs, raw, "owner_org_unit_code", "owner_org_unit_code", "หน่วยงาน", errors);
          if (loc != null && !inScope(req.user, loc.get("province_id"))) err(errors, "location_code", "ไม่มีสิทธิ์ในสถานที่นี้");
          if (loc == null && req.user.get("province_ids") != null) err(errors, "location_code", "ผู้ใช้ที่ดูแลเฉพาะจังหวัดต้องระบุสถานที่");
          Map<String, Object> mb = o("assetTag", raw.get("asset_tag"), "equipmentName", raw.get("equipment_name"), "equipmentTypeId", t == null ? null : t.get("id"),
              "serialNumber", raw.get("serial_number"), "manufacturerId", mf == null ? null : mf.get("id"), "model", raw.get("model"), "description", raw.get("description"),
              "criticality", raw.get("criticality"), "purchaseDate", raw.get("purchase_date"), "warrantyEndDate", raw.get("warranty_end_date"),
              "purchaseCost", raw.get("purchase_cost"), "currencyCode", raw.get("currency_code"), "pointCode", raw.get("point_code"),
              "posFloor", raw.get("pos_floor"), "posX", raw.get("pos_x_m"), "posY", raw.get("pos_y_m"));
          Map<String, Object> m = readMaster(mb, errors, false);
          if (t == null && s(raw.get("type_code")).isEmpty()) err(errors, "type_code", "type_code ต้องกรอก");
          String lifecycle = !s(raw.get("lifecycle_status")).isEmpty() ? oneOf(errors, "lifecycle_status", raw.get("lifecycle_status"), LIFECYCLE, false, null) : null;
          List<Ident> idents = new ArrayList<>();
          for (String[] ty : new String[][] {{"IP", "ip"}, {"MAC", "mac"}, {"HOSTNAME", "hostname"}}) {
            if (s(raw.get(ty[1])).isEmpty()) continue;
            Ident n = normIdentifier(errors, ty[0], raw.get(ty[1]), ty[0].toLowerCase());
            if (n != null) idents.add(n);
          }
          String tagKey = s(raw.get("asset_tag")).toLowerCase();
          if (!tagKey.isEmpty() && seen.contains(tagKey)) err(errors, "asset_tag", "Asset Tag " + Js.string(raw.get("asset_tag")) + " ซ้ำในไฟล์");
          seen.add(tagKey);
          Row existing = null;
          if (!tagKey.isEmpty() && errors.isEmpty()) {
            existing = c.query(EQ_SELECT + " WHERE lower(e.asset_tag)=$1", tagKey).first();
            if (existing != null && req.user.get("province_ids") != null && !inScope(req.user, existing.get("province_id"))) {
              err(errors, "asset_tag", "Asset Tag " + Js.string(raw.get("asset_tag")) + " มีอยู่แล้วในจังหวัดอื่น"); existing = null;
            }
            if (existing != null) {
              if ("DISPOSED".equals(existing.get("lifecycle_status"))) err(errors, "asset_tag", "อุปกรณ์จำหน่ายแล้ว แก้ไขไม่ได้");
              if (lifecycle != null && !lifecycle.equals(existing.s("lifecycle_status")) && !TRANSITIONS.getOrDefault(existing.s("lifecycle_status"), List.of()).contains(lifecycle))
                err(errors, "lifecycle_status", "เปลี่ยน " + existing.s("lifecycle_status") + " → " + lifecycle + " ไม่ได้ตาม Transition Rule");
            } else if (lifecycle != null && !INITIAL_LIFECYCLE.contains(lifecycle)) {
              err(errors, "lifecycle_status", "ลงทะเบียนใหม่ด้วยสถานะ " + lifecycle + " ไม่ได้ (ใช้ " + String.join("/", INITIAL_LIFECYCLE) + ")");
            }
            Object effLoc = loc != null ? loc.get("id") : existing != null ? existing.get("location_id") : null;
            String effLc = lifecycle != null ? lifecycle : existing != null ? existing.s("lifecycle_status") : null;
            if ("DEPLOYED".equals(effLc) && effLoc == null) err(errors, "location_code", "สถานะ DEPLOYED ต้องมีสถานที่");
            for (Ident idn : idents) {
              String k = idn.type() + ":" + idn.value().toLowerCase();
              if (identSeen.containsKey(k)) { err(errors, idn.type().toLowerCase(), idn.type() + " " + idn.value() + " ซ้ำในไฟล์กับ " + Js.string(identSeen.get(k))); continue; }
              identSeen.put(k, raw.get("asset_tag"));
              Row d = c.query("""
                  SELECT i.identifier_id, i.is_primary, e.asset_tag, e.equipment_id FROM equipment_identifiers i JOIN equipment e USING (equipment_id)
                  WHERE i.identifier_type=$1 AND lower(i.identifier_value)=lower($2)""", idn.type(), idn.value()).first();
              if (d != null && !Js.same(d.get("equipment_id"), existing == null ? null : existing.get("equipment_id"))) {
                if (reassignIp) { Map<String, Object> rel = new LinkedHashMap<>(d); rel.put("type", idn.type()); rel.put("value", idn.value()); rel.put("to", raw.get("asset_tag")); release.put(d.get("identifier_id"), rel); }
                else err(errors, idn.type().toLowerCase(), idn.type() + " " + idn.value() + " ถูกใช้กับ " + d.s("asset_tag") + " แล้ว");
              }
            }
          }
          if (!errors.isEmpty()) { rowErrors.add(o("row", raw.get("_row"), "assetTag", Js.truthy(raw.get("asset_tag")) ? raw.get("asset_tag") : null, "errors", errors)); continue; }
          plan.add(o("m", m, "loc", loc, "org", org, "lifecycle", lifecycle, "idents", idents, "existing", existing));
        }
        if (!rowErrors.isEmpty()) throw fail(rows.size(), rowErrors);
        int created = 0, updated = 0, unchanged = 0;
        if (dryRun) {
          for (Map<String, Object> p : plan) { if (p.get("existing") != null) updated++; else created++; }
          throw new ImportResult(o("ok", true, "dryRun", true, "rows", rows.size(), "toCreate", created, "toUpdateOrCheck", updated, "createdOrgs", createdOrgs,
              "createdLocs", createdLocs, "reassignedIdentifiers", release.size()));
        }
        for (Map<String, Object> r0 : release.values()) {
          c.query("DELETE FROM equipment_identifiers WHERE identifier_id=$1", r0.get("identifier_id"));
          if (Js.truthy(r0.get("is_primary")))
            c.query("""
                UPDATE equipment_identifiers SET is_primary=true WHERE identifier_id=(SELECT identifier_id FROM equipment_identifiers
                  WHERE equipment_id=$1 AND identifier_type=$2 ORDER BY identifier_value LIMIT 1)""", r0.get("equipment_id"), r0.get("type"));
          c.query("UPDATE equipment SET row_version=row_version+1, updated_at=now(), updated_by=$2 WHERE equipment_id=$1", r0.get("equipment_id"), req.user.get("id"));
          audit(c, req, o("action", "DELETE", "entity", "EquipmentIdentifier", "recordId", r0.get("identifier_id"), "target", r0.get("asset_tag"),
              "before", o("identifier_type", r0.get("type"), "identifier_value", r0.get("value"), "equipment_id", r0.get("equipment_id")),
              "detail", o("source", "import", "reassignedTo", r0.get("to"))));
        }
        for (Map<String, Object> p : plan) {
          String reason = "นำเข้าจาก Excel";
          @SuppressWarnings("unchecked") Map<String, Object> m = (Map<String, Object>) p.get("m");
          Row loc = (Row) p.get("loc"), org = (Row) p.get("org"), ex = (Row) p.get("existing");
          String lifecycle = (String) p.get("lifecycle");
          @SuppressWarnings("unchecked") List<Ident> idents = (List<Ident>) p.get("idents");
          if (ex == null) {
            String lc = lifecycle != null ? lifecycle : "PLANNED";
            Object id = c.query("""
                INSERT INTO equipment (asset_tag, serial_number, equipment_name, equipment_type_id, manufacturer_id, model,
                  description, criticality, lifecycle_status, purchase_date, warranty_end_date, purchase_cost, currency_code, location_id,
                  owner_org_unit_id, created_by, updated_by, point_code, pos_floor, pos_x_m, pos_y_m)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$16,$17,$18,$19,$20) RETURNING equipment_id""",
                m.get("asset_tag"), m.get("serial_number"), m.get("equipment_name"), m.get("equipment_type_id"), m.get("manufacturer_id"), m.get("model"),
                Js.truthy(m.get("description")) ? m.get("description") : "", m.get("criticality"), lc, m.get("purchase_date"), m.get("warranty_end_date"),
                m.get("purchase_cost"), m.get("currency_code"), loc == null ? null : loc.get("id"), org == null ? null : org.get("id"), req.user.get("id"),
                m.get("point_code"), m.get("pos_floor"), m.get("pos_x_m"), m.get("pos_y_m")).first().get("equipment_id");
            Map<String, Object> eqm = new HashMap<>(); eqm.put("equipment_id", id); eqm.put("lifecycle_status", null);
            writeStatus(c, req, eqm, "LIFECYCLE", lc, reason, null, null);
            if (org != null) c.query("INSERT INTO equipment_assignments (equipment_id, assigned_to_org_unit_id, location_id, reason, created_by) VALUES ($1,$2,$3,$4,$5)",
                id, org.get("id"), loc == null ? null : loc.get("id"), reason, req.user.get("id"));
            for (Ident idn : idents) addIdentifier(c, id, idn, true);
            Map<String, Object> after = new LinkedHashMap<>(m); after.put("source", "import");
            audit(c, req, o("action", "CREATE", "entity", "Equipment", "recordId", id, "target", m.get("asset_tag"), "after", after));
            created++;
            continue;
          }
          boolean changed = false;
          Diff d = diff(comparable(ex), m);
          if (d.changed()) {
            List<String> keys = new ArrayList<>(d.a().keySet());
            List<Object> vals = new ArrayList<>(List.of(ex.get("equipment_id")));
            List<String> sets = new ArrayList<>();
            for (int i = 0; i < keys.size(); i++) { sets.add(keys.get(i) + "=$" + (i + 2)); vals.add(m.get(keys.get(i))); }
            vals.add(req.user.get("id"));
            c.query("UPDATE equipment SET " + String.join(",", sets) + ", row_version=row_version+1, updated_at=now(), updated_by=$" + (sets.size() + 2) + " WHERE equipment_id=$1", vals.toArray());
            audit(c, req, o("action", "UPDATE", "entity", "Equipment", "recordId", ex.get("equipment_id"), "target", ex.get("asset_tag"), "before", d.b(), "after", d.a(), "detail", o("source", "import")));
            changed = true;
          }
          Object newLoc = loc != null ? loc.get("id") : ex.get("location_id");
          Object newOrg = org != null ? org.get("id") : ex.get("owner_org_unit_id");
          if (!Js.same(newLoc, ex.get("location_id")) || !Js.same(newOrg, ex.get("owner_org_unit_id"))) {
            Row fresh = loadEquipment(c, req.user, ex.get("equipment_id"));
            transfer(c, req, fresh, newLoc, newOrg, UNDEF, reason);
            changed = true;
          }
          if (lifecycle != null && !lifecycle.equals(ex.s("lifecycle_status"))) {
            Row fresh = loadEquipment(c, req.user, ex.get("equipment_id"));
            transition(c, req, fresh, lifecycle, reason, null);
            changed = true;
          }
          for (Ident idn : idents) {
            Row cur = c.query("SELECT identifier_value FROM equipment_identifiers WHERE equipment_id=$1 AND identifier_type=$2 AND is_primary", ex.get("equipment_id"), idn.type()).first();
            if (cur != null && cur.s("identifier_value").equalsIgnoreCase(idn.value())) continue;
            Row already = c.query("SELECT identifier_id FROM equipment_identifiers WHERE equipment_id=$1 AND identifier_type=$2 AND lower(identifier_value)=lower($3)",
                ex.get("equipment_id"), idn.type(), idn.value()).first();
            if (already != null) {
              c.query("UPDATE equipment_identifiers SET is_primary=false WHERE equipment_id=$1 AND identifier_type=$2", ex.get("equipment_id"), idn.type());
              c.query("UPDATE equipment_identifiers SET is_primary=true WHERE identifier_id=$1", already.get("identifier_id"));
            } else addIdentifier(c, ex.get("equipment_id"), idn, true);
            changed = true;
          }
          if (changed) updated++; else unchanged++;
        }
        audit(c, req, o("action", "IMPORT", "entity", "Equipment", "target", Js.slice(fileName == null ? "excel" : fileName, 200),
            "detail", o("rows", rows.size(), "created", created, "updated", updated, "unchanged", unchanged, "reassignedIdentifiers", release.size())));
        return o("ok", true, "rows", rows.size(), "created", created, "updated", updated, "unchanged", unchanged, "createdOrgs", createdOrgs,
            "createdLocs", createdLocs, "reassignedIdentifiers", release.size());
      });
    } catch (ImportResult r) { return r.result; }
  }
  static ImportResult fail(int rows, List<Map<String, Object>> errs) {
    return new ImportResult(o("ok", false, "rows", rows, "errorRows", errs.size(), "errors", errs.subList(0, Math.min(500, errs.size()))));
  }
  static Map<String, Row> refs(Db.Q c, String sql) {
    Map<String, Row> m = new HashMap<>();
    for (Row x : c.query(sql).rows()) m.put(x.s("k").toLowerCase(), x);
    return m;
  }
  static Row ref(Map<String, Row> map, Map<String, Object> raw, String key, String field, String label, List<Map<String, Object>> errors) {
    String v = s(raw.get(key));
    if (v.isEmpty()) return null;
    Row hit = map.get(v.toLowerCase());
    if (hit == null) { err(errors, field, "ไม่พบ" + label + " \"" + v + "\""); return null; }
    if (Boolean.FALSE.equals(hit.get("is_active"))) err(errors, field, label + " \"" + v + "\" ถูกปิดใช้งาน");
    return hit;
  }
  static void importResponse(Req req, th.go.treasury.sats.web.Res res, Map<String, Object> summary) {
    if (!Boolean.TRUE.equals(summary.get("ok"))) {
      res.status(422).json(o("error", o("code", "IMPORT_VALIDATION_FAILED", "message", "พบข้อผิดพลาด " + summary.get("errorRows") + " แถว ยังไม่ได้บันทึกข้อมูลใด ๆ", "details", summary),
          "meta", o("requestId", req.requestId)));
      return;
    }
    ok(req, res, summary);
  }
  static String fmtNum(int n) { return String.format("%,d", n); }

  public static Router router() {
    Router r = new Router();
    Handler upload = Uploads.single("file", Config.maxExcelBytes);
    // แจ้งปัญหาเครื่องผ่าน QR / พอร์ทัลเจ้าหน้าที่: ไม่ต้องเข้าระบบ (ต้องอยู่ก่อนตัวตรวจการเข้าระบบ)
    r.use("/public/staff", Staff.publicRouter());
    r.use("/public", Tickets.publicRouter());

    r.use((req, res) -> {
      req.requestId = java.util.UUID.randomUUID().toString();
      res.set("X-Request-Id", req.requestId);
      if (req.user == null) res.status(401).json(o("error", o("code", "UNAUTHENTICATED", "message", "กรุณาเข้าสู่ระบบ"), "meta", o("requestId", req.requestId)));
    });
    Handler read = Auth.requirePerm("equipment.read");

    // -------------------------------------------------------------- ค่าคงที่ให้หน้าเว็บ
    r.get("/meta", read, (req, res) -> ok(req, res, o("lifecycle", LIFECYCLE, "operational", OPERATIONAL, "criticality", CRITICALITY, "identifierTypes", IDENTIFIER_TYPES,
        "locationTypes", LOCATION_TYPES, "categories", CATEGORIES, "transitions", TRANSITIONS, "initialLifecycle", INITIAL_LIFECYCLE)));

    // -------------------------------------------------------------- Dashboard (ER-15)
    r.get("/dashboard", read, (req, res) -> {
      List<Object> params = new ArrayList<>();
      String sc = scopeSql(req.user, params);
      String base = "FROM equipment e JOIN equipment_types t USING (equipment_type_id) LEFT JOIN locations l ON l.location_id=e.location_id WHERE " + sc;
      Row k = Db.q("""
          SELECT
            count(*) FILTER (WHERE e.lifecycle_status <> 'DISPOSED')::int AS total,
            count(*) FILTER (WHERE e.lifecycle_status = 'DEPLOYED')::int AS deployed,
            count(*) FILTER (WHERE e.lifecycle_status = 'IN_MAINTENANCE')::int AS in_maintenance,
            count(*) FILTER (WHERE e.warranty_end_date BETWEEN current_date AND current_date + 90 AND e.lifecycle_status NOT IN ('RETIRED','DISPOSED'))::int AS warranty_expiring,
            count(*) FILTER (WHERE e.warranty_end_date < current_date AND e.lifecycle_status NOT IN ('RETIRED','DISPOSED'))::int AS warranty_expired,
            count(*) FILTER (WHERE e.operational_status IN ('OFFLINE','WARNING','ERROR') AND e.lifecycle_status NOT IN ('RETIRED','DISPOSED'))::int AS alert,
            count(*) FILTER (WHERE e.operational_status <> 'UNKNOWN' AND e.lifecycle_status NOT IN ('RETIRED','DISPOSED'))::int AS monitored,
            count(*) FILTER (WHERE e.lifecycle_status NOT IN ('RETIRED','DISPOSED'))::int AS active,
            count(*) FILTER (WHERE e.lifecycle_status <> 'DISPOSED' AND e.serial_number IS NOT NULL AND e.manufacturer_id IS NOT NULL
                              AND e.location_id IS NOT NULL AND e.owner_org_unit_id IS NOT NULL AND e.warranty_end_date IS NOT NULL)::int AS complete
          """ + " " + base, params.toArray()).first();
      java.util.function.Function<String, Map<String, Object>> group = col -> {
        Map<String, Object> m = new LinkedHashMap<>();
        for (Row x : Db.q("SELECT " + col + " AS k, count(*)::int AS n " + base + " AND e.lifecycle_status <> 'DISPOSED' GROUP BY 1", params.toArray()).rows()) m.put(x.s("k"), x.get("n"));
        return m;
      };
      List<Row> recent = Db.q("""
          SELECT h.changed_at, h.status_domain, h.old_status, h.new_status, h.source, h.change_reason, u.username,
            e.equipment_id, e.asset_tag, e.equipment_name
          FROM equipment_status_history h JOIN equipment e USING (equipment_id) LEFT JOIN locations l ON l.location_id=e.location_id
          LEFT JOIN users u ON u.id=h.changed_by WHERE """ + " " + sc + " ORDER BY h.changed_at DESC LIMIT 10", params.toArray()).rows();
      int total = k.integer("total"), active = k.integer("active");
      ok(req, res, o(
          "kpi", o("totalAssets", total, "deployed", k.get("deployed"), "inMaintenance", k.get("in_maintenance"), "warrantyExpiring90d", k.get("warranty_expiring"),
              "warrantyExpired", k.get("warranty_expired"), "offlineAlert", k.get("alert"),
              "monitoringCoverage", active > 0 ? Js.round((k.integer("monitored") / (double) active) * 1000) / 10 : null,
              "dataCompleteness", total > 0 ? Js.round((k.integer("complete") / (double) total) * 1000) / 10 : null),
          "byLifecycle", group.apply("e.lifecycle_status"), "byOperational", group.apply("e.operational_status"),
          "byCategory", group.apply("t.category"), "byType", group.apply("t.type_code"),
          "recentChanges", recent.stream().map(x -> o("changedAt", x.get("changed_at"), "domain", x.get("status_domain"), "oldStatus", x.get("old_status"),
              "newStatus", x.get("new_status"), "source", x.get("source"), "reason", x.get("change_reason"), "changedBy", x.get("username"),
              "equipmentId", x.get("equipment_id"), "assetTag", x.get("asset_tag"), "equipmentName", x.get("equipment_name"))).toList()));
    });

    // -------------------------------------------------------------- Equipment (ER-01..04)
    r.get("/equipment", read, (req, res) -> {
      Search sr = buildSearch(req.user, req);
      int page = Math.max(1, Math.min(100000, intQ(req, "page", 1)));
      int pageSize = Math.max(1, Math.min(200, intQ(req, "pageSize", 25)));
      String sortRaw = s(req.q("sort")).isEmpty() ? "-updatedAt" : s(req.q("sort"));
      boolean desc = sortRaw.startsWith("-");
      String col = SORTS.get(sortRaw.replaceFirst("^[-+]", ""));
      if (col == null) throw ApiError.bad("VALIDATION_ERROR", "sort ต้องเป็นหนึ่งใน " + String.join(", ", SORTS.keySet()));
      String from = "FROM equipment e JOIN equipment_types t ON t.equipment_type_id=e.equipment_type_id LEFT JOIN locations l ON l.location_id=e.location_id WHERE " + sr.where();
      int total = Db.q("SELECT count(*)::int AS n " + from, sr.params().toArray()).first().integer("n");
      List<Object> ids = Db.q("SELECT e.equipment_id " + from + " ORDER BY " + col + " " + (desc ? "DESC" : "ASC") + " NULLS LAST, e.equipment_id LIMIT " + pageSize + " OFFSET " + (page - 1) * pageSize,
          sr.params().toArray()).rows().stream().map(x -> x.get("equipment_id")).toList();
      List<Row> rows = ids.isEmpty() ? List.of() : Db.q(EQ_SELECT + " WHERE e.equipment_id = ANY($1::uuid[])", ids).rows();
      Map<Object, Row> byId = new HashMap<>();
      for (Row x : rows) byId.put(x.get("equipment_id"), x);
      Map<String, Map<String, Object>> ctx = locContext(rows.stream().map(x -> x.get("location_id")).toList());
      List<Object> data = new ArrayList<>();
      for (Object id : ids) {
        Row x = byId.get(id);
        Map<String, Object> m = toApi(x);
        Map<String, Object> cx = ctx.get(x.s("location_id"));
        if (cx != null) m.putAll(cx);
        data.add(m);
      }
      ok(req, res, data, 200, pagination(page, pageSize, total));
    });

    r.post("/equipment", Auth.requirePerm("equipment.write"), (req, res) -> {
      Map<String, Object> b = req.bodyMap();
      List<Map<String, Object>> errors = new ArrayList<>();
      Map<String, Object> m = readMaster(b, errors, false);
      String locationId = uuidField(errors, "locationId", b.get("locationId"), false);
      String orgId = uuidField(errors, "ownerOrgUnitId", b.get("ownerOrgUnitId"), false);
      String lifecycle = oneOf(errors, "lifecycleStatus", b.get("lifecycleStatus"), INITIAL_LIFECYCLE, false, "PLANNED");
      if (NEEDS_LOCATION.contains(lifecycle) && locationId == null) err(errors, "locationId", "ลงทะเบียนเป็น " + lifecycle + " ต้องระบุสถานที่");
      List<Object[]> idents = new ArrayList<>();
      List<Object> il = Js.list(b.get("identifiers"));
      if (il != null) for (Object x : il.subList(0, Math.min(20, il.size()))) {
        Ident n = normIdentifier(errors, Js.get(x, "identifierType"), Js.get(x, "identifierValue"), "identifierValue");
        if (n != null) idents.add(new Object[] {n, Js.truthy(Js.get(x, "isPrimary"))});
      }
      throwIf(errors);
      Row out = Db.tx(c -> {
        checkRefs(c, req.user, (String) m.get("equipment_type_id"), (String) m.get("manufacturer_id"), locationId, orgId, errors);
        throwIf(errors);
        assertUniqueTag(c, m.get("asset_tag"), null);
        Object id = c.query("""
            INSERT INTO equipment (asset_tag, serial_number, equipment_name, equipment_type_id, manufacturer_id, model,
              description, criticality, lifecycle_status, purchase_date, warranty_end_date, purchase_cost, currency_code, location_id,
              owner_org_unit_id, created_by, updated_by, point_code, pos_floor, pos_x_m, pos_y_m)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$16,$17,$18,$19,$20) RETURNING equipment_id""",
            m.get("asset_tag"), m.get("serial_number"), m.get("equipment_name"), m.get("equipment_type_id"), m.get("manufacturer_id"), m.get("model"),
            Js.truthy(m.get("description")) ? m.get("description") : "", m.get("criticality"), lifecycle, m.get("purchase_date"), m.get("warranty_end_date"),
            m.get("purchase_cost"), m.get("currency_code"), locationId, orgId, req.user.get("id"), m.get("point_code"), m.get("pos_floor"), m.get("pos_x_m"), m.get("pos_y_m"))
            .first().get("equipment_id");
        Map<String, Object> eqm = new HashMap<>(); eqm.put("equipment_id", id); eqm.put("lifecycle_status", null);
        writeStatus(c, req, eqm, "LIFECYCLE", lifecycle, s(b.get("reason")).isEmpty() ? "ลงทะเบียนอุปกรณ์" : s(b.get("reason")), null, null);
        if (orgId != null) c.query("""
            INSERT INTO equipment_assignments (equipment_id, assigned_to_org_unit_id, assigned_to_user_id, location_id, reason, created_by)
            VALUES ($1,$2,$3,$4,'ลงทะเบียนอุปกรณ์',$5)""", id, orgId, Js.isInteger(b.get("assignedToUserId")) ? b.get("assignedToUserId") : null, locationId, req.user.get("id"));
        for (Object[] x : idents) addIdentifier(c, id, (Ident) x[0], (Boolean) x[1]);
        Row created = loadEquipment(c, req.user, id);
        audit(c, req, o("action", "CREATE", "entity", "Equipment", "recordId", id, "target", m.get("asset_tag"), "after", toApi(created)));
        return created;
      });
      res.set("Location", "/api/v1/equipment/" + out.s("equipment_id"));
      ok(req, res, toApi(out), 201);
    });

    // แบบฟอร์มอัปโหลดภาษาไทย (Pattern) — ไฟล์เปล่าพร้อมตัวอย่าง รายชื่ออาคาร ประเภท และหน่วยงาน
    r.get("/equipment/template", read, (req, res) -> {
      byte[] buf = ExcelTh.buildThWorkbook(req.user, null);
      res.set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.set("Content-Disposition", "attachment; filename*=UTF-8''" + encURI("แบบฟอร์มอัปโหลดครุภัณฑ์.xlsx"));
      res.send(buf);
    });

    r.get("/equipment/export", read, (req, res) -> {
      Search sr = buildSearch(req.user, req);
      if ("th".equals(req.q("format"))) {
        List<Row> list = Db.q("""
            WITH RECURSIVE sub AS (SELECT location_id, site_id FROM locations WHERE site_id IS NOT NULL
                UNION ALL SELECT l.location_id, sub.site_id FROM locations l JOIN sub ON l.parent_location_id=sub.location_id WHERE l.site_id IS NULL)
              SELECT x.*, s.code AS site_code, s.name AS site_name, p.name AS province_name,
                (SELECT identifier_value FROM equipment_identifiers i WHERE i.equipment_id=x.equipment_id AND i.identifier_type='IP' AND i.is_primary LIMIT 1) AS ip,
                (SELECT identifier_value FROM equipment_identifiers i WHERE i.equipment_id=x.equipment_id AND i.identifier_type='MAC' AND i.is_primary LIMIT 1) AS mac
              FROM (""" + " " + EQ_SELECT + " " + """
               WHERE e.equipment_id IN (SELECT e.equipment_id FROM equipment e
                JOIN equipment_types t ON t.equipment_type_id=e.equipment_type_id LEFT JOIN locations l ON l.location_id=e.location_id WHERE """ + " " + sr.where() + " " + """
            )) x
              LEFT JOIN (SELECT DISTINCT ON (location_id) location_id, site_id FROM sub) ls ON ls.location_id=x.location_id
              LEFT JOIN sites s ON s.id=ls.site_id LEFT JOIN provinces p ON p.id=s.province_id
              ORDER BY p.sort_order NULLS LAST, s.code, x.point_code, x.asset_tag LIMIT 50000""", sr.params().toArray()).rows();
        byte[] buf = ExcelTh.buildThWorkbook(req.user, list.stream().map(ExcelTh::eqToThRow).toList());
        audit(req, o("action", "EXPORT", "entity", "Equipment", "target", list.size() + " รายการ (แบบฟอร์ม)", "detail", o("query", req.query)));
        res.set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
        res.set("Content-Disposition", "attachment; filename*=UTF-8''" + encURI("ครุภัณฑ์-" + Json.ISO.format(Instant.now()).substring(0, 10) + ".xlsx"));
        res.send(buf);
        return;
      }
      List<Row> rows = Db.q(EQ_SELECT + " " + """
           WHERE e.equipment_id IN (SELECT e.equipment_id FROM equipment e
            JOIN equipment_types t ON t.equipment_type_id=e.equipment_type_id LEFT JOIN locations l ON l.location_id=e.location_id WHERE """ + " " + sr.where() + " " + """
          )
          ORDER BY e.asset_tag LIMIT 50000""", sr.params().toArray()).rows();
      List<Object> ids = rows.stream().map(x -> x.get("equipment_id")).toList();
      Map<String, String> idMap = new HashMap<>();
      if (!ids.isEmpty()) for (Row i : Db.q("SELECT equipment_id, identifier_type, identifier_value FROM equipment_identifiers WHERE equipment_id = ANY($1::uuid[]) AND is_primary", ids).rows())
        idMap.put(i.s("equipment_id") + ":" + i.s("identifier_type"), i.s("identifier_value"));
      byte[] buf;
      try (XSSFWorkbook wb = new XSSFWorkbook(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
        XSSFSheet info = wb.createSheet("README");
        Object[][] lines = {{"ทะเบียนอุปกรณ์ (Equipment Registry)"}, {"ส่งออกเมื่อ", Json.ISO.format(Instant.now())}, {"จำนวน", rows.size()}, {},
            {"แก้ไขแล้ว IMPORT กลับได้: แถวที่ asset_tag ตรงกับที่มีอยู่จะถูกปรับปรุง แถวใหม่จะถูกลงทะเบียน"},
            {"lifecycle_status ของรายการเดิมต้องเปลี่ยนตาม Transition Rule เท่านั้น · operational_status ไม่ถูกนำเข้า"},
            {"ห้ามใส่รหัสผ่านหรือ credential ของอุปกรณ์ในไฟล์นี้"}};
        for (int i = 0; i < lines.length; i++) { XSSFRow xr = info.createRow(i); for (int j = 0; j < lines[i].length; j++) setCell(xr, j, lines[i][j]); }
        info.setColumnWidth(0, 18 * 256);
        XSSFSheet ws = wb.createSheet("Equipment");
        ws.createFreezePane(0, 1);
        XSSFCellStyle head = wb.createCellStyle(); XSSFFont hf = wb.createFont(); hf.setBold(true); hf.setColor(new XSSFColor(new byte[] {(byte) 255, (byte) 255, (byte) 255}, null));
        head.setFont(hf); head.setFillForegroundColor(new XSSFColor(new byte[] {0x1F, 0x3A, 0x5F}, null)); head.setFillPattern(FillPatternType.SOLID_FOREGROUND);
        XSSFRow hr = ws.createRow(0);
        for (int j = 0; j < XLSX_COLS.size(); j++) { hr.createCell(j).setCellValue(XLSX_COLS.get(j)); hr.getCell(j).setCellStyle(head); ws.setColumnWidth(j, Math.max(14, XLSX_COLS.get(j).length() + 4) * 256); }
        int n = 1;
        for (Row x : rows) {
          String id = x.s("equipment_id");
          Object[] v = {x.get("asset_tag"), x.get("equipment_name"), x.get("type_code"), x.s("serial_number"), x.s("manufacturer_name"), x.s("model"), x.get("criticality"),
              x.get("lifecycle_status"), x.get("operational_status"), x.s("location_code"), x.s("org_unit_code"), day(x.get("purchase_date")) == null ? "" : day(x.get("purchase_date")),
              day(x.get("warranty_end_date")) == null ? "" : day(x.get("warranty_end_date")), x.get("purchase_cost") == null ? "" : Js.num(x.get("purchase_cost")), x.get("currency_code"),
              idMap.getOrDefault(id + ":IP", ""), idMap.getOrDefault(id + ":MAC", ""), idMap.getOrDefault(id + ":HOSTNAME", ""), x.s("description"),
              x.s("point_code"), x.get("pos_floor") == null ? "" : x.get("pos_floor"), x.get("pos_x_m") == null ? "" : Js.num(x.get("pos_x_m")), x.get("pos_y_m") == null ? "" : Js.num(x.get("pos_y_m"))};
          XSSFRow xr = ws.createRow(n++);
          for (int j = 0; j < v.length; j++) setCell(xr, j, v[j]);
        }
        DataValidationHelper dv = ws.getDataValidationHelper();
        ws.addValidationData(dv.createValidation(dv.createExplicitListConstraint(CRITICALITY.toArray(new String[0])), new CellRangeAddressList(1, 49999, 6, 6)));
        ws.addValidationData(dv.createValidation(dv.createExplicitListConstraint(LIFECYCLE.toArray(new String[0])), new CellRangeAddressList(1, 49999, 7, 7)));
        wb.write(out);
        buf = out.toByteArray();
      }
      audit(req, o("action", "EXPORT", "entity", "Equipment", "target", rows.size() + " รายการ", "detail", o("query", req.query)));
      res.set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.set("Content-Disposition", "attachment; filename=\"equipment-" + Json.ISO.format(Instant.now()).substring(0, 10) + ".xlsx\"");
      res.send(buf);
    });

    // นำเข้าแบบ JSON (หน้าเว็บอ่าน PDF ผังกรมธนารักษ์แล้วส่งมา) — กติกาเดียวกับนำเข้า Excel
    r.post("/equipment/import-json", Auth.requirePerm("equipment.write"), (req, res) -> {
      Map<String, Object> b = req.bodyMap();
      List<Map<String, Object>> rows = normJson(b.get("equipment"), "Equipment", 5000);
      if (rows.isEmpty()) throw ApiError.bad("VALIDATION_ERROR", "ไม่มีรายการครุภัณฑ์");
      importResponse(req, res, runImport(req, rows, normJson(b.get("orgUnits"), "OrgUnits", 2000), normJson(b.get("locations"), "Locations", 2000),
          Boolean.TRUE.equals(b.get("dryRun")), s(b.get("fileName")).isEmpty() ? "pdf" : s(b.get("fileName")), false));
    });

    // ER-14: นำเข้า Excel ตรวจทุกแถวก่อน มีข้อผิดพลาดแถวใดแถวหนึ่ง = ไม่บันทึกอะไรเลย ; dryRun=true ตรวจอย่างเดียว
    r.post("/equipment/import", Auth.requirePerm("equipment.write"), upload, (req, res) -> {
      if (req.file == null) throw ApiError.bad("VALIDATION_ERROR", "ไม่พบไฟล์");
      byte[] buf = req.file.buffer();
      if (!(buf.length > 1 && buf[0] == 0x50 && buf[1] == 0x4b)) throw ApiError.bad("VALIDATION_ERROR", "ต้องเป็นไฟล์ .xlsx");
      boolean dryRun = "true".equals(req.q("dryRun")) || "true".equals(req.b("dryRun"));
      boolean reassignIp = "true".equals(req.q("reassignIp"));
      if (reassignIp && !isCentralAdmin(req.user)) throw new ApiError(403, "FORBIDDEN", "ย้าย IP จากเครื่องเดิมระหว่างนำเข้าได้เฉพาะ Central Admin");
      XSSFWorkbook wb;
      try { wb = new XSSFWorkbook(new ByteArrayInputStream(buf)); } catch (Exception e) { throw ApiError.bad("VALIDATION_ERROR", "อ่านไฟล์ Excel ไม่ได้"); }
      try (wb) {
        Sheet ws = wb.getSheet("Equipment");
        if (ws == null) {
          ExcelTh.Picked th = ExcelTh.pickThSheet(wb);
          if (th == null) throw ApiError.bad("TEMPLATE_INVALID", "ไม่พบชีต \"อุปกรณ์\" (แบบฟอร์มภาษาไทย) หรือ \"Equipment\" — ดาวน์โหลดแบบฟอร์มจากปุ่ม \"แบบฟอร์ม Excel\"");
          ExcelTh.Converted conv = ExcelTh.thToRows(th.ws(), th.header(), req.user);
          if (conv.rows().size() + conv.preErrors().size() > MAX_IMPORT_ROWS) throw ApiError.bad("TOO_MANY_ROWS", "นำเข้าได้ครั้งละไม่เกิน " + fmtNum(MAX_IMPORT_ROWS) + " แถว");
          if (conv.rows().isEmpty() && conv.preErrors().isEmpty()) throw ApiError.bad("VALIDATION_ERROR", "ไม่มีรายการในชีต");
          if (!conv.preErrors().isEmpty()) {
            int total = conv.rows().size() + conv.preErrors().size();
            importResponse(req, res, o("ok", false, "rows", total, "errorRows", conv.preErrors().size(), "errors", conv.preErrors().subList(0, Math.min(500, conv.preErrors().size()))));
            return;
          }
          Map<String, Object> summary = runImport(req, conv.rows(), List.of(), conv.locSheet(), dryRun, req.file.originalname(), false);
          if (Boolean.TRUE.equals(summary.get("ok"))) { summary = new LinkedHashMap<>(summary); summary.put("sheet", th.ws().getSheetName()); summary.put("skipped", conv.skipped()); }
          importResponse(req, res, summary);
          return;
        }
        Map<Integer, String> header = new LinkedHashMap<>();
        for (var e : Xlsx.header(ws).entrySet()) header.put(e.getKey(), e.getValue().toLowerCase());
        List<String> missing = new ArrayList<>();
        for (String h : List.of("asset_tag", "equipment_name", "type_code")) if (!header.containsValue(h)) missing.add(h);
        if (!missing.isEmpty()) throw ApiError.bad("TEMPLATE_INVALID", "คอลัมน์บังคับหายไป: " + String.join(", ", missing));
        List<Map<String, Object>> rows = sheetRows(ws, header, null);
        if (rows.size() > MAX_IMPORT_ROWS) throw ApiError.bad("TOO_MANY_ROWS", "นำเข้าได้ครั้งละไม่เกิน " + fmtNum(MAX_IMPORT_ROWS) + " แถว");
        List<Map<String, Object>> orgSheet = auxSheet(wb, "OrgUnits"), locSheet = auxSheet(wb, "Locations");
        importResponse(req, res, runImport(req, rows, orgSheet, locSheet, dryRun, req.file.originalname(), reassignIp));
      }
    });

    r.get("/equipment/:id", read, (req, res) -> {
      Row e = loadEquipment(Db.POOL, req.user, req.param("id"));
      List<Row> idents = Db.q("SELECT * FROM equipment_identifiers WHERE equipment_id=$1 ORDER BY identifier_type, is_primary DESC, identifier_value", e.get("equipment_id")).rows();
      Row asg = Db.q("""
          SELECT a.*, o.org_unit_code, o.org_unit_name, u.username, u.display_name FROM equipment_assignments a
          JOIN org_units o ON o.org_unit_id=a.assigned_to_org_unit_id LEFT JOIN users u ON u.id=a.assigned_to_user_id
          WHERE a.equipment_id=$1 AND a.valid_to IS NULL""", e.get("equipment_id")).first();
      Map<String, Object> out = toApi(e);
      out.put("locationPath", locationPath(Db.POOL, e.get("location_id")));
      out.put("identifiers", idents.stream().map(i -> o("identifierId", i.get("identifier_id"), "identifierType", i.get("identifier_type"), "identifierValue", i.get("identifier_value"), "isPrimary", i.get("is_primary"))).toList());
      out.put("currentAssignment", asg == null ? null : o("assignmentId", asg.get("assignment_id"), "orgUnitId", asg.get("assigned_to_org_unit_id"), "orgUnitCode", asg.get("org_unit_code"),
          "orgUnitName", asg.get("org_unit_name"), "userId", asg.get("assigned_to_user_id"),
          "userName", Js.truthy(asg.get("display_name")) ? asg.get("display_name") : Js.truthy(asg.get("username")) ? asg.get("username") : null, "validFrom", asg.get("valid_from")));
      out.put("allowedTransitions", TRANSITIONS.getOrDefault(e.s("lifecycle_status"), List.of()));
      ok(req, res, out);
    });

    r.patch("/equipment/:id", Auth.requirePerm("equipment.write"), (req, res) -> {
      Map<String, Object> b = req.bodyMap();
      for (String k : List.of("lifecycleStatus", "operationalStatus")) if (b.containsKey(k)) throw ApiError.bad("USE_STATUS_ENDPOINT", k + " เปลี่ยนผ่าน endpoint สถานะเท่านั้น");
      for (String k : List.of("locationId", "ownerOrgUnitId")) if (b.containsKey(k)) throw ApiError.bad("USE_TRANSFER", k + " เปลี่ยนผ่านการโอนย้าย (POST /equipment/{id}/transfer) เพื่อเก็บประวัติ");
      List<Map<String, Object>> errors = new ArrayList<>();
      Map<String, Object> m = readMaster(b, errors, true);
      if (!Js.isInteger(b.get("version"))) err(errors, "version", "ต้องส่ง version ล่าสุดเพื่อกันบันทึกทับกัน");
      if (m.isEmpty()) err(errors, "", "ไม่มีฟิลด์ที่แก้ได้");
      throwIf(errors);
      Row out = Db.tx(c -> {
        Row e = loadEquipment(c, req.user, req.param("id"), true);
        if (!Js.same(e.get("row_version"), b.get("version"))) throw ApiError.conflict("VERSION_CONFLICT", "มีผู้อื่นแก้ไขอุปกรณ์นี้ก่อนหน้า กรุณาโหลดข้อมูลใหม่", List.of(o("currentVersion", e.get("row_version"))));
        if ("DISPOSED".equals(e.get("lifecycle_status"))) throw ApiError.conflict("EQUIPMENT_DISPOSED", "อุปกรณ์จำหน่ายแล้ว แก้ไขไม่ได้");
        Map<String, Object> merged = o("purchase_date", day(e.get("purchase_date")), "warranty_end_date", day(e.get("warranty_end_date")));
        merged.putAll(m);
        if (merged.get("purchase_date") != null && merged.get("warranty_end_date") != null && Js.string(merged.get("warranty_end_date")).compareTo(Js.string(merged.get("purchase_date"))) < 0)
          throw ApiError.bad("VALIDATION_ERROR", "วันสิ้นสุดประกันต้องไม่ก่อนวันที่ซื้อ", List.of(o("field", "warrantyEndDate")));
        Row anyProv = new Row(req.user); anyProv.put("province_ids", null);
        checkRefs(c, anyProv, (String) m.get("equipment_type_id"), (String) m.get("manufacturer_id"), null, null, errors);
        throwIf(errors);
        if (Js.truthy(m.get("asset_tag"))) assertUniqueTag(c, m.get("asset_tag"), e.get("equipment_id"));
        Diff d = diff(comparable(e), m);
        if (!d.changed()) return e;
        List<String> keys = new ArrayList<>(d.a().keySet());
        List<Object> vals = new ArrayList<>(List.of(e.get("equipment_id")));
        List<String> sets = new ArrayList<>();
        for (int i = 0; i < keys.size(); i++) { sets.add(keys.get(i) + "=$" + (i + 2)); vals.add(m.get(keys.get(i))); }
        vals.add(req.user.get("id"));
        c.query("UPDATE equipment SET " + String.join(",", sets) + ", row_version=row_version+1, updated_at=now(), updated_by=$" + (keys.size() + 2) + " WHERE equipment_id=$1", vals.toArray());
        audit(c, req, o("action", "UPDATE", "entity", "Equipment", "recordId", e.get("equipment_id"), "target", Js.truthy(m.get("asset_tag")) ? m.get("asset_tag") : e.get("asset_tag"),
            "before", d.b(), "after", d.a()));
        return loadEquipment(c, req.user, e.get("equipment_id"));
      });
      ok(req, res, toApi(out));
    });

    // ER-09: เปลี่ยน Lifecycle Status ตาม Transition Rule
    r.post("/equipment/:id/lifecycle-transitions", Auth.requirePerm("equipment.lifecycle"), (req, res) -> {
      Map<String, Object> b = req.bodyMap();
      List<Map<String, Object>> errors = new ArrayList<>();
      String target = oneOf(errors, "targetStatus", b.get("targetStatus"), LIFECYCLE, true, null);
      String reason = str(errors, "reason", b.get("reason"), true, 1000, null, "เหตุผล");
      String effectiveAt = null;
      if (!s(b.get("effectiveAt")).isEmpty()) {
        Instant t = parseDate(b.get("effectiveAt"));
        if (t == null) err(errors, "effectiveAt", "effectiveAt ต้องเป็น ISO 8601");
        else if (t.toEpochMilli() > System.currentTimeMillis() + 5 * 60 * 1000) err(errors, "effectiveAt", "วันที่มีผลต้องไม่เป็นอนาคต");
        else effectiveAt = Json.ISO.format(t);
      }
      throwIf(errors);
      final String eff = effectiveAt;
      Row out = Db.tx(c -> {
        Row e = loadEquipment(c, req.user, req.param("id"), true);
        if (Js.isInteger(b.get("version")) && !Js.same(b.get("version"), e.get("row_version"))) throw ApiError.conflict("VERSION_CONFLICT", "ข้อมูลถูกแก้ไขไปแล้ว กรุณาโหลดใหม่");
        transition(c, req, e, target, reason, eff);
        return loadEquipment(c, req.user, e.get("equipment_id"));
      });
      ok(req, res, toApi(out));
    });

    // BR-006: บันทึกสถานะการทำงานด้วยตนเอง (Manual) — แยกจาก Lifecycle
    r.post("/equipment/:id/operational-status", Auth.requirePerm("equipment.operational"), (req, res) -> {
      Map<String, Object> b = req.bodyMap();
      List<Map<String, Object>> errors = new ArrayList<>();
      String status = oneOf(errors, "status", b.get("status"), OPERATIONAL, true, null);
      String reason0 = str(errors, "reason", b.get("reason"), 1000);
      String reason = reason0 == null ? "" : reason0;
      throwIf(errors);
      Row out = Db.tx(c -> {
        Row e = loadEquipment(c, req.user, req.param("id"), true);
        if ("DISPOSED".equals(e.get("lifecycle_status"))) throw ApiError.conflict("EQUIPMENT_DISPOSED", "อุปกรณ์จำหน่ายแล้ว");
        writeStatus(c, req, e, "OPERATIONAL", status, reason, null, null);
        c.query("UPDATE equipment SET operational_status=$2, operational_source='MANUAL', operational_at=now(), row_version=row_version+1, updated_at=now(), updated_by=$3 WHERE equipment_id=$1",
            e.get("equipment_id"), status, req.user.get("id"));
        audit(c, req, o("action", "STATUS_CHANGE", "entity", "Equipment", "recordId", e.get("equipment_id"), "target", e.get("asset_tag"),
            "before", o("operational_status", e.get("operational_status")), "after", o("operational_status", status), "detail", o("reason", reason, "source", "MANUAL")));
        return loadEquipment(c, req.user, e.get("equipment_id"));
      });
      ok(req, res, toApi(out));
    });

    // ER-11: โอนย้ายสถานที่ / หน่วยงาน / ผู้รับผิดชอบ พร้อมเก็บประวัติ
    r.post("/equipment/:id/transfer", Auth.requirePerm("equipment.assign"), (req, res) -> {
      Map<String, Object> b = req.bodyMap();
      List<Map<String, Object>> errors = new ArrayList<>();
      Object locationId = b.containsKey("locationId") ? uuidField(errors, "locationId", b.get("locationId"), false) : UNDEF;
      Object orgId = b.containsKey("ownerOrgUnitId") ? uuidField(errors, "ownerOrgUnitId", b.get("ownerOrgUnitId"), false) : UNDEF;
      Object userId;
      if (!b.containsKey("assignedToUserId")) userId = UNDEF;
      else if (b.get("assignedToUserId") == null || "".equals(b.get("assignedToUserId"))) userId = null;
      else {
        double n = Js.num(b.get("assignedToUserId"));
        if (!(Js.isFinite(n) && n == Math.rint(n))) { err(errors, "assignedToUserId", "assignedToUserId ไม่ถูกต้อง"); userId = null; } else userId = (int) n;
      }
      String reason = str(errors, "reason", b.get("reason"), true, 1000, null, "เหตุผล");
      throwIf(errors);
      final Object uid = userId;
      Row out = Db.tx(c -> {
        Row e = loadEquipment(c, req.user, req.param("id"), true);
        if ("DISPOSED".equals(e.get("lifecycle_status"))) throw ApiError.conflict("EQUIPMENT_DISPOSED", "อุปกรณ์จำหน่ายแล้ว");
        Object locCheck = locationId == UNDEF || locationId == null ? e.get("location_id") : locationId;
        checkRefs(c, req.user, null, null, locCheck == null ? null : Js.string(locCheck), orgId == UNDEF || orgId == null ? null : (String) orgId, errors);
        if (locationId == null && NEEDS_LOCATION.contains(e.s("lifecycle_status"))) err(errors, "locationId", "อุปกรณ์สถานะ " + e.s("lifecycle_status") + " ต้องมีสถานที่");
        if (uid != null && uid != UNDEF && c.query("SELECT 1 FROM users WHERE id=$1 AND NOT disabled", uid).rowCount() == 0) err(errors, "assignedToUserId", "ไม่พบผู้ใช้");
        throwIf(errors);
        transfer(c, req, e, locationId, orgId, uid, reason);
        return loadEquipment(c, req.user, e.get("equipment_id"));
      });
      ok(req, res, toApi(out));
    });

    r.get("/equipment/:id/history", read, (req, res) -> {
      Row e = loadEquipment(Db.POOL, req.user, req.param("id"));
      List<Object> params = new ArrayList<>(List.of(e.get("equipment_id")));
      List<String> where = new ArrayList<>(List.of("h.equipment_id=$1"));
      String dom = s(req.q("domain")).toUpperCase();
      if (!dom.isEmpty()) {
        if (!List.of("LIFECYCLE", "OPERATIONAL").contains(dom)) throw ApiError.bad("VALIDATION_ERROR", "domain ต้องเป็น LIFECYCLE หรือ OPERATIONAL");
        params.add(dom); where.add("h.status_domain=$" + params.size());
      }
      for (String[] kop : new String[][] {{"from", ">="}, {"to", "<="}}) {
        if (!s(req.q(kop[0])).isEmpty()) {
          Instant t = parseDate(req.q(kop[0]));
          if (t == null) throw ApiError.bad("VALIDATION_ERROR", kop[0] + " ต้องเป็นวันที่ ISO 8601");
          params.add(Json.ISO.format(t)); where.add("h.effective_at " + kop[1] + " $" + params.size());
        }
      }
      int page = Math.max(1, intQ(req, "page", 1));
      int pageSize = Math.max(1, Math.min(200, intQ(req, "pageSize", 50)));
      int total = Db.q("SELECT count(*)::int AS n FROM equipment_status_history h WHERE " + String.join(" AND ", where), params.toArray()).first().integer("n");
      List<Row> rows = Db.q("SELECT h.*, u.username, u.display_name FROM equipment_status_history h LEFT JOIN users u ON u.id=h.changed_by WHERE " + String.join(" AND ", where)
          + " ORDER BY h.effective_at DESC, h.changed_at DESC LIMIT " + pageSize + " OFFSET " + (page - 1) * pageSize, params.toArray()).rows();
      ok(req, res, rows.stream().map(h -> o("statusHistoryId", h.get("status_history_id"), "domain", h.get("status_domain"), "oldStatus", h.get("old_status"),
          "newStatus", h.get("new_status"), "source", h.get("source"), "effectiveAt", h.get("effective_at"), "changedAt", h.get("changed_at"),
          "changedBy", Js.truthy(h.get("display_name")) ? h.get("display_name") : Js.truthy(h.get("username")) ? h.get("username") : "system", "reason", h.get("change_reason"))).toList(),
          200, pagination(page, pageSize, total));
    });

    r.get("/equipment/:id/assignments", read, (req, res) -> {
      Row e = loadEquipment(Db.POOL, req.user, req.param("id"));
      List<Row> rows = Db.q("""
          SELECT a.*, o.org_unit_code, o.org_unit_name, u.username, u.display_name, l.location_code, l.location_name, cb.username AS by_name
          FROM equipment_assignments a JOIN org_units o ON o.org_unit_id=a.assigned_to_org_unit_id
          LEFT JOIN users u ON u.id=a.assigned_to_user_id LEFT JOIN locations l ON l.location_id=a.location_id LEFT JOIN users cb ON cb.id=a.created_by
          WHERE a.equipment_id=$1 ORDER BY a.valid_from DESC""", e.get("equipment_id")).rows();
      ok(req, res, rows.stream().map(a -> o("assignmentId", a.get("assignment_id"), "orgUnitCode", a.get("org_unit_code"), "orgUnitName", a.get("org_unit_name"),
          "userName", Js.truthy(a.get("display_name")) ? a.get("display_name") : Js.truthy(a.get("username")) ? a.get("username") : null,
          "locationCode", a.get("location_code"), "locationName", a.get("location_name"), "validFrom", a.get("valid_from"), "validTo", a.get("valid_to"),
          "reason", a.get("reason"), "createdBy", a.get("by_name"))).toList());
    });

    // ER-08: ตัวระบุหลายค่า (IP/MAC/Hostname)
    r.post("/equipment/:id/identifiers", Auth.requirePerm("equipment.write"), (req, res) -> {
      Map<String, Object> b = req.bodyMap();
      List<Map<String, Object>> errors = new ArrayList<>();
      Ident n = normIdentifier(errors, b.get("identifierType"), b.get("identifierValue"), "identifierValue");
      throwIf(errors);
      Row row = Db.tx(c -> {
        Row e = loadEquipment(c, req.user, req.param("id"), true);
        Row created = addIdentifier(c, e.get("equipment_id"), n, Js.truthy(b.get("isPrimary")));
        c.query("UPDATE equipment SET row_version=row_version+1, updated_at=now(), updated_by=$2 WHERE equipment_id=$1", e.get("equipment_id"), req.user.get("id"));
        audit(c, req, o("action", "CREATE", "entity", "EquipmentIdentifier", "recordId", created.get("identifier_id"), "target", e.get("asset_tag"),
            "after", o("identifier_type", n.type(), "identifier_value", n.value(), "is_primary", created.get("is_primary"), "equipment_id", e.get("equipment_id"))));
        return created;
      });
      ok(req, res, o("identifierId", row.get("identifier_id"), "identifierType", row.get("identifier_type"), "identifierValue", row.get("identifier_value"), "isPrimary", row.get("is_primary")), 201);
    });

    r.delete("/equipment/:id/identifiers/:iid", Auth.requirePerm("equipment.write"), (req, res) -> {
      String iid = uuidParam(req.param("iid"), "ตัวระบุ");
      Db.tx(c -> {
        Row e = loadEquipment(c, req.user, req.param("id"), true);
        Row r0 = c.query("DELETE FROM equipment_identifiers WHERE identifier_id=$1 AND equipment_id=$2 RETURNING *", iid, e.get("equipment_id")).first();
        if (r0 == null) throw ApiError.notFound("ตัวระบุ");
        if (r0.bool("is_primary")) c.query("""
            UPDATE equipment_identifiers SET is_primary=true WHERE identifier_id=(SELECT identifier_id FROM equipment_identifiers
              WHERE equipment_id=$1 AND identifier_type=$2 ORDER BY identifier_value LIMIT 1)""", e.get("equipment_id"), r0.get("identifier_type"));
        c.query("UPDATE equipment SET row_version=row_version+1, updated_at=now(), updated_by=$2 WHERE equipment_id=$1", e.get("equipment_id"), req.user.get("id"));
        audit(c, req, o("action", "DELETE", "entity", "EquipmentIdentifier", "recordId", iid, "target", e.get("asset_tag"),
            "before", o("identifier_type", r0.get("identifier_type"), "identifier_value", r0.get("identifier_value"), "equipment_id", e.get("equipment_id"))));
        return null;
      });
      ok(req, res, o("deleted", true));
    });

    r.get("/equipment/:id/audit", (req, res) -> {
      if (!Auth.hasPerm(req.user, "audit.read") && !Auth.hasPerm(req.user, "equipment.write")) throw new ApiError(403, "FORBIDDEN", "สิทธิ์ไม่พอสำหรับคำสั่งนี้");
      Row e = loadEquipment(Db.POOL, req.user, req.param("id"));
      List<Row> rows = Db.q("""
          SELECT * FROM audit_log WHERE (entity_name='Equipment' AND record_id=$1)
            OR (entity_name='EquipmentIdentifier' AND after_data->>'equipment_id'=$1) OR (entity_name='EquipmentIdentifier' AND before_data->>'equipment_id'=$1)
          ORDER BY id DESC LIMIT 500""", e.get("equipment_id")).rows();
      ok(req, res, rows.stream().map(Assets::auditApi).toList());
    });

    // -------------------------------------------------------------- Audit (ER-12) อ่านอย่างเดียว
    r.get("/audit", Auth.requirePerm("audit.read"), (req, res) -> {
      if (req.user.get("province_ids") != null) throw new ApiError(403, "FORBIDDEN", "Audit Log รวมดูได้เฉพาะผู้ใช้ส่วนกลาง");
      List<Object> params = new ArrayList<>();
      List<String> where = new ArrayList<>(List.of("true"));
      java.util.function.Function<Object, String> p = v -> { params.add(v); return "$" + params.size(); };
      if (!s(req.q("entity")).isEmpty()) where.add("entity_name=" + p.apply(s(req.q("entity"))));
      if (!s(req.q("action")).isEmpty()) where.add("action=" + p.apply(s(req.q("action"))));
      if (!s(req.q("actor")).isEmpty()) where.add("username=" + p.apply(s(req.q("actor"))));
      if (!s(req.q("recordId")).isEmpty()) where.add("record_id=" + p.apply(s(req.q("recordId"))));
      if (!s(req.q("q")).isEmpty()) where.add("target ILIKE " + p.apply(likeEscape(s(req.q("q")))));
      for (String[] kop : new String[][] {{"from", ">="}, {"to", "<="}}) {
        if (!s(req.q(kop[0])).isEmpty()) {
          Instant t = parseDate(req.q(kop[0]));
          if (t == null) throw ApiError.bad("VALIDATION_ERROR", kop[0] + " ต้องเป็นวันที่ ISO 8601");
          where.add("at " + kop[1] + " " + p.apply(Json.ISO.format(t)));
        }
      }
      int page = Math.max(1, intQ(req, "page", 1));
      int pageSize = Math.max(1, Math.min(200, intQ(req, "pageSize", 50)));
      int total = Db.q("SELECT count(*)::int AS n FROM audit_log WHERE " + String.join(" AND ", where), params.toArray()).first().integer("n");
      List<Row> rows = Db.q("SELECT * FROM audit_log WHERE " + String.join(" AND ", where) + " ORDER BY id DESC LIMIT " + pageSize + " OFFSET " + (page - 1) * pageSize, params.toArray()).rows();
      ok(req, res, rows.stream().map(Assets::auditApi).toList(), 200, pagination(page, pageSize, total));
    });

    RefData.mount(r, read);

    // ผู้ใช้สำหรับเลือกเป็นผู้รับผิดชอบ
    r.get("/users", Auth.requirePerm("equipment.assign"), (req, res) -> {
      List<Row> rows = Db.q("SELECT id, username, display_name FROM users WHERE NOT disabled ORDER BY display_name, username").rows();
      ok(req, res, rows.stream().map(u -> o("userId", u.get("id"), "username", u.get("username"), "displayName", Js.truthy(u.get("display_name")) ? u.get("display_name") : u.get("username"))).toList());
    });

    // โมดูลย่อยของ API v1
    r.use("/change-requests", Changes.router());
    r.use("/health", HealthApi.router());
    r.use("/compliance", Compliance.router());
    r.use("/ai", Ai.router());
    r.use("/tickets", Tickets.router());
    r.use("/staff", Staff.adminRouter());
    r.use("/software", Software.router());
    r.use("/inventory", Inventory.router());

    r.use((req, res) -> res.status(404).json(o("error", o("code", "NOT_FOUND", "message", "ไม่พบ API"), "meta", o("requestId", req.requestId))));
    r.error((err, req, res) -> {
      Map<String, Object> meta = o("requestId", req.requestId);
      if (err instanceof ApiError a) { res.status(a.status).json(o("error", o("code", a.code, "message", a.getMessage(), "details", a.details), "meta", meta)); return true; }
      if (err instanceof UploadError u) {
        res.status("LIMIT_FILE_SIZE".equals(u.code) ? 413 : 400).json(o("error", o("code", "UPLOAD_ERROR", "message", "LIMIT_FILE_SIZE".equals(u.code) ? "ไฟล์ใหญ่เกินกำหนด" : "อัปโหลดไม่สำเร็จ"), "meta", meta));
        return true;
      }
      if (err instanceof BodyError b && b.type.equals("entity.parse.failed")) { res.status(400).json(o("error", o("code", "MALFORMED_REQUEST", "message", "JSON ไม่ถูกต้อง"), "meta", meta)); return true; }
      if (err instanceof Db.DbException d) {
        if ("23505".equals(d.code)) {
          Map<String, String> map = Map.of("equipment_asset_tag_uq", "ASSET_TAG_DUPLICATE", "identifier_value_uq", "IDENTIFIER_DUPLICATE", "inventory_items_code_uq", "ITEM_CODE_DUPLICATE");
          res.status(409).json(o("error", o("code", map.getOrDefault(String.valueOf(d.constraint), "DUPLICATE"), "message", "ข้อมูลซ้ำกับรายการที่มีอยู่", "details", List.of(o("constraint", d.constraint))), "meta", meta));
          return true;
        }
        if ("23503".equals(d.code)) { res.status(422).json(o("error", o("code", "REFERENCE_NOT_FOUND", "message", "ข้อมูลอ้างอิงไม่ถูกต้อง หรือยังมีรายการอื่นอ้างถึง"), "meta", meta)); return true; }
        if (List.of("23514", "22P02", "22003", "22007", "22008").contains(d.code)) { res.status(422).json(o("error", o("code", "VALIDATION_ERROR", "message", "ค่าที่ส่งมาไม่ถูกต้อง"), "meta", meta)); return true; }
      }
      if (err instanceof th.go.treasury.sats.web.HttpError h) {
        var body = o("error", h.getMessage());
        body.putAll(h.extra);
        res.status(h.status).json(body);
        return true;
      }
      err.printStackTrace();
      res.status(500).json(o("error", o("code", "INTERNAL_ERROR", "message", "เกิดข้อผิดพลาดในเซิร์ฟเวอร์"), "meta", meta));
      return true;
    });
    return r;
  }

  static Map<String, Object> auditApi(Row a) {
    return o("auditId", a.s("id"), "occurredAt", a.get("at"), "actor", a.get("username"), "action", a.get("action"), "entityName", a.get("entity_name"),
        "recordId", a.get("record_id"), "target", a.get("target"), "before", a.get("before_data"), "after", a.get("after_data"), "detail", a.get("detail"),
        "requestId", a.get("request_id"), "ip", a.get("ip"));
  }
  static String encURI(String s) { return URLEncoder.encode(s, StandardCharsets.UTF_8).replace("+", "%20"); }
  static void setCell(XSSFRow r, int j, Object v) {
    if (v == null) return;
    if (v instanceof Number n) r.createCell(j).setCellValue(n.doubleValue()); else r.createCell(j).setCellValue(Js.string(v));
  }
  static List<Map<String, Object>> normJson(Object list, String name, int max) {
    if (list == null) return new ArrayList<>();
    List<Object> l = Js.list(list);
    if (l == null || l.size() > max) throw ApiError.bad("VALIDATION_ERROR", name + " ต้องเป็นรายการไม่เกิน " + max + " แถว");
    List<Map<String, Object>> out = new ArrayList<>();
    for (int i = 0; i < l.size(); i++) {
      Map<String, Object> r0 = new LinkedHashMap<>(o("_row", i + 2, "_sheet", name));
      Map<String, Object> m = Js.map(l.get(i));
      if (m != null) for (var e : m.entrySet()) if (e.getKey().matches("^[a-z_]{1,40}$")) r0.put(e.getKey(), Js.slice(Js.string(e.getValue()).trim(), 1000));
      out.add(r0);
    }
    return out;
  }
  static List<Map<String, Object>> sheetRows(Sheet ws, Map<Integer, String> header, String sheetName) {
    List<Map<String, Object>> out = new ArrayList<>();
    for (Xlsx.XRow xr : Xlsx.rows(ws)) {
      if (xr.n() == 1) continue;
      Map<String, Object> o = new LinkedHashMap<>();
      o.put("_row", xr.n());
      if (sheetName != null) o.put("_sheet", sheetName);
      for (var e : xr.cells().entrySet()) { String h = header.get(e.getKey()); if (h != null && !h.isEmpty()) o.put(h, e.getValue()); }
      if (o.entrySet().stream().anyMatch(e -> !e.getKey().startsWith("_") && !"".equals(e.getValue()))) out.add(o);
    }
    return out;
  }
  static List<Map<String, Object>> auxSheet(XSSFWorkbook wb, String name) {
    Sheet w = wb.getSheet(name);
    if (w == null) return new ArrayList<>();
    Map<Integer, String> hd = new LinkedHashMap<>();
    for (var e : Xlsx.header(w).entrySet()) hd.put(e.getKey(), e.getValue().toLowerCase());
    List<Map<String, Object>> out = sheetRows(w, hd, name);
    return out.subList(0, Math.min(2000, out.size()));
  }
}
