package th.go.treasury.sats.modules;

import static th.go.treasury.sats.core.Json.o;
import static th.go.treasury.sats.modules.V1Util.*;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import th.go.treasury.sats.auth.Auth;
import th.go.treasury.sats.core.Db;
import th.go.treasury.sats.core.Js;
import th.go.treasury.sats.core.Row;
import th.go.treasury.sats.web.ApiError;
import th.go.treasury.sats.web.Handler;
import th.go.treasury.sats.web.Req;
import th.go.treasury.sats.web.Router;

/** ข้อมูลอ้างอิง (ER-05..07): ประเภทอุปกรณ์ · ผู้ผลิต · หน่วยงาน · สถานที่ — ส่วนหนึ่งของ src/assets.js */
public final class RefData {
  private RefData() {}
  static boolean activeOnly(Req req) { return "true".equals(req.q("activeOnly")); }
  static void refAudit(Db.Q c, Req req, String action, String entity, Object id, Object target, Object before, Object after) {
    audit(c, req, o("action", action, "entity", entity, "recordId", id, "target", target, "before", before, "after", after));
  }
  static void noCycle(Db.Q c, String table, String idCol, String parentCol, String id, Object parentId, String label) {
    if (parentId == null) return;
    if (Js.same(parentId, id)) throw ApiError.bad("CIRCULAR_REFERENCE", label + "เป็นแม่ของตัวเองไม่ได้");
    Db.Result r0 = c.query("WITH RECURSIVE up AS (SELECT " + idCol + ", " + parentCol + ", 0 AS d FROM " + table + " WHERE " + idCol + "=$1"
        + " UNION ALL SELECT x." + idCol + ", x." + parentCol + ", up.d+1 FROM " + table + " x JOIN up ON x." + idCol + "=up." + parentCol + " WHERE up.d < 50)"
        + " SELECT 1 FROM up WHERE " + idCol + "=$2", parentId, id);
    if (r0.rowCount() > 0) throw ApiError.bad("CIRCULAR_REFERENCE", "เลือก" + label + "ลูกของตัวเองเป็นแม่ไม่ได้");
  }
  static Map<String, Object> typeApi(Row t) {
    Map<String, Object> m = o("equipmentTypeId", t.get("equipment_type_id"), "typeCode", t.get("type_code"), "typeName", t.get("type_name"), "parentTypeId", t.get("parent_type_id"),
        "category", t.get("category"), "description", t.get("description"), "isActive", t.get("is_active"));
    if (t.containsKey("n") && t.get("n") != null) m.put("equipmentCount", t.get("n"));
    return m;
  }
  static Map<String, Object> mfrApi(Row m) { return o("manufacturerId", m.get("manufacturer_id"), "manufacturerName", m.get("manufacturer_name"), "website", m.get("website"), "isActive", m.get("is_active")); }
  static Map<String, Object> orgApi(Row x) { return o("orgUnitId", x.get("org_unit_id"), "orgUnitCode", x.get("org_unit_code"), "orgUnitName", x.get("org_unit_name"), "parentOrgUnitId", x.get("parent_org_unit_id"), "isActive", x.get("is_active")); }
  static Map<String, Object> locApi(Row l) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("locationId", l.get("location_id")); m.put("locationCode", l.get("location_code")); m.put("locationName", l.get("location_name")); m.put("locationType", l.get("location_type"));
    m.put("parentLocationId", l.get("parent_location_id")); m.put("provinceId", l.get("province_id"));
    if (l.get("province_name") != null) m.put("provinceName", l.get("province_name"));
    m.put("siteId", l.get("site_id")); m.put("address", l.get("address"));
    m.put("latitude", l.get("latitude") == null ? null : Js.num(l.get("latitude"))); m.put("longitude", l.get("longitude") == null ? null : Js.num(l.get("longitude")));
    m.put("isActive", l.get("is_active"));
    if (l.get("n") != null) m.put("equipmentCount", l.get("n"));
    return m;
  }
  /** UPDATE ตามคีย์ที่เปลี่ยน คืนแถวใหม่ */
  static Row update(Db.Q c, String table, String idCol, String id, Map<String, Object> a, Map<String, Object> o) {
    List<String> keys = new ArrayList<>(a.keySet());
    List<Object> vals = new ArrayList<>(List.of(id));
    List<String> sets = new ArrayList<>();
    for (int i = 0; i < keys.size(); i++) { sets.add(keys.get(i) + "=$" + (i + 2)); vals.add(o.get(keys.get(i))); }
    return c.query("UPDATE " + table + " SET " + String.join(",", sets) + " WHERE " + idCol + "=$1 RETURNING *", vals.toArray()).first();
  }

  static Map<String, Object> readType(Map<String, Object> b, List<Map<String, Object>> errors, boolean partial) {
    Map<String, Object> o = new LinkedHashMap<>();
    java.util.function.Predicate<String> has = k -> !partial || b.containsKey(k);
    if (has.test("typeCode")) { String v = str(errors, "typeCode", b.get("typeCode"), true, 30, Pattern.compile("^[A-Za-z0-9_]{1,30}$"), "รหัสประเภท"); o.put("type_code", (v == null ? "" : v).toUpperCase()); }
    if (has.test("typeName")) o.put("type_name", str(errors, "typeName", b.get("typeName"), true, 100, null, "ชื่อประเภท"));
    if (has.test("parentTypeId")) o.put("parent_type_id", uuidField(errors, "parentTypeId", b.get("parentTypeId"), false));
    if (has.test("category")) o.put("category", oneOf(errors, "category", b.get("category"), Assets.CATEGORIES, false, "OTHER"));
    if (has.test("description")) o.put("description", Js.slice(s(b.get("description")), 2000));
    if (has.test("isActive")) o.put("is_active", !Boolean.FALSE.equals(b.get("isActive")));
    return o;
  }
  static Map<String, Object> readMfr(Map<String, Object> b, List<Map<String, Object>> errors, boolean partial) {
    Map<String, Object> o = new LinkedHashMap<>();
    java.util.function.Predicate<String> has = k -> !partial || b.containsKey(k);
    if (has.test("manufacturerName")) o.put("manufacturer_name", str(errors, "manufacturerName", b.get("manufacturerName"), true, 150, null, "ชื่อผู้ผลิต"));
    if (has.test("website")) {
      String w = str(errors, "website", b.get("website"), 255);
      o.put("website", w == null ? "" : w);
      if (w != null && !w.toLowerCase().matches("^https?://.*")) err(errors, "website", "เว็บไซต์ต้องขึ้นต้นด้วย http:// หรือ https://");
    }
    if (has.test("isActive")) o.put("is_active", !Boolean.FALSE.equals(b.get("isActive")));
    return o;
  }
  static Map<String, Object> readOrg(Map<String, Object> b, List<Map<String, Object>> errors, boolean partial) {
    Map<String, Object> o = new LinkedHashMap<>();
    java.util.function.Predicate<String> has = k -> !partial || b.containsKey(k);
    if (has.test("orgUnitCode")) o.put("org_unit_code", str(errors, "orgUnitCode", b.get("orgUnitCode"), true, 50, CODE, "รหัสหน่วยงาน"));
    if (has.test("orgUnitName")) o.put("org_unit_name", str(errors, "orgUnitName", b.get("orgUnitName"), true, 200, null, "ชื่อหน่วยงาน"));
    if (has.test("parentOrgUnitId")) o.put("parent_org_unit_id", uuidField(errors, "parentOrgUnitId", b.get("parentOrgUnitId"), false));
    if (has.test("isActive")) o.put("is_active", !Boolean.FALSE.equals(b.get("isActive")));
    return o;
  }
  static Object intOrNull(Object v, String field, List<Map<String, Object>> errors) {
    if (v == null || "".equals(v)) return null;
    double n = Js.num(v);
    if (!(Js.isFinite(n) && n == Math.rint(n))) { err(errors, field, field + " ไม่ถูกต้อง"); return n; }
    return (int) n;
  }
  static Map<String, Object> readLoc(Map<String, Object> b, List<Map<String, Object>> errors, boolean partial) {
    Map<String, Object> o = new LinkedHashMap<>();
    java.util.function.Predicate<String> has = k -> !partial || b.containsKey(k);
    if (has.test("locationCode")) o.put("location_code", str(errors, "locationCode", b.get("locationCode"), true, 50, CODE, "รหัสสถานที่"));
    if (has.test("locationName")) o.put("location_name", str(errors, "locationName", b.get("locationName"), true, 200, null, "ชื่อสถานที่"));
    if (has.test("locationType")) o.put("location_type", oneOf(errors, "locationType", b.get("locationType"), Assets.LOCATION_TYPES, false, "OTHER"));
    if (has.test("parentLocationId")) o.put("parent_location_id", uuidField(errors, "parentLocationId", b.get("parentLocationId"), false));
    if (has.test("provinceId")) o.put("province_id", intOrNull(b.get("provinceId"), "provinceId", errors));
    if (has.test("siteId")) o.put("site_id", intOrNull(b.get("siteId"), "siteId", errors));
    if (has.test("address")) o.put("address", Js.slice(s(b.get("address")), 1000));
    for (Object[] k : new Object[][] {{"latitude", 90}, {"longitude", 180}}) {
      String key = (String) k[0];
      int lim = (Integer) k[1];
      if (!has.test(key)) continue;
      String v = s(b.get(key));
      if (v.isEmpty()) { o.put(key, null); continue; }
      double n = Js.num(v);
      if (!Js.isFinite(n) || Math.abs(n) > lim) err(errors, key, key + " ต้องอยู่ระหว่าง -" + lim + " ถึง " + lim);
      o.put(key, n);
    }
    if (has.test("isActive")) o.put("is_active", !Boolean.FALSE.equals(b.get("isActive")));
    return o;
  }
  static void resolveLocProvince(Db.Q c, Row user, Map<String, Object> o, List<Map<String, Object>> errors) {
    if (o.get("parent_location_id") != null) {
      Row p = c.query("SELECT province_id FROM locations WHERE location_id=$1", o.get("parent_location_id")).first();
      if (p == null || !inScope(user, p.get("province_id"))) { err(errors, "parentLocationId", "ไม่พบสถานที่แม่ หรือไม่มีสิทธิ์"); return; }
      o.put("province_id", p.get("province_id"));
    }
    if (o.get("province_id") != null && c.query("SELECT 1 FROM provinces WHERE id=$1", o.get("province_id")).rowCount() == 0) err(errors, "provinceId", "ไม่พบจังหวัด");
    if (!inScope(user, o.get("province_id"))) err(errors, "provinceId", "ผู้ใช้ที่ดูแลเฉพาะจังหวัดสร้างสถานที่ได้เฉพาะจังหวัดของตน");
    if (o.get("site_id") != null) {
      Row st = c.query("SELECT province_id FROM sites WHERE id=$1", o.get("site_id")).first();
      if (st == null || !inScope(user, st.get("province_id"))) err(errors, "siteId", "ไม่พบไซต์ผัง CCTV");
    }
  }

  public static void mount(Router r, Handler read) {
    // ประเภทอุปกรณ์
    r.get("/equipment-types", read, (req, res) -> {
      List<Object> params = new ArrayList<>();
      List<String> where = new ArrayList<>(List.of("true"));
      if (activeOnly(req)) where.add("t.is_active");
      if (!s(req.q("parentTypeId")).isEmpty()) { params.add(uuidParam(req.q("parentTypeId"), "ประเภท")); where.add("t.parent_type_id=$" + params.size()); }
      List<Row> rows = Db.q("SELECT t.*, (SELECT count(*)::int FROM equipment e WHERE e.equipment_type_id=t.equipment_type_id) AS n FROM equipment_types t WHERE "
          + String.join(" AND ", where) + " ORDER BY t.category, t.type_code", params.toArray()).rows();
      ok(req, res, rows.stream().map(RefData::typeApi).toList());
    });
    r.post("/equipment-types", Auth.requirePerm("refdata.write"), (req, res) -> {
      List<Map<String, Object>> errors = new ArrayList<>();
      Map<String, Object> o = readType(req.bodyMap(), errors, false);
      throwIf(errors);
      Row row = Db.tx(c -> {
        if (o.get("parent_type_id") != null && c.query("SELECT 1 FROM equipment_types WHERE equipment_type_id=$1", o.get("parent_type_id")).rowCount() == 0) throw ApiError.bad("VALIDATION_ERROR", "ไม่พบประเภทแม่");
        Row x = c.query("INSERT INTO equipment_types (type_code, type_name, parent_type_id, category, description, is_active) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *",
            o.get("type_code"), o.get("type_name"), o.get("parent_type_id"), o.get("category"), Js.truthy(o.get("description")) ? o.get("description") : "", o.get("is_active")).first();
        refAudit(c, req, "CREATE", "EquipmentType", x.get("equipment_type_id"), x.get("type_code"), null, typeApi(x));
        return x;
      });
      ok(req, res, typeApi(row), 201);
    });
    r.patch("/equipment-types/:id", Auth.requirePerm("refdata.write"), (req, res) -> {
      String id = uuidParam(req.param("id"), "ประเภท");
      List<Map<String, Object>> errors = new ArrayList<>();
      Map<String, Object> o = readType(req.bodyMap(), errors, true);
      throwIf(errors);
      Row row = Db.tx(c -> {
        Row cur = c.query("SELECT * FROM equipment_types WHERE equipment_type_id=$1 FOR UPDATE", id).first();
        if (cur == null) throw ApiError.notFound("ประเภทอุปกรณ์");
        if (o.containsKey("parent_type_id")) noCycle(c, "equipment_types", "equipment_type_id", "parent_type_id", id, o.get("parent_type_id"), "ประเภท");
        Diff d = diff(cur, o);
        if (!d.changed()) return cur;
        Row x = update(c, "equipment_types", "equipment_type_id", id, d.a(), o);
        refAudit(c, req, "UPDATE", "EquipmentType", id, x.get("type_code"), d.b(), d.a());
        return x;
      });
      ok(req, res, typeApi(row));
    });

    // ผู้ผลิต
    r.get("/manufacturers", read, (req, res) -> {
      List<Object> params = new ArrayList<>();
      List<String> where = new ArrayList<>(List.of(activeOnly(req) ? "is_active" : "true"));
      if (!s(req.q("q")).isEmpty()) { params.add(likeEscape(s(req.q("q")))); where.add("manufacturer_name ILIKE $" + params.size()); }
      ok(req, res, Db.q("SELECT * FROM manufacturers WHERE " + String.join(" AND ", where) + " ORDER BY manufacturer_name", params.toArray()).rows().stream().map(RefData::mfrApi).toList());
    });
    r.post("/manufacturers", Auth.requirePerm("refdata.write"), (req, res) -> {
      List<Map<String, Object>> errors = new ArrayList<>();
      Map<String, Object> o = readMfr(req.bodyMap(), errors, false);
      throwIf(errors);
      Row row = Db.tx(c -> {
        Row x = c.query("INSERT INTO manufacturers (manufacturer_name, website, is_active) VALUES ($1,$2,$3) RETURNING *", o.get("manufacturer_name"), o.get("website"), o.get("is_active")).first();
        refAudit(c, req, "CREATE", "Manufacturer", x.get("manufacturer_id"), x.get("manufacturer_name"), null, mfrApi(x));
        return x;
      });
      ok(req, res, mfrApi(row), 201);
    });
    r.patch("/manufacturers/:id", Auth.requirePerm("refdata.write"), (req, res) -> {
      String id = uuidParam(req.param("id"), "ผู้ผลิต");
      List<Map<String, Object>> errors = new ArrayList<>();
      Map<String, Object> o = readMfr(req.bodyMap(), errors, true);
      throwIf(errors);
      Row row = Db.tx(c -> {
        Row cur = c.query("SELECT * FROM manufacturers WHERE manufacturer_id=$1 FOR UPDATE", id).first();
        if (cur == null) throw ApiError.notFound("ผู้ผลิต");
        Diff d = diff(cur, o);
        if (!d.changed()) return cur;
        Row x = update(c, "manufacturers", "manufacturer_id", id, d.a(), o);
        refAudit(c, req, "UPDATE", "Manufacturer", id, x.get("manufacturer_name"), d.b(), d.a());
        return x;
      });
      ok(req, res, mfrApi(row));
    });

    // หน่วยงาน
    r.get("/org-units", read, (req, res) -> {
      List<Object> params = new ArrayList<>();
      List<String> where = new ArrayList<>(List.of(activeOnly(req) ? "is_active" : "true"));
      if (!s(req.q("q")).isEmpty()) { params.add(likeEscape(s(req.q("q")))); where.add("(org_unit_name ILIKE $" + params.size() + " OR org_unit_code ILIKE $" + params.size() + ")"); }
      if (!s(req.q("parentOrgUnitId")).isEmpty()) { params.add(uuidParam(req.q("parentOrgUnitId"), "หน่วยงาน")); where.add("parent_org_unit_id=$" + params.size()); }
      ok(req, res, Db.q("SELECT * FROM org_units WHERE " + String.join(" AND ", where) + " ORDER BY org_unit_code", params.toArray()).rows().stream().map(RefData::orgApi).toList());
    });
    r.post("/org-units", Auth.requirePerm("refdata.write"), (req, res) -> {
      List<Map<String, Object>> errors = new ArrayList<>();
      Map<String, Object> o = readOrg(req.bodyMap(), errors, false);
      throwIf(errors);
      Row row = Db.tx(c -> {
        if (o.get("parent_org_unit_id") != null && c.query("SELECT 1 FROM org_units WHERE org_unit_id=$1", o.get("parent_org_unit_id")).rowCount() == 0) throw ApiError.bad("VALIDATION_ERROR", "ไม่พบหน่วยงานแม่");
        Row x = c.query("INSERT INTO org_units (org_unit_code, org_unit_name, parent_org_unit_id, is_active) VALUES ($1,$2,$3,$4) RETURNING *",
            o.get("org_unit_code"), o.get("org_unit_name"), o.get("parent_org_unit_id"), o.get("is_active")).first();
        refAudit(c, req, "CREATE", "OrgUnit", x.get("org_unit_id"), x.get("org_unit_code"), null, orgApi(x));
        return x;
      });
      ok(req, res, orgApi(row), 201);
    });
    r.patch("/org-units/:id", Auth.requirePerm("refdata.write"), (req, res) -> {
      String id = uuidParam(req.param("id"), "หน่วยงาน");
      List<Map<String, Object>> errors = new ArrayList<>();
      Map<String, Object> o = readOrg(req.bodyMap(), errors, true);
      throwIf(errors);
      Row row = Db.tx(c -> {
        Row cur = c.query("SELECT * FROM org_units WHERE org_unit_id=$1 FOR UPDATE", id).first();
        if (cur == null) throw ApiError.notFound("หน่วยงาน");
        if (o.containsKey("parent_org_unit_id")) noCycle(c, "org_units", "org_unit_id", "parent_org_unit_id", id, o.get("parent_org_unit_id"), "หน่วยงาน");
        Diff d = diff(cur, o);
        if (!d.changed()) return cur;
        Row x = update(c, "org_units", "org_unit_id", id, d.a(), o);
        refAudit(c, req, "UPDATE", "OrgUnit", id, x.get("org_unit_code"), d.b(), d.a());
        return x;
      });
      ok(req, res, orgApi(row));
    });

    // สถานที่ (ER-06) ผู้ดูแลจังหวัดจัดการสถานที่ในจังหวัดตนได้
    r.get("/locations", read, (req, res) -> {
      List<Object> params = new ArrayList<>();
      List<String> where = new ArrayList<>(List.of(scopeSql(req.user, params)));
      if (activeOnly(req)) where.add("l.is_active");
      if (!s(req.q("q")).isEmpty()) { params.add(likeEscape(s(req.q("q")))); where.add("(l.location_name ILIKE $" + params.size() + " OR l.location_code ILIKE $" + params.size() + ")"); }
      if (!s(req.q("parentLocationId")).isEmpty()) { params.add(uuidParam(req.q("parentLocationId"), "สถานที่")); where.add("l.parent_location_id=$" + params.size()); }
      List<Row> rows = Db.q("SELECT l.*, p.name AS province_name, (SELECT count(*)::int FROM equipment e WHERE e.location_id=l.location_id AND e.lifecycle_status<>'DISPOSED') AS n"
          + " FROM locations l LEFT JOIN provinces p ON p.id=l.province_id WHERE " + String.join(" AND ", where) + " ORDER BY l.location_code LIMIT 5000", params.toArray()).rows();
      ok(req, res, rows.stream().map(RefData::locApi).toList());
    });
    r.post("/locations", Auth.requirePerm("equipment.write"), (req, res) -> {
      List<Map<String, Object>> errors = new ArrayList<>();
      Map<String, Object> o = readLoc(req.bodyMap(), errors, false);
      throwIf(errors);
      Row row = Db.tx(c -> {
        resolveLocProvince(c, req.user, o, errors);
        throwIf(errors);
        Row x = c.query("""
            INSERT INTO locations (location_code, location_name, location_type, parent_location_id, province_id, site_id, address, latitude, longitude, is_active)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *""",
            o.get("location_code"), o.get("location_name"), o.get("location_type"), o.get("parent_location_id"), o.get("province_id"), o.get("site_id"),
            Js.truthy(o.get("address")) ? o.get("address") : "", o.get("latitude"), o.get("longitude"), o.get("is_active")).first();
        refAudit(c, req, "CREATE", "Location", x.get("location_id"), x.get("location_code"), null, locApi(x));
        return x;
      });
      ok(req, res, locApi(row), 201);
    });
    r.patch("/locations/:id", Auth.requirePerm("equipment.write"), (req, res) -> {
      String id = uuidParam(req.param("id"), "สถานที่");
      List<Map<String, Object>> errors = new ArrayList<>();
      Map<String, Object> o = readLoc(req.bodyMap(), errors, true);
      throwIf(errors);
      Row row = Db.tx(c -> {
        Row cur = c.query("SELECT * FROM locations WHERE location_id=$1 FOR UPDATE", id).first();
        if (cur == null || !inScope(req.user, cur.get("province_id"))) throw ApiError.notFound("สถานที่");
        if (o.containsKey("parent_location_id")) noCycle(c, "locations", "location_id", "parent_location_id", id, o.get("parent_location_id"), "สถานที่");
        Object effParent = o.containsKey("parent_location_id") ? o.get("parent_location_id") : cur.get("parent_location_id");
        if (effParent != null && o.containsKey("province_id") && !o.containsKey("parent_location_id")) o.remove("province_id");
        if (o.containsKey("parent_location_id") || o.containsKey("province_id") || o.containsKey("site_id")) {
          Map<String, Object> probe = new LinkedHashMap<>();
          probe.put("parent_location_id", effParent);
          probe.put("province_id", o.containsKey("province_id") ? o.get("province_id") : cur.get("province_id"));
          probe.put("site_id", o.containsKey("site_id") ? o.get("site_id") : null);
          resolveLocProvince(c, req.user, probe, errors);
          throwIf(errors);
          if (!Js.same(probe.get("province_id"), cur.get("province_id"))) o.put("province_id", probe.get("province_id"));
        }
        Diff d = diff(cur, o);
        if (!d.changed()) return cur;
        Row x = update(c, "locations", "location_id", id, d.a(), o);
        if (d.a().containsKey("province_id")) c.query("""
            WITH RECURSIVE sub AS (SELECT location_id FROM locations WHERE parent_location_id=$1
              UNION ALL SELECT l.location_id FROM locations l JOIN sub ON l.parent_location_id=sub.location_id)
            UPDATE locations SET province_id=$2 WHERE location_id IN (SELECT location_id FROM sub)""", id, x.get("province_id"));
        refAudit(c, req, "UPDATE", "Location", id, x.get("location_code"), d.b(), d.a());
        return x;
      });
      ok(req, res, locApi(row));
    });
  }
}
